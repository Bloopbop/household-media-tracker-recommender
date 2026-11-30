// The monthly review's loading, on real SQLite in memory and on hand-written
// library titles.

import sqlite3InitModule, { type Database } from '@sqlite.org/sqlite-wasm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Query } from '../continue';
import { CACHE_MIGRATIONS, HOUSEHOLD_MIGRATIONS } from '../schema';
import { dataHealth, loadMonth, monthHasActivity, outcomes, primaryGenre } from './review';
import { featureFor, inputFor, NOW, seenTogether } from './testkit';
import type { LibraryTitle } from './types';

type Sqlite3 = Awaited<ReturnType<typeof sqlite3InitModule>>;
let sqlite3: Sqlite3;
let db: Database;
let counter = 0;

beforeAll(async () => {
  sqlite3 = await sqlite3InitModule();
});

beforeEach(() => {
  db = new sqlite3.oo1.DB(`/review-${++counter}.db`, 'c');
  db.exec('PRAGMA foreign_keys = ON');
  HOUSEHOLD_MIGRATIONS.forEach((sql) => db.exec(sql));
  db.exec("ATTACH DATABASE ':memory:' AS cache");
  CACHE_MIGRATIONS.forEach((sql) => db.exec(sql));
});

const query: Query = (sql, bind = []) =>
  Promise.resolve(db.exec({ sql, bind: bind.length ? (bind as never) : undefined, rowMode: 'object', returnValue: 'resultRows' }) as never);

const at = (month: number, day: number) => new Date(2026, month - 1, day, 12).getTime();

function slate(id: string, mode: string, created: number, candidates: number, keys: { key: string; reserve?: number }[]) {
  db.exec({
    sql: `INSERT INTO slate (id, mode, model_version, weights, built_from, stats, created_at) VALUES (?, ?, 'v', '{}', 'f', ?, ?)`,
    bind: [id, mode, JSON.stringify({ candidates, ratings: 10, coldProfile: false, buildMs: 5 }), created],
  });
  keys.forEach((item, index) =>
    db.exec({
      sql: `INSERT INTO slate_item (slate_id, rank, title_key, score, availability, reserve, reason, evidence) VALUES (?, ?, ?, 1, 1, ?, 'r', '{}')`,
      bind: [id, index + 1, item.key, item.reserve ?? 0],
    }),
  );
}

let signals = 0;
function signal(when: number, mode: string, type: string, key: string, extra: { id?: string | null; arm?: string | null } = {}) {
  db.exec({
    sql: 'INSERT INTO signal (id, at, mode, type, title_key, title_id, arm) VALUES (?, ?, ?, ?, ?, ?, ?)',
    bind: [`s${++signals}`, when, mode, type, key, extra.id ?? null, extra.arm ?? null],
  });
}

describe('what a month logged', () => {
  beforeEach(() => {
    slate('n1', 'A', at(11, 10), 800, [{ key: 'movie:1' }, { key: 'movie:2' }, { key: 'movie:3', reserve: 1 }]);
    slate('n2', 'US', at(11, 20), 900, [{ key: 'movie:1' }, { key: 'series:9' }]);
    slate('d1', 'A', at(12, 2), 5, [{ key: 'movie:99' }]);
    signal(at(11, 10), 'A', 'impression', 'movie:1');
    signal(at(11, 11), 'A', 'impression', 'movie:1'); // the same pick shown again on another day
    signal(at(11, 10), 'A', 'impression', 'movie:2');
    signal(at(11, 20), 'US', 'impression', 'movie:1');
    signal(at(11, 12), 'A', 'seen', 'movie:2');
    signal(at(11, 15), 'A', 'pick', 'movie:1', { id: 't1', arm: 'model' });
    signal(at(11, 22), 'US', 'pick', 'series:9', { id: 't2', arm: 'explore' });
    signal(at(12, 3), 'A', 'impression', 'movie:99');
    signal(at(10, 28), 'A', 'impression', 'movie:50');
  });

  it('reads the picks shown in the month’s slates, leaving out reserves and other months', async () => {
    const rows = await loadMonth('2026-11', query);
    expect(rows.shown.map((row) => row.key).sort()).toEqual(['movie:1', 'movie:1', 'movie:2', 'series:9']);
  });

  it('takes the candidate count from the month’s latest slate', async () => {
    expect((await loadMonth('2026-11', query)).pool).toBe(900);
    expect((await loadMonth('2026-12', query)).pool).toBe(5);
    expect((await loadMonth('2027-03', query)).pool).toBe(0);
  });

  it('counts impressions, the distinct picks shown, those marked Seen it, and the watches credited to picks', async () => {
    const rows = await loadMonth('2026-11', query);
    expect(rows.impressions).toHaveLength(4);
    expect(rows.shownPicks).toBe(3); // A movie:1, A movie:2, Together movie:1
    expect(rows.seenPicks).toBe(1);
    expect(rows.picks).toEqual([
      { mode: 'A', id: 't1', arm: 'model' },
      { mode: 'US', id: 't2', arm: 'explore' },
    ]);
  });

  it('says whether anything was logged in a month', async () => {
    expect(await monthHasActivity('2026-11', query)).toBe(true);
    expect(await monthHasActivity('2026-12', query)).toBe(true);
    expect(await monthHasActivity('2026-09', query)).toBe(false);
  });
});

