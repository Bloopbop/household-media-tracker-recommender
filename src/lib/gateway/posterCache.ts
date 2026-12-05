// The name of the cache the service worker keeps TMDB posters in. Imported by
// vite.config.ts (the service worker's runtime cache) as well as the app, so
// it imports nothing.
//
// The app shares its site's address with the Screening Room companion, and
// with it the browser's Cache Storage: the name carries this app's prefix so
// the two can never share or clear each other's cache.

export const POSTER_CACHE = 'hmtr-tmdb-posters';

/**
 * The name used until December 2026. Each phone deletes it once, on the first
 * launch with the new name (see removeOldPosterCache), and never touches it
 * again, in case another app on the site later uses the name.
 */
export const OLD_POSTER_CACHE = 'tmdb-posters';
