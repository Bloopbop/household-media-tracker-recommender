// Episode lists for the series in the library: found on TVmaze by IMDb id, kept
// in cache.db, with each episode's season, number and air date copied to
// household.db (showStatements in ../episodes). TVmaze needs no key and is
// credited on series pages and on About. Like the rest of the gateway, what to
// fetch is worked out from the data each time.

import { batch, exec } from '../db';
import { showStatements } from '../episodes';
import { changed } from '../state.svelte';
import type { TvmazeShow } from '../types';
import { clearFailure, recordFailure } from './failures';
import { tvmazeDue, updatesWindow, type CachedShow } from './policy';
import { ServiceError } from './tmdb';
import { fetchShow, fetchUpdates, lookupByImdb } from './tvmaze';

/** At most this many series are fetched in one refresh; the rest wait for the next. */
const WORK_LIMIT = 100;

interface ShowRow {
  /** The title's id. */
  id: string;
  imdb_id: string | null;
  tvmaze_id: number | null;
  status: string | null;
  updated: number | null;
  fetched_at: number | null;
  retry: number | null;
}

/** Series with something to find them by on TVmaze, with what is cached for each. */
const SHOWS_SQL = `
  SELECT t.id, t.imdb_id, t.tvmaze_id, json_extract(z.data, '$.status') AS status, z.updated, z.fetched_at,
         f.retry_after AS retry
    FROM title t
    LEFT JOIN cache.tvmaze_show z ON z.id = t.tvmaze_id
    LEFT JOIN cache.fetch_failure f ON f.source = 'tvmaze' AND f.key = t.id
   WHERE t.kind = 'series' AND (t.imdb_id IS NOT NULL OR t.tvmaze_id IS NOT NULL)`;

const cachedOf = (row: ShowRow): CachedShow | null =>
  row.tvmaze_id != null && row.fetched_at != null
    ? { id: row.tvmaze_id, status: row.status ?? '', updated: row.updated ?? 0, fetchedAt: row.fetched_at }
    : null;

export async function saveShow(titleId: string, show: TvmazeShow, now = Date.now()): Promise<void> {
  await batch(showStatements(titleId, show, now));
  changed();
}

export type EpisodeResult = 'fetched' | 'unlisted' | 'skipped';

/**
 * Fetches one series' episode list and saves it. 'unlisted' means TVmaze does
 * not have the series; that is remembered, so it is not asked again at once.
 * Other errors are remembered the same way and thrown.
 */
async function fetchFor(row: Pick<ShowRow, 'id' | 'imdb_id' | 'tvmaze_id'>): Promise<EpisodeResult> {
  try {
    let show: TvmazeShow | null = null;
    if (row.tvmaze_id != null) show = await fetchShow(row.tvmaze_id);
    if (!show && row.imdb_id) {
      // No id remembered yet, or TVmaze no longer has it: look the series up by its IMDb id.
      const found = await lookupByImdb(row.imdb_id);
      if (found != null && found !== row.tvmaze_id) show = await fetchShow(found);
    }
    if (!show) {
      await recordFailure('tvmaze', row.id, new Error('TVmaze does not list this series.'));
      return 'unlisted';
    }
    await saveShow(row.id, show);
    await clearFailure('tvmaze', row.id);
    return 'fetched';
  } catch (error) {
    await recordFailure('tvmaze', row.id, error);
    throw error;
  }
}

/**
 * For the title page: fetches the episode list if it is missing or due, unless
 * an earlier failure is still being waited out. force fetches it anyway.
 */
export async function refreshEpisodes(titleId: string, options: { force?: boolean } = {}): Promise<EpisodeResult> {
  const [row] = await exec<ShowRow>(`${SHOWS_SQL} AND t.id = ?`, [titleId]);
  if (!row) return 'skipped';
  const now = Date.now();
  if (!options.force && ((row.retry != null && row.retry > now) || !tvmazeDue(cachedOf(row), null, now))) return 'skipped';
  return fetchFor(row);
}

export interface EpisodeSummary {
  fetched: number;
  failures: number;
  stoppedBecause: string;
}

/**
 * Brings every series' episode list up to date: new series are looked up, ended
 * ones are checked every 90 days, and airing ones when TVmaze lists them as
 * changed. TVmaze's list covers every show on TVmaze, so it is read once, and
 * only when an airing show is cached.
 */
export async function refreshAllEpisodes(onProgress: (text: string) => void = () => {}): Promise<EpisodeSummary> {
  const summary: EpisodeSummary = { fetched: 0, failures: 0, stoppedBecause: '' };
  const now = Date.now();
  const rows = (await exec<ShowRow>(SHOWS_SQL)).filter((row) => row.retry == null || row.retry <= now);

  const airing = rows.filter((row) => cachedOf(row) && row.status !== 'Ended');
  let updates: Map<number, number> | null = null;
  if (airing.length > 0) {
    const since = updatesWindow(Math.min(...airing.map((row) => row.fetched_at ?? 0)), now);
    if (since) {
      try {
        updates = await fetchUpdates(since, new Set(airing.map((row) => row.tvmaze_id as number)));
      } catch (error) {
        if (error instanceof ServiceError && error.status === 429) return { ...summary, stoppedBecause: error.message };
        // Otherwise each airing show is judged by its age instead.
      }
    }
  }

  const work = rows.filter((row) => tvmazeDue(cachedOf(row), updates, now)).slice(0, WORK_LIMIT);
  for (const [index, row] of work.entries()) {
    onProgress(`Updating episode lists: ${index + 1} of ${work.length}`);
    try {
      if ((await fetchFor(row)) === 'fetched') summary.fetched++;
    } catch (error) {
      summary.failures++;
      if (error instanceof ServiceError && error.status === 429) {
        summary.stoppedBecause = error.message;
        break;
      }
    }
  }
  return summary;
}

/** Series that have not been looked up on TVmaze yet and are not waiting out a failure. */
export async function episodesWaiting(): Promise<number> {
  const [row] = await exec<{ n: number }>(
    `SELECT COUNT(*) AS n FROM title t
       LEFT JOIN cache.tvmaze_show z ON z.id = t.tvmaze_id
       LEFT JOIN cache.fetch_failure f ON f.source = 'tvmaze' AND f.key = t.id
      WHERE t.kind = 'series' AND (t.imdb_id IS NOT NULL OR t.tvmaze_id IS NOT NULL)
        AND z.id IS NULL AND (f.retry_after IS NULL OR f.retry_after <= ?)`,
    [Date.now()],
  );
  return row.n;
}