describe('data health', () => {
  const NOW_MS = Date.UTC(2026, 11, 1);
  const day = 86_400_000;

  function title(id: string, kind: string, tmdbId: number) {
    db.exec({
      sql: `INSERT INTO title (id, kind, name, year, tmdb_id, source, created_at, updated_at) VALUES (?, ?, ?, 2010, ?, 'search', 1, 1)`,
      bind: [id, kind, `Show ${id}`, tmdbId],
    });
  }
  function cached(key: string, data: object, ageDays: number) {
    db.exec({ sql: 'INSERT INTO cache.tmdb_title (key, data, region, fetched_at) VALUES (?, ?, NULL, ?)', bind: [key, JSON.stringify(data), NOW_MS - ageDays * day] });
  }

  it('counts library titles with their details cached, and cached records inside their refresh age', async () => {
    title('t1', 'movie', 1);
    title('t2', 'series', 2);
    title('t3', 'movie', 3); // nothing cached for it
    cached('movie:1', { kind: 'movie', status: 'Released', firstAirDate: '2010-01-01', year: 2010 }, 5); // refreshed within 30 days
    cached('series:2', { kind: 'series', status: 'Returning Series', firstAirDate: '2020-01-01', year: 2020 }, 10); // airing: 7 days
    cached('movie:50', { kind: 'movie', status: 'Released', firstAirDate: '2012-01-01', year: 2012 }, 40); // a candidate, 30 days
    const health = await dataHealth(NOW_MS, query);
    expect(health.complete).toEqual({ value: 2 / 3, hits: 2, n: 3 });
    expect(health.fresh).toEqual({ value: 1 / 3, hits: 1, n: 3 });
  });

  it('has no share to give for an empty library and cache', async () => {
    const health = await dataHealth(NOW_MS, query);
    expect(health.complete.value).toBeNull();
    expect(health.fresh.value).toBeNull();
  });
});

describe('what the picks watched came to', () => {
  /** Ten titles rated together, to give the liked points something to go on. */
  const base = [10, 9, 8, 8, 7, 7, 6, 6, 5, 5].map((score, index) => seenTogether(`base${index}`, `movie:${index}`, score));
  const separate = (id: string, a: number, b: number): LibraryTitle => ({
    id,
    key: `movie:${id}`,
    kind: 'movie',
    name: id,
    ratings: { A: { score: a, at: NOW }, B: { score: b, at: NOW } },
    states: {},
    events: [],
  });
  const library = [
    ...base,
    seenTogether('liked', 'movie:70', 9.5),
    seenTogether('flat', 'movie:71', 6),
    seenTogether('top', 'movie:72', 10),
    separate('both', 10, 10),
    separate('split', 10, 5),
  ];
  const input = inputFor(library, [], []);

  it('says whether a pick’s rating, for the mode it was shown in, is liked', () => {
    expect(
      outcomes(input, [
        { mode: 'US', id: 'liked', arm: 'model' },
        { mode: 'US', id: 'flat', arm: 'reviews' },
        { mode: 'A', id: 'top', arm: 'explore' },
      ]),
    ).toEqual([
      { arm: 'model', liked: true, score: 9.5 },
      { arm: 'reviews', liked: false, score: 6 },
      { arm: 'explore', liked: true, score: 10 },
    ]);
  });

  it('counts a Together pick rated separately as liked only if both liked it', () => {
    expect(outcomes(input, [{ mode: 'US', id: 'both', arm: 'model' }])[0]).toMatchObject({ liked: true, score: 10 });
    expect(outcomes(input, [{ mode: 'US', id: 'split', arm: 'model' }])[0]).toMatchObject({ liked: false, score: 7.5 });
    // For one person, their own rating is the one that counts.
    expect(outcomes(input, [{ mode: 'B', id: 'split', arm: 'model' }])[0]).toMatchObject({ liked: false, score: 5 });
    expect(outcomes(input, [{ mode: 'A', id: 'split', arm: 'model' }])[0]).toMatchObject({ liked: true, score: 10 });
  });

  it('gives no verdict for a pick with no rating that counts, or a title that is not in the library', () => {
    const unrated: LibraryTitle = { id: 'unrated', key: 'movie:80', kind: 'movie', name: 'u', ratings: {}, states: {}, events: [] };
    const result = outcomes(inputFor([...library, unrated], [], []), [
      { mode: 'US', id: 'unrated', arm: 'model' },
      { mode: 'US', id: 'gone', arm: 'model' },
      { mode: 'A', id: null, arm: null },
    ]);
    expect(result.every((outcome) => outcome.liked === null && outcome.score === null)).toBe(true);
  });
});

describe('a title’s primary genre', () => {
  it('is the first genre TMDB lists, by its label, and null when the record is not cached', () => {
    const input = inputFor([], [featureFor('movie:1', ['d:1', 'g:878', 'g:35', 'k:5'])], []);
    expect(primaryGenre(input, 'movie:1')).toBe('Label g:878');
    expect(primaryGenre(input, 'movie:2')).toBeNull();
    expect(primaryGenre(inputFor([], [featureFor('movie:3', ['d:1'])], []), 'movie:3')).toBeNull();
  });
});
