// The Continue row on For you: the series each mode is in the middle of.
// continueFor is a pure function over what household.db holds, unit tested;
// loadContinue reads that from the database, with the posters cached beside it.
//
// A series is in progress for a person when their status is Watching, which
// checking an episode off sets. The recommender keeps such a series out of the
// picks for the same reason, so it appears here instead (see eligibility in
// rec/engine.ts). A series the two of them have checked episodes off for
// together belongs to Together; one watched without the other, to the person.

import { exec } from './db';
import { episodeLabel, nextUnwatched, progress } from './episodes';
import { localToday } from './library';
import { peopleIn } from './rec/profile';
import type { Mode } from './rec/types';
import type { EpisodeItem, ProfileId, Status, Who } from './types';

/** The most series the row shows. */
export const CONTINUE_LIMIT = 12;

/** A series that someone is watching, as the database holds it. */
export interface ContinueSeries {
  id: string;
  name: string;
  year: number | null;
  posterPath: string | null;
  status: Partial<Record<ProfileId, Status>>;
  /** Whether any episode was checked off by the two of them together. */
  together: boolean;
  /** When an episode was last checked off, or null when none was. */
  checkedAt: number | null;
  /** When someone last set Watching. */
  statusAt: number;
  /** The episodes, with who checked each off; empty when there is no episode list. */
  episodes: EpisodeItem[];
}

export interface ContinueItem {
  id: string;
  name: string;
  year: number | null;
  posterPath: string | null;
  /** The next aired episode to watch; null when there is no episode list to say. */
  next: { season: number; number: number } | null;
  /** Aired episodes checked off, and aired in all; both 0 when there is no episode list. */
  watched: number;
  aired: number;
}

/**
 * Whether a series is the two people's together. It is once any episode was
 * checked off by both of them together, and also while no episode was checked
 * off at all and both have it set to Watching, since then their statuses are all
 * there is to go by. Otherwise each person is watching it on their own.
 */
const watchedTogether = (entry: ContinueSeries): boolean =>
  entry.together || (entry.checkedAt === null && entry.status.A === 'watching' && entry.status.B === 'watching');

/**
 * The series to show in a mode, the most recently watched first. Together lists
 * those both people are watching together; a person lists those they are
 * watching without the other. A series with an episode list and nothing aired
 * left to watch is caught up, so it is left out until a new episode airs. One
 * with no episode list (TVmaze does not list it, or it has not been fetched) is
 * shown without a next episode.
 */
export function continueFor(series: readonly ContinueSeries[], mode: Mode, today: string): ContinueItem[] {
  const people = peopleIn(mode);
  const who: Who = mode === 'US' ? 'both' : mode;
  const found: { item: ContinueItem; at: number }[] = [];
  for (const entry of series) {
    if (!people.every((person) => entry.status[person] === 'watching')) continue;
    const together = watchedTogether(entry);
    if (mode === 'US' ? !together : together) continue;
    let next: ContinueItem['next'] = null;
    let watched = 0;
    let aired = 0;
    if (entry.episodes.length > 0) {
      const upcoming = nextUnwatched(entry.episodes, who, today);
      if (!upcoming) continue;
      next = { season: upcoming.season, number: upcoming.number };
      ({ watched, aired } = progress(entry.episodes, who, today));
    }
    found.push({
      item: { id: entry.id, name: entry.name, year: entry.year, posterPath: entry.posterPath, next, watched, aired },
      at: Math.max(entry.checkedAt ?? 0, entry.statusAt),
    });
  }
  return found
    .sort((a, b) => b.at - a.at || a.item.name.localeCompare(b.item.name))
    .slice(0, CONTINUE_LIMIT)
    .map((entry) => entry.item);
}

// ---------------------------------------------------------------- loading

/** Runs a query on household.db with cache.db attached; the app's exec, or SQLite in memory in the tests. */
/**
 * What a series' card on the Continue shelf says to a screen reader: its name,
 * the next episode and how far along. The card shows the last two as a badge
 * and a bar.
 */
export function continueLabel(item: ContinueItem): string {
  const parts = [item.name];
  if (item.next) parts.push(`next ${episodeLabel(item.next.season, item.next.number)}`);
  if (item.aired > 0) parts.push(`${item.watched} of ${item.aired} watched`);
  return parts.join(', ');
}

export type Query = <T>(sql: string, bind?: unknown[]) => Promise<T[]>;

interface SeriesRow {
  id: string;
  name: string;
  year: number | null;
  poster_path: string | null;
  statuses: string | null;
  status_at: number | null;
  together: number;
  checked_at: number | null;
}

interface EpisodeRow {
  title_id: string;
  id: string;
  season: number;
  number: number;
  airdate: string | null;
  checks: string | null;
}

const parse = <T>(text: string | null, fallback: T): T => {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
};

/** A series somebody has set to Watching, which checking an episode off does. */
const IN_PROGRESS = `t.kind = 'series' AND EXISTS (SELECT 1 FROM title_state s WHERE s.title_id = t.id AND s.status = 'watching')`;

/** Every series someone is watching, with its statuses, check-off times and episodes. */
export async function loadContinueSeries(query: Query = exec): Promise<ContinueSeries[]> {
  const rows = await query<SeriesRow>(
    `SELECT t.id, t.name, t.year,
            json_extract(c.data, '$.posterPath') AS poster_path,
            (SELECT json_group_object(s.profile_id, s.status) FROM title_state s WHERE s.title_id = t.id AND s.status IS NOT NULL) AS statuses,
            (SELECT MAX(s.updated_at) FROM title_state s WHERE s.title_id = t.id AND s.status = 'watching') AS status_at,
            EXISTS (SELECT 1 FROM watch_event w WHERE w.title_id = t.id AND w.episode_id IS NOT NULL AND w.participants = 3) AS together,
            (SELECT MAX(w.created_at) FROM watch_event w WHERE w.title_id = t.id AND w.episode_id IS NOT NULL) AS checked_at
       FROM title t
       LEFT JOIN cache.tmdb_title c ON c.key = t.kind || ':' || t.tmdb_id
      WHERE ${IN_PROGRESS}`,
  );
  if (rows.length === 0) return [];
  const episodeRows = await query<EpisodeRow>(
    `SELECT e.title_id, e.id, e.season, e.number, e.airdate,
            (SELECT json_group_array(p) FROM
               (SELECT DISTINCT w.participants AS p FROM watch_event w WHERE w.title_id = e.title_id AND w.episode_id = e.id)) AS checks
       FROM episode e
      WHERE e.title_id IN (SELECT t.id FROM title t WHERE ${IN_PROGRESS})
      ORDER BY e.title_id, e.season, e.number`,
  );
  const episodes = new Map<string, EpisodeItem[]>();
  for (const row of episodeRows) {
    const list = episodes.get(row.title_id) ?? [];
    list.push({ id: row.id, season: row.season, number: row.number, name: '', airdate: row.airdate, checks: parse<number[]>(row.checks, []) });
    episodes.set(row.title_id, list);
  }
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    year: row.year,
    posterPath: row.poster_path,
    status: parse<Partial<Record<ProfileId, Status>>>(row.statuses, {}),
    together: Boolean(row.together),
    checkedAt: row.checked_at,
    statusAt: row.status_at ?? 0,
    episodes: episodes.get(row.id) ?? [],
  }));
}

export async function loadContinue(mode: Mode, today: string = localToday(), query: Query = exec): Promise<ContinueItem[]> {
  return continueFor(await loadContinueSeries(query), mode, today);
}
