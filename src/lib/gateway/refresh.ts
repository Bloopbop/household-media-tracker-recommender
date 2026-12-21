// The enrichment gateway's refresh work: keep cached TMDB and OMDb data
// fresh, delete TMDB data at the six-month limit, and cache posters.
//
// What to fetch is worked out from the data each time, so there is no queue
// to fall out of step with the library.

import { batch, exec, getGatewayState, setGatewayState } from '../db';
import { linkTitle, markTmdbChecked, tmdbCacheKey } from '../repo';
import { checkNetwork } from '../network';
import { FEATURE_VERSION, featureRow } from '../rec/features';
import { loadRefreshFirst } from '../rec/modelstate';
import { app, changed } from '../state.svelte';
import { TMDB_SHAPE_VERSION, type Kind, type OmdbScores, type TmdbTitle } from '../types';
import { episodesWaiting, refreshAllEpisodes } from './episodes';
import { clearFailure, recordFailure } from './failures';
import { fetchOmdb, omdbRemainingToday } from './omdb';
import { DAY_MS, isStale, oldRecords, omdbMaxAgeDays, TMDB_LIMIT_DAYS, tmdbMaxAgeDays, type StoredRecord } from './policy';
import { prefetchPosters } from './posters';
import { fetchDetails, findByImdb, ServiceError } from './tmdb';

export { clearFailure, recordFailure };

export interface RefreshSummary {
  tmdb: number;
  omdb: number;
  /** Series whose episode lists were fetched from TVmaze. */
  episodes: number;
  relinked: number;
  posters: number;
  purged: number;
  failures: number;
  stoppedBecause: string;
}

// -------------------------------------------------------------- cache store

/** Stores a TMDB record, and the recommender's feature row built from it. */
export async function saveTmdb(title: TmdbTitle, region: string): Promise<void> {
  const key = tmdbCacheKey(title.kind, title.tmdbId);
  const at = Date.now();
  const feature = featureRow(title);
  await batch([
    {
      sql: `INSERT INTO cache.tmdb_title (key, data, region, fetched_at) VALUES (?, ?, ?, ?)
            ON CONFLICT (key) DO UPDATE SET data = excluded.data, region = excluded.region, fetched_at = excluded.fetched_at`,
      bind: [key, JSON.stringify(title), region, at],
    },
    feature
      ? {
          sql: `INSERT INTO cache.title_feature (key, version, data, fetched_at) VALUES (?, ?, ?, ?)
                ON CONFLICT (key) DO UPDATE SET version = excluded.version, data = excluded.data, fetched_at = excluded.fetched_at`,
          bind: [key, FEATURE_VERSION, JSON.stringify(feature), at],
        }
      : { sql: 'DELETE FROM cache.title_feature WHERE key = ?', bind: [key] },
  ]);
}

export async function saveOmdb(imdbId: string, scores: OmdbScores | null): Promise<void> {
  await exec(
    `INSERT INTO cache.omdb_rating (imdb_id, data, fetched_at) VALUES (?, ?, ?)
     ON CONFLICT (imdb_id) DO UPDATE SET data = excluded.data, fetched_at = excluded.fetched_at`,
    [imdbId, JSON.stringify(scores), Date.now()],
  );
}

/** Slates are kept this long for the monthly quality job, well inside TMDB's limit. */
export const SLATE_KEEP_DAYS = 120;

