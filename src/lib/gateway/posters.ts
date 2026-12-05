// Posters are cached by the service worker (see vite.config.ts): the first
// time an image is shown or prefetched it is stored, and it expires after
// POSTER_MAX_AGE_DAYS. Requests are made in CORS mode so the stored copies
// are readable and not padded to megabytes each in the storage accounting.

import { getSetting, setSetting } from '../db';
import { Limiter } from './limiter';
import { OLD_POSTER_CACHE, POSTER_CACHE } from './posterCache';
import { posterUrl } from './tmdb';

/** Device-only setting: when this phone deleted the cache under its old name. */
export const OLD_POSTER_CACHE_REMOVED = 'old_poster_cache_removed';
const imageLimiter = new Limiter(100, 4);

/** Fetches posters not yet cached, so they show offline. Returns how many were fetched. */
export async function prefetchPosters(paths: string[], limit = 200): Promise<number> {
  if (!('caches' in window) || !navigator.serviceWorker?.controller) return 0;
  const cache = await caches.open(POSTER_CACHE);
  const missing: string[] = [];
  for (const path of new Set(paths)) {
    const url = posterUrl(path);
    if (!(await cache.match(url))) missing.push(url);
    if (missing.length >= limit) break;
  }
  const results = await Promise.allSettled(
    missing.map((url) => imageLimiter.run(() => fetch(url, { mode: 'cors' }).then((response) => response.ok))),
  );
  return results.filter((result) => result.status === 'fulfilled' && result.value).length;
}

export async function clearPosters(): Promise<void> {
  if ('caches' in window) await caches.delete(POSTER_CACHE);
}

/**
 * Deletes the posters cached under the old name, once. Nothing expires them
 * any more, and TMDB's terms do not let them stay. The service worker that
 * wrote them was replaced before this code could run, so it cannot write
 * them again. Returns whether a cache was deleted.
 */
export async function removeOldPosterCache(): Promise<boolean> {
  if (!('caches' in window) || (await getSetting(OLD_POSTER_CACHE_REMOVED))) return false;
  const removed = await caches.delete(OLD_POSTER_CACHE);
  await setSetting(OLD_POSTER_CACHE_REMOVED, new Date().toISOString());
  return removed;
}
