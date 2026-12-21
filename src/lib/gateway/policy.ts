// How long fetched data stays fresh, and when it must go. Pure, unit tested.

import type { TmdbTitle } from '../types';

export const DAY_MS = 86_400_000;

/**
 * TMDB's API terms forbid caching its data for longer than six months. Data
 * is refetched long before this; anything that reaches it unrefreshed is
 * deleted. 179 days leaves a margin under the shortest six months.
 */
export const TMDB_LIMIT_DAYS = 179;

/** Posters are cached by the service worker; it drops them sooner. */
export const POSTER_MAX_AGE_DAYS = 170;

const AIRING = new Set(['Returning Series', 'In Production', 'Planned', 'Pilot']);

/** 7 days for titles under a year old or still airing; 30 days otherwise. */
export function tmdbMaxAgeDays(title: TmdbTitle, now: number): number {
  if (title.kind === 'series' && AIRING.has(title.status)) return 7;
  const released = title.firstAirDate ? Date.parse(title.firstAirDate) : NaN;
  if (!Number.isFinite(released)) return title.year != null && title.year >= new Date(now).getUTCFullYear() - 1 ? 7 : 30;
  return now - released < 365 * DAY_MS ? 7 : 30;
}

/** 30 days for titles under two years old; 180 days otherwise. */
export function omdbMaxAgeDays(year: number | null, now: number): number {
  return year != null && year >= new Date(now).getUTCFullYear() - 1 ? 30 : 180;
}

export function isStale(fetchedAt: number | null | undefined, maxAgeDays: number, now: number): boolean {
  return fetchedAt == null || now - fetchedAt >= maxAgeDays * DAY_MS;
}

/** A stored TMDB record, as far as deciding whether it is past its refresh age goes. */
export interface StoredRecord {
  key: string;
  kind: string | null;
  status: string | null;
  firstAirDate: string | null;
  year: number | null;
  fetchedAt: number;
  /** When a failed fetch of it may be tried again, if one failed. */
  retryAfter: number | null;
}

/** How many stored records the refresh fetches again in a run when data health asks it to (trigger 10). */
export const OLD_RECORDS_PER_RUN = 400;

/** The stored records past their refresh age that may be fetched now, the oldest first. */
export function oldRecords(rows: readonly StoredRecord[], now: number, max = OLD_RECORDS_PER_RUN): string[] {
  return rows
    .filter((row) => (row.retryAfter == null || row.retryAfter <= now) && isStale(row.fetchedAt, tmdbMaxAgeDays(row as unknown as TmdbTitle, now), now))
    .sort((a, b) => a.fetchedAt - b.fetchedAt)
    .slice(0, max)
    .map((row) => row.key);
}

/** TVmaze data (CC BY-SA 4.0) has no caching limit: a show that has ended is checked again after 90 days. */
export const TVMAZE_ENDED_DAYS = 90;
/** A show still airing is refetched when TVmaze lists it as changed. Without that list, after 7 days. */
export const TVMAZE_AIRING_DAYS = 7;
/** With the list, a show it never mentions is still refetched after 30 days, as a safety net. */
export const TVMAZE_AIRING_SAFETY_DAYS = 30;

/** A cached TVmaze show, as far as deciding whether to fetch it again goes. */
export interface CachedShow {
  id: number;
  status: string;
  /** TVmaze's own time of the show's last change, in seconds, as of the fetch. */
  updated: number;
  fetchedAt: number;
}

/**
 * Whether a series' episode list is due. updates is what TVmaze lists as
 * changed (show id to time of change, in seconds), or null when that list is
 * not to be trusted: it was not fetched, or does not reach back to the fetch.
 */
export function tvmazeDue(cached: CachedShow | null, updates: ReadonlyMap<number, number> | null, now: number): boolean {
  if (!cached) return true;
  if (cached.status === 'Ended') return isStale(cached.fetchedAt, TVMAZE_ENDED_DAYS, now);
  const listed = updates?.get(cached.id);
  if (listed != null && listed > cached.updated) return true;
  return isStale(cached.fetchedAt, updates ? TVMAZE_AIRING_SAFETY_DAYS : TVMAZE_AIRING_DAYS, now);
}

/**
 * The shortest of TVmaze's update lists (the last day, week or month) that
 * reaches back to the oldest fetch among the airing shows, with some margin.
 * Null when none does: every airing show is then judged by its age.
 */
export function updatesWindow(oldestFetchedAt: number, now: number): 'day' | 'week' | 'month' | null {
  const age = now - oldestFetchedAt;
  if (age <= 23 * 3_600_000) return 'day';
  if (age <= 6 * DAY_MS) return 'week';
  if (age <= 27 * DAY_MS) return 'month';
  return null;
}

/** After a failed fetch, wait 1, 2, 4… hours before trying again, at most a week. */
export function retryDelayMs(attempts: number): number {
  return Math.min(2 ** Math.max(0, attempts - 1) * 3_600_000, 7 * DAY_MS);
}