/** Deletes TMDB data that has reached the six-month limit. Returns how many items went. */
export async function purgeExpired(now = Date.now()): Promise<number> {
  const cutoff = now - TMDB_LIMIT_DAYS * DAY_MS;
  // Derived from TMDB, so held to the same limit (slates sooner).
  await batch([
    { sql: 'DELETE FROM cache.pool WHERE listed_at < ?', bind: [cutoff] },
    { sql: 'DELETE FROM cache.provider WHERE fetched_at < ?', bind: [cutoff] },
    { sql: 'DELETE FROM slate WHERE created_at < ?', bind: [now - SLATE_KEEP_DAYS * DAY_MS] },
    { sql: 'DELETE FROM signal WHERE at < ?', bind: [cutoff] },
  ]);
  const [rows] = await exec<{ n: number }>('SELECT COUNT(*) AS n FROM cache.tmdb_title WHERE fetched_at < ?', [cutoff]);
  const [ids] = await exec<{ n: number }>(
    `SELECT (SELECT COUNT(*) FROM title WHERE tmdb_checked_at < ?) + (SELECT COUNT(*) FROM pool_seed WHERE tmdb_checked_at < ?)
          + (SELECT COUNT(*) FROM cache.import_match WHERE fetched_at < ?) AS n`,
    [cutoff, cutoff, cutoff],
  );
  if (rows.n === 0 && ids.n === 0) return 0;
  await exec('DELETE FROM cache.tmdb_title WHERE fetched_at < ?', [cutoff]);
  await exec('DELETE FROM cache.title_feature WHERE key NOT IN (SELECT key FROM cache.tmdb_title)');
  // The household keeps the title's name and year; the TMDB link is dropped
  // and found again from the IMDb id at the next refresh.
  await exec('UPDATE title SET tmdb_id = NULL, tmdb_checked_at = NULL WHERE tmdb_checked_at < ?', [cutoff]);
  // Recommendations keep their name and year; phase 2 matches them again.
  await exec('UPDATE pool_seed SET tmdb_id = NULL, tmdb_checked_at = NULL WHERE tmdb_checked_at < ?', [cutoff]);
  await exec('DELETE FROM cache.import_match WHERE fetched_at < ?', [cutoff]);
  changed();
  return rows.n + ids.n;
}

// ------------------------------------------------------------- one title

interface WorkRow {
  id: string;
  kind: Kind;
  name: string;
  year: number | null;
  tmdb_id: number | null;
  imdb_id: string | null;
  tmdb_data: string | null;
  tmdb_at: number | null;
  omdb_at: number | null;
  tmdb_retry: number | null;
  omdb_retry: number | null;
}

const WORK_SQL = `
  SELECT t.id, t.kind, t.name, t.year, t.tmdb_id, t.imdb_id,
         c.data AS tmdb_data, c.fetched_at AS tmdb_at, o.fetched_at AS omdb_at,
         ft.retry_after AS tmdb_retry, fo.retry_after AS omdb_retry
    FROM title t
    LEFT JOIN cache.tmdb_title c ON c.key = t.kind || ':' || t.tmdb_id
    LEFT JOIN cache.omdb_rating o ON o.imdb_id = t.imdb_id
    LEFT JOIN cache.fetch_failure ft ON ft.source = 'tmdb' AND ft.key = t.id
    LEFT JOIN cache.fetch_failure fo ON fo.source = 'omdb' AND fo.key = t.imdb_id`;

function tmdbIsStale(row: WorkRow, now: number): boolean {
  if (row.tmdb_id == null) return false;
  if (!row.tmdb_data) return true;
  const data = JSON.parse(row.tmdb_data) as TmdbTitle;
  // Saved before the app kept the ids the recommender needs.
  if ((data.version ?? 1) < TMDB_SHAPE_VERSION) return true;
  return isStale(row.tmdb_at, tmdbMaxAgeDays(data, now), now);
}

async function refreshTmdb(row: WorkRow): Promise<{ imdbId: string | null; relinked: boolean }> {
  const key = app.tmdbKey;
  if (row.tmdb_id == null) {
    // The TMDB link was dropped at the six-month limit; find it again.
    if (!row.imdb_id) return { imdbId: null, relinked: false };
    const ref = await findByImdb(key, row.imdb_id);
    if (!ref) return { imdbId: row.imdb_id, relinked: false };
    const details = await fetchDetails(key, ref.kind, ref.tmdbId, app.region);
    await saveTmdb(details, app.region);
    const id = await linkTitle(row.id, ref.kind, ref.tmdbId, row.name, row.year);
    await markTmdbChecked(id, details.imdbId);
    return { imdbId: details.imdbId ?? row.imdb_id, relinked: true };
  }
  const details = await fetchDetails(key, row.kind, row.tmdb_id, app.region);
  await saveTmdb(details, app.region);
  await markTmdbChecked(row.id, details.imdbId);
  return { imdbId: row.imdb_id ?? details.imdbId, relinked: false };
}

