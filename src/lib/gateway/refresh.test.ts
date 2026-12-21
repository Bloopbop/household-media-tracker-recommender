// The daily refresh, on real SQLite in memory: which details it fetches, in
// what order, how many a run, and where it stops. TMDB, OMDb, TVmaze and the
// posters are stood in for, with hand-written records shaped like the app's.

import type { Database } from '@sqlite.org/sqlite-wasm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Statement } from '../db';
import { openTestDb, rowsOf } from '../testdb';
import { TMDB_SHAPE_VERSION, type Kind, type TmdbTitle } from '../types';
import { DAY_MS } from './policy';
import { refreshAll, refreshResultText } from './refresh';
import { ServiceError } from './tmdb';

const mocks = vi.hoisted(() => ({
  app: { tmdbKey: 'made-up-key', omdbKey: '', region: 'CA' },
  online: true,
  fetchDetails: vi.fn(),
  fetchOmdb: vi.fn(),
}));

let db: Database;

vi.mock('../db', () => ({
  exec: async (sql: string, bind: unknown[] = []) => rowsOf(db, sql, bind),
  batch: async (statements: Statement[]) => {
    let changes = 0;
    db.transaction(() => {
      for (const { sql, bind = [] } of statements) changes += db.exec({ sql, bind: bind.length ? (bind as never) : undefined }).changes();
    });
    return changes;
  },
  getGatewayState: async (key: string) => rowsOf<{ value: string }>(db, 'SELECT value FROM cache.gateway_state WHERE key = ?', [key])[0]?.value,
  setGatewayState: async (key: string, value: string) =>
    void rowsOf(db, 'INSERT INTO cache.gateway_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [key, value]),
}));
vi.mock('../network', () => ({ checkNetwork: async () => mocks.online }));
vi.mock('../state.svelte', () => ({ app: mocks.app, changed: () => {} }));
vi.mock('./tmdb', async (original) => ({
  ...(await original<typeof import('./tmdb')>()),
  fetchDetails: mocks.fetchDetails,
  findByImdb: async () => null,
}));
vi.mock('./omdb', async (original) => ({ ...(await original<typeof import('./omdb')>()), fetchOmdb: mocks.fetchOmdb, omdbRemainingToday: async () => 1000 }));
vi.mock('./episodes', () => ({ refreshAllEpisodes: async () => ({ fetched: 0, failures: 0, stoppedBecause: '' }), episodesWaiting: async () => 0 }));
vi.mock('./posters', () => ({ prefetchPosters: async (paths: string[]) => paths.length }));

const now = Date.now();
const daysAgo = (days: number) => now - days * DAY_MS;
/** 401 library titles fetched 40 days ago, a minute apart: title 1 the longest ago. */
const manyTitles = () => {
  for (let id = 1; id <= 401; id++) libraryTitle(id, daysAgo(40) - (402 - id) * 60_000);
};

/** A stored TMDB record of a film released long ago, so it is due for a refresh after 30 days. */
function details(kind: Kind, tmdbId: number): TmdbTitle {
  return {
    version: TMDB_SHAPE_VERSION,
    kind,
    tmdbId,
    name: `Title ${tmdbId}`,
    originalName: `Title ${tmdbId}`,
    year: 2001,
    endYear: null,
    firstAirDate: '2001-05-01',
    overview: 'A made-up title used only for testing.',
    posterPath: null,
    runtime: 100,
    genres: ['Drama'],
    voteAverage: 7,
    voteCount: 100,
    originalLanguage: 'en',
    countries: ['US'],
    directors: [],
    writers: [],
    cast: [],
    keywords: [],
    imdbId: null,
    status: 'Released',
    seasons: null,
    episodes: null,
    recommendations: [],
    similar: [],
    availability: null,
  };
}

function storeRecord(tmdbId: number, fetchedAt: number) {
  db.exec({
    sql: 'INSERT INTO cache.tmdb_title (key, data, region, fetched_at) VALUES (?, ?, ?, ?)',
    bind: [`movie:${tmdbId}`, JSON.stringify(details('movie', tmdbId)), 'CA', fetchedAt],
  });
}

/** A library film whose details were last fetched at `fetchedAt`. */
function libraryTitle(tmdbId: number, fetchedAt: number, imdbId: string | null = null) {
  db.exec({
    sql: `INSERT INTO title (id, kind, name, year, tmdb_id, imdb_id, source, created_at, updated_at) VALUES (?, 'movie', ?, 2001, ?, ?, 'search', 1, 1)`,
    bind: [`t${tmdbId}`, `Title ${tmdbId}`, tmdbId, imdbId],
  });
  storeRecord(tmdbId, fetchedAt);
}

/** Data health asked the refresh to fetch missing and out-of-date details first (trigger 10). */
function refreshFirst() {
  db.exec("INSERT INTO model_state (month, setting, value, previous, trigger, created_at) VALUES ('2026-11', 'refresh_first', 1, 0, 10, 1)");
}

const fetched = () => mocks.fetchDetails.mock.calls.map(([, , tmdbId]) => tmdbId as number);
const failures = () => rowsOf<{ source: string; key: string }>(db, 'SELECT source, key FROM cache.fetch_failure ORDER BY source, key');

beforeEach(async () => {
  db = await openTestDb('refresh');
  Object.assign(mocks.app, { tmdbKey: 'made-up-key', omdbKey: '' });
  mocks.online = true;
  mocks.fetchDetails.mockReset().mockImplementation(async (_key: string, kind: Kind, tmdbId: number) => details(kind, tmdbId));
  mocks.fetchOmdb.mockReset().mockResolvedValue(null);
});

describe('the daily refresh', () => {
  it('fetches 400 library titles a run, the longest unrefreshed first, and leaves the other stored records alone', async () => {
    manyTitles();
    storeRecord(9001, daysAgo(100));
    const summary = await refreshAll();
    expect(fetched()).toEqual(Array.from({ length: 400 }, (_, index) => index + 1));
    expect(summary).toMatchObject({ tmdb: 400, failures: 0, stoppedBecause: '' });
  });

  it('with data health asking for it, fetches every library title that is due, then the stored records past their refresh age, the oldest first', async () => {
    refreshFirst();
    manyTitles();
    libraryTitle(402, daysAgo(1)); // fetched yesterday: not due
    storeRecord(9001, daysAgo(40));
    storeRecord(9002, daysAgo(60));
    storeRecord(9003, daysAgo(2)); // not past its refresh age
    const summary = await refreshAll();
    expect(fetched()).toEqual([...Array.from({ length: 401 }, (_, index) => index + 1), 9002, 9001]);
    expect(summary).toMatchObject({ tmdb: 403, failures: 0, stoppedBecause: '' });
  });

  it('stops at a reached limit, before the stored records and the review scores', async () => {
    refreshFirst();
    mocks.app.omdbKey = 'made-up-key';
    libraryTitle(1, daysAgo(50), 'tt0000001');
    libraryTitle(2, daysAgo(45));
    libraryTitle(3, daysAgo(40));
    storeRecord(9001, daysAgo(60));
    const busy = new ServiceError('TMDB', 429, 'TMDB asked the app to slow down. It will try again later.');
    mocks.fetchDetails.mockImplementation(async (_key: string, kind: Kind, tmdbId: number) => {
      if (tmdbId === 2) throw busy;
      return details(kind, tmdbId);
    });
    const summary = await refreshAll();
    expect(fetched()).toEqual([1, 2]);
    expect(summary).toMatchObject({ tmdb: 1, failures: 1, stoppedBecause: busy.message });
    expect(failures()).toEqual([{ source: 'tmdb', key: 't2' }]);
    expect(mocks.fetchOmdb).not.toHaveBeenCalled();
    expect(refreshResultText(summary)).toBe('TMDB asked the app to slow down. It will try again later. 1 updated so far; the rest follows at the next refresh.');
  });

  it('carries on past a stored record that fails, and stops when the connection drops', async () => {
    refreshFirst();
    storeRecord(9001, daysAgo(70));
    storeRecord(9002, daysAgo(60));
    storeRecord(9003, daysAgo(50));
    mocks.fetchDetails.mockImplementation(async (_key: string, kind: Kind, tmdbId: number) => {
      if (tmdbId === 9001) throw new ServiceError('TMDB', 404, 'TMDB has no such title.');
      if (tmdbId === 9002) {
        mocks.online = false;
        throw new TypeError('Failed to fetch');
      }
      return details(kind, tmdbId);
    });
    const summary = await refreshAll();
    expect(fetched()).toEqual([9001, 9002]);
    expect(summary).toMatchObject({ tmdb: 0, failures: 1, stoppedBecause: 'No network.' });
    // Only the record TMDB answered for waits before it is tried again.
    expect(failures()).toEqual([{ source: 'record', key: 'movie:9001' }]);
  });

  it('fetches the review scores of library titles with an IMDb id once the details are done', async () => {
    mocks.app.omdbKey = 'made-up-key';
    libraryTitle(1, daysAgo(1), 'tt0000001');
    libraryTitle(2, daysAgo(1));
    const summary = await refreshAll();
    expect(fetched()).toEqual([]);
    expect(mocks.fetchOmdb.mock.calls.map(([, imdbId]) => imdbId)).toEqual(['tt0000001']);
    expect(summary).toMatchObject({ tmdb: 0, omdb: 1, stoppedBecause: '' });
  });

  it('fetches nothing without a network or a TMDB key', async () => {
    libraryTitle(1, daysAgo(40));
    mocks.online = false;
    expect(await refreshAll()).toMatchObject({ tmdb: 0, stoppedBecause: 'No network.' });
    mocks.online = true;
    mocks.app.tmdbKey = '';
    expect(await refreshAll()).toMatchObject({ tmdb: 0, stoppedBecause: 'No TMDB key.' });
    expect(fetched()).toEqual([]);
  });
});

describe('what Refresh now says when the refresh is over', () => {
  it('counts the titles whose details were updated', () => {
    expect(refreshResultText({ tmdb: 3, stoppedBecause: '' })).toBe("Refreshed: 3 titles' details updated.");
    expect(refreshResultText({ tmdb: 1, stoppedBecause: '' })).toBe("Refreshed: 1 title's details updated.");
  });

  it('says why it stopped, and that the rest follows', () => {
    expect(refreshResultText({ tmdb: 0, stoppedBecause: 'No network.' })).toBe('No network. 0 updated so far; the rest follows at the next refresh.');
  });
});
