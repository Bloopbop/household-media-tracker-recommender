// TVmaze adapter: a show's regular episodes and their air dates. TVmaze needs
// no key, and the app only reads from it: a request carries an IMDb id or a
// TVmaze show id, never anything about the household. The data is CC BY-SA 4.0
// and is credited on series pages and on About.

import type { TvmazeEpisode, TvmazeShow } from '../types';
import { Limiter, retryAfterMs } from './limiter';
import { ServiceError } from './tmdb';

const API = 'https://api.tvmaze.com';

// The spec's client limit: one request a second, one at a time. TVmaze itself
// allows at least 20 every 10 seconds.
export const tvmazeLimiter = new Limiter(1000, 1);

/** Returns null when TVmaze has no such page. */
async function tvmazeGet(path: string): Promise<unknown> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await tvmazeLimiter.run(() => fetch(API + path));
    if (response.status === 429) {
      const wait = tvmazeLimiter.slowDown(retryAfterMs(response.headers.get('Retry-After')));
      if (wait > 60_000) throw new ServiceError('TVmaze', 429, 'TVmaze asked the app to slow down. It will try again later.');
      continue;
    }
    tvmazeLimiter.recovered();
    if (response.status === 404) return null;
    if (!response.ok) throw new ServiceError('TVmaze', response.status, `TVmaze answered with HTTP ${response.status}.`);
    return (await response.json().catch(() => null)) as unknown;
  }
  throw new ServiceError('TVmaze', 429, 'TVmaze asked the app to slow down. It will try again later.');
}

// ------------------------------------------------------------- normalizing

type Raw = Record<string, unknown>;

const isRaw = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const whole = (value: unknown): number | null => {
  const found = num(value);
  return found != null && Number.isInteger(found) ? found : null;
};
const day = (value: unknown): string | null => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null);

/**
 * The regular, numbered episodes, in order. Specials have no number and are
 * left out, and so is anything that is not a regular episode. An episode
 * listed twice under one number is kept once.
 */
export function normalizeEpisodes(items: unknown): TvmazeEpisode[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const episodes: TvmazeEpisode[] = [];
  for (const item of items) {
    if (!isRaw(item)) continue;
    const season = whole(item.season);
    const number = whole(item.number);
    if (season == null || number == null || season < 1 || number < 1) continue;
    if (typeof item.type === 'string' && item.type !== 'regular') continue;
    const code = `${season}:${number}`;
    if (seen.has(code)) continue;
    seen.add(code);
    const runtime = num(item.runtime);
    episodes.push({ season, number, name: str(item.name), airdate: day(item.airdate), runtime: runtime != null && runtime > 0 ? runtime : null });
  }
  return episodes.sort((a, b) => a.season - b.season || a.number - b.number);
}

/** Null when the answer is not a show. */
export function normalizeShow(raw: unknown): TvmazeShow | null {
  if (!isRaw(raw)) return null;
  const id = whole(raw.id);
  if (id == null || id <= 0) return null;
  const embedded = isRaw(raw._embedded) ? raw._embedded : {};
  const url = str(raw.url);
  return {
    id,
    name: str(raw.name),
    status: str(raw.status),
    premiered: day(raw.premiered),
    updated: num(raw.updated) ?? 0,
    // Shown as a link, so only a tvmaze.com address is taken from the answer.
    url: url.startsWith('https://www.tvmaze.com/') ? url : `https://www.tvmaze.com/shows/${id}`,
    episodes: normalizeEpisodes(embedded.episodes),
  };
}

// ---------------------------------------------------------------- requests

/**
 * The TVmaze id of the show with this IMDb id, or null when TVmaze does not
 * list it. TVmaze answers the lookup with a redirect to the show, which the
 * browser follows.
 */
export async function lookupByImdb(imdbId: string): Promise<number | null> {
  return normalizeShow(await tvmazeGet(`/lookup/shows?imdb=${encodeURIComponent(imdbId)}`))?.id ?? null;
}

/** A show with its episode list, or null when TVmaze has no such show. */
export async function fetchShow(id: number): Promise<TvmazeShow | null> {
  return normalizeShow(await tvmazeGet(`/shows/${id}?embed[]=episodes`));
}

/**
 * When the shows in `only` last changed on TVmaze, in seconds, among those that
 * changed in the window. TVmaze lists every show that changed, so everything
 * else in the answer is dropped.
 */
export async function fetchUpdates(since: 'day' | 'week' | 'month', only: ReadonlySet<number>): Promise<Map<number, number>> {
  const raw = await tvmazeGet(`/updates/shows?since=${since}`);
  const changed = new Map<number, number>();
  if (!isRaw(raw)) return changed;
  for (const [key, value] of Object.entries(raw)) {
    const id = Number(key);
    const time = num(value);
    if (Number.isInteger(id) && only.has(id) && time != null) changed.set(id, time);
  }
  return changed;
}