/**
 * Brings one title's data up to date: used when a title is added or opened.
 * Errors are recorded and rethrown so the screen can say what happened.
 */
export async function refreshTitle(id: string, options: { force?: boolean } = {}): Promise<void> {
  if (!app.tmdbKey) throw new ServiceError('TMDB', 0, 'No TMDB key. Add one in Settings.');
  const [row] = await exec<WorkRow>(`${WORK_SQL} WHERE t.id = ?`, [id]);
  if (!row) return;
  const now = Date.now();

  let imdbId = row.imdb_id;
  if (options.force || tmdbIsStale(row, now) || (row.tmdb_id == null && row.imdb_id)) {
    try {
      imdbId = (await refreshTmdb(row)).imdbId;
      await clearFailure('tmdb', row.id);
    } catch (error) {
      await recordFailure('tmdb', row.id, error);
      throw error;
    } finally {
      changed();
    }
  }

  if (imdbId && app.omdbKey) {
    const omdbAt = imdbId === row.imdb_id ? row.omdb_at : null;
    if (options.force || isStale(omdbAt, omdbMaxAgeDays(row.year, now), now)) {
      try {
        await saveOmdb(imdbId, await fetchOmdb(app.omdbKey, imdbId));
        await clearFailure('omdb', imdbId);
      } catch (error) {
        await recordFailure('omdb', imdbId, error);
        throw error;
      } finally {
        changed();
      }
    }
  }
}

// ------------------------------------------------------------ whole library

let running: Promise<RefreshSummary> | undefined;

/** Refreshes everything that is due. Only one refresh runs at a time. */
export function refreshAll(onProgress: (text: string) => void = () => {}): Promise<RefreshSummary> {
  running ??= runRefresh(onProgress).finally(() => {
    running = undefined;
  });
  return running;
}

async function runRefresh(onProgress: (text: string) => void): Promise<RefreshSummary> {
  const summary: RefreshSummary = { tmdb: 0, omdb: 0, episodes: 0, relinked: 0, posters: 0, purged: 0, failures: 0, stoppedBecause: '' };
  summary.purged = await purgeExpired();

  if (!(await checkNetwork())) {
    summary.stoppedBecause = 'No network.';
    return summary;
  }
  if (!app.tmdbKey) {
    summary.stoppedBecause = 'No TMDB key.';
    return summary;
  }

  const now = Date.now();
  await refreshDetails(summary, onProgress, now);
  if (app.omdbKey && !summary.stoppedBecause) await refreshScores(summary, onProgress, now);

  // TVmaze needs no key and does not share TMDB's limits, so a stop above does not stop this.
  const episodes = await refreshAllEpisodes(onProgress);
  summary.episodes = episodes.fetched;
  summary.failures += episodes.failures;
  if (episodes.stoppedBecause && !summary.stoppedBecause) summary.stoppedBecause = episodes.stoppedBecause;

  onProgress('Saving posters for offline use');
  const posters = await exec<{ path: string }>(
    `SELECT json_extract(c.data, '$.posterPath') AS path
       FROM title t JOIN cache.tmdb_title c ON c.key = t.kind || ':' || t.tmdb_id
      WHERE json_extract(c.data, '$.posterPath') IS NOT NULL`,
  );
  summary.posters = await prefetchPosters(posters.map((row) => row.path));

  await setGatewayState('last_refresh_at', String(Date.now()));
  onProgress('');
  return summary;
}

/** A refused key or a reached limit: the service will refuse the rest too, so the run stops there. */
function stopsTheRun(error: unknown): error is ServiceError {
  return error instanceof ServiceError && (error.status === 401 || error.status === 429);
}

const isDue = (retry: number | null, now: number) => retry == null || retry <= now;

/**
 * TMDB details for the library's titles that are due, the oldest first, 400 a
 * run. When the monthly check-in found details missing or out of date (trigger
 * 10), they go first: every library title that needs fetching, then the other
 * stored records past their refresh age.
 */
async function refreshDetails(summary: RefreshSummary, onProgress: (text: string) => void, now: number): Promise<void> {
  const rows = await exec<WorkRow>(WORK_SQL);
  const first = await loadRefreshFirst().catch(() => false);
  const work = rows
    .filter((row) => isDue(row.tmdb_retry, now) && (tmdbIsStale(row, now) || (row.tmdb_id == null && row.imdb_id)))
    .sort((a, b) => (a.tmdb_at ?? 0) - (b.tmdb_at ?? 0))
    .slice(0, first ? rows.length : 400);

  for (const [index, row] of work.entries()) {
    onProgress(`Updating title details: ${index + 1} of ${work.length}`);
    try {
      const result = await refreshTmdb(row);
      await clearFailure('tmdb', row.id);
      summary.tmdb++;
      if (result.relinked) summary.relinked++;
    } catch (error) {
      summary.failures++;
      await recordFailure('tmdb', row.id, error);
      if (stopsTheRun(error)) {
        summary.stoppedBecause = error.message;
        break;
      }
    }
  }
  if (first && !summary.stoppedBecause) {
    const records = await refreshOldRecords(onProgress, now);
    summary.tmdb += records.fetched;
    summary.failures += records.failures;
    summary.stoppedBecause = records.stoppedBecause;
  }
  if (summary.tmdb > 0) changed();
}

/** OMDb review scores for the library's titles that are due, the oldest first, then the best-scoring candidates', within the day's allowance. */
async function refreshScores(summary: RefreshSummary, onProgress: (text: string) => void, now: number): Promise<void> {
  // Read again: the details just fetched may have brought IMDb ids.
  const rows = await exec<WorkRow>(WORK_SQL);
  const work = rows
    .filter((row) => row.imdb_id && isDue(row.omdb_retry, now) && isStale(row.omdb_at, omdbMaxAgeDays(row.year, now), now))
    .sort((a, b) => (a.omdb_at ?? 0) - (b.omdb_at ?? 0))
    .slice(0, await omdbRemainingToday());
  let stopped = false;
  for (const [index, row] of work.entries()) {
    onProgress(`Updating review scores: ${index + 1} of ${work.length}`);
    const imdbId = row.imdb_id as string;
    try {
      await saveOmdb(imdbId, await fetchOmdb(app.omdbKey, imdbId));
      await clearFailure('omdb', imdbId);
      summary.omdb++;
    } catch (error) {
      summary.failures++;
      await recordFailure('omdb', imdbId, error);
      if (stopsTheRun(error)) {
        stopped = true;
        break;
      }
    }
  }
  if (!stopped) summary.omdb += await fetchWantedOmdb(onProgress);
  if (summary.omdb > 0) changed();
}

/** What Refresh now on the check-in card says once the refresh is over. */
export function refreshResultText(summary: Pick<RefreshSummary, 'tmdb' | 'stoppedBecause'>): string {
  if (summary.stoppedBecause) return `${summary.stoppedBecause} ${summary.tmdb} updated so far; the rest follows at the next refresh.`;
  return `Refreshed: ${summary.tmdb} ${summary.tmdb === 1 ? "title's" : "titles'"} details updated.`;
}

/**
 * Stored TMDB records other than the library's that are past their refresh age,
 * the oldest first: the candidates' and the ones opened from a search. The
 * refresh fetches them only when data health asks it to (trigger 10); without
 * that, the candidate pool keeps its own fresh and the rest age out at the
 * six-month limit.
 */
async function refreshOldRecords(onProgress: (text: string) => void, now: number): Promise<{ fetched: number; failures: number; stoppedBecause: string }> {
  const rows = await exec<StoredRecord>(
    `SELECT c.key, json_extract(c.data, '$.kind') AS kind, json_extract(c.data, '$.status') AS status,
            json_extract(c.data, '$.firstAirDate') AS firstAirDate, json_extract(c.data, '$.year') AS year,
            c.fetched_at AS fetchedAt, f.retry_after AS retryAfter
       FROM cache.tmdb_title c
       LEFT JOIN cache.fetch_failure f ON f.source = 'record' AND f.key = c.key
      WHERE c.key NOT IN (SELECT kind || ':' || tmdb_id FROM title WHERE tmdb_id IS NOT NULL)`,
  );
  const work = oldRecords(rows, now);
  const result = { fetched: 0, failures: 0, stoppedBecause: '' };
  for (const [index, key] of work.entries()) {
    onProgress(`Updating stored details: ${index + 1} of ${work.length}`);
    const [kind, id] = key.split(':');
    try {
      await saveTmdb(await fetchDetails(app.tmdbKey, kind as Kind, Number(id), app.region), app.region);
      await clearFailure('record', key);
      result.fetched++;
    } catch (error) {
      // A dropped connection is not the record's fault: stop, and carry on next time.
      if (!(error instanceof ServiceError) && !(await checkNetwork())) {
        result.stoppedBecause = 'No network.';
        break;
      }
      result.failures++;
      await recordFailure('record', key, error);
      if (stopsTheRun(error)) {
        result.stoppedBecause = error.message;
        break;
      }
    }
  }
  return result;
}

/**
 * OMDb review scores for the best-scoring candidates (cache.omdb_wanted, saved
 * with each new slate), within what is left of the day's allowance. Library
 * titles go first, in refreshAll. Returns how many were fetched.
 */
export async function fetchWantedOmdb(onProgress: (text: string) => void = () => {}): Promise<number> {
  if (!app.omdbKey) return 0;
  const now = Date.now();
  const rows = await exec<{ imdb_id: string; year: number | null; omdb_at: number | null; retry: number | null }>(
    `SELECT w.imdb_id, json_extract(c.data, '$.year') AS year, o.fetched_at AS omdb_at, f.retry_after AS retry
       FROM cache.omdb_wanted w
       LEFT JOIN cache.tmdb_title c ON c.key = w.key
       LEFT JOIN cache.omdb_rating o ON o.imdb_id = w.imdb_id
       LEFT JOIN cache.fetch_failure f ON f.source = 'omdb' AND f.key = w.imdb_id
      ORDER BY w.rank`,
  );
  const work = rows
    .filter((row) => (row.retry == null || row.retry <= now) && isStale(row.omdb_at, omdbMaxAgeDays(row.year, now), now))
    .slice(0, await omdbRemainingToday());
  let fetched = 0;
  for (const [index, row] of work.entries()) {
    onProgress(`Getting review scores for candidates: ${index + 1} of ${work.length}`);
    try {
      await saveOmdb(row.imdb_id, await fetchOmdb(app.omdbKey, row.imdb_id));
      await clearFailure('omdb', row.imdb_id);
      fetched++;
    } catch (error) {
      await recordFailure('omdb', row.imdb_id, error);
      if (stopsTheRun(error)) break;
    }
  }
  return fetched;
}

/** Library titles whose cached record predates the current shape. */
async function outdatedLibraryRows(): Promise<number> {
  const [row] = await exec<{ n: number }>(
    `SELECT COUNT(*) AS n FROM title t JOIN cache.tmdb_title c ON c.key = t.kind || ':' || t.tmdb_id
      WHERE IFNULL(json_extract(c.data, '$.version'), 1) < ?`,
    [TMDB_SHAPE_VERSION],
  );
  return row.n;
}

/**
 * Runs the refresh at most once a day, when there is something to fetch with,
 * or at once if the library's records need fetching again in a newer shape or
 * a series has no episode list yet.
 */
export async function refreshIfDue(onProgress: (text: string) => void): Promise<RefreshSummary | undefined> {
  const last = Number((await getGatewayState('last_refresh_at')) ?? 0);
  if (Date.now() - last < DAY_MS && (await outdatedLibraryRows()) === 0 && (await episodesWaiting()) === 0) {
    await purgeExpired();
    return undefined;
  }
  return refreshAll(onProgress);
}

export async function lastRefreshAt(): Promise<number | null> {
  const value = await getGatewayState('last_refresh_at');
  return value ? Number(value) : null;
}
