// The sweep of titles you may have seen (trigger 11): which titles it lists,
// what marking one seen records, and the offer, on real SQLite in memory and
// hand-written records shaped like the app's stored TMDB data.

import sqlite3InitModule, { type Database } from '@sqlite.org/sqlite-wasm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Query } from '../continue';
import { CACHE_MIGRATIONS, DEVICE_ONLY_SETTINGS_SQL, HOUSEHOLD_MIGRATIONS } from '../schema';
import { REVIEW_VERSION, share, sweepDecision } from './checkin';
import { loadSweep, markSweepDone, seenStatements, sweepItems, sweepOffer, topGenres, type SweepRecord } from './sweep';

type Sqlite3 = Awaited<ReturnType<typeof sqlite3InitModule>>;
let sqlite3: Sqlite3;
let db: Database;
let counter = 0;

beforeAll(async () => {
  sqlite3 = await sqlite3InitModule();
});

beforeEach(() => {
  db = new sqlite3.oo1.DB(`/sweep-${++counter}.db`, 'c');
  db.exec('PRAGMA foreign_keys = ON');
  HOUSEHOLD_MIGRATIONS.forEach((sql) => db.exec(sql));
  db.exec("ATTACH DATABASE ':memory:' AS cache");
  CACHE_MIGRATIONS.forEach((sql) => db.exec(sql));
});

const query: Query = (sql, bind = []) =>
  Promise.resolve(db.exec({ sql, bind: bind.length ? (bind as never) : undefined, rowMode: 'object', returnValue: 'resultRows' }) as never);

const record = (key: string, genres: string[], voteCount: number, name = `Title ${key}`): SweepRecord => ({
  key,
  name,
  year: 2001,
  genres,
  voteCount,
  posterPath: null,
});

describe('the titles a sweep lists', () => {
  it('draws from the genres the household has rated most', () => {
    expect(topGenres([['Drama', 'Crime'], ['Drama'], ['Comedy'], ['Crime', 'Drama'], ['Sci-Fi']])).toEqual(['Drama', 'Crime', 'Comedy']);
    expect(topGenres([])).toEqual([]);
  });

  it('lists the best-known titles in those genres that are not in the library, the most votes first', () => {
    const records = [
      record('movie:1', ['Drama'], 5000),
      record('movie:2', ['Comedy'], 9000),
      record('movie:3', ['Western'], 20000),
      record('movie:4', ['Crime', 'Drama'], 12000),
      record('movie:5', ['Drama'], 30000),
    ];
    const items = sweepItems(records, ['Drama', 'Crime'], new Set(['movie:5']));
    expect(items.map((item) => [item.key, item.genre])).toEqual([
      ['movie:4', 'Crime'],
      ['movie:1', 'Drama'],
    ]);
    expect(sweepItems(records, ['Drama', 'Crime', 'Comedy'], new Set(), 2).map((item) => item.key)).toEqual(['movie:5', 'movie:4']);
  });

  it('loads the list from the stored records and the library', async () => {
    const stored = (key: string, genres: string[], votes: number) =>
      db.exec({
        sql: 'INSERT INTO cache.tmdb_title (key, data, region, fetched_at) VALUES (?, ?, ?, 1)',
        bind: [key, JSON.stringify({ kind: key.split(':')[0], name: `Title ${key}`, year: 2001, genres, voteCount: votes, posterPath: '/p.jpg' }), 'CA'],
      });
    stored('movie:10', ['Drama'], 100);
    stored('movie:11', ['Drama'], 9000);
    stored('series:12', ['Drama', 'Crime'], 4000);
    stored('movie:13', ['Comedy'], 50000);
    db.exec("INSERT INTO title (id, kind, name, year, tmdb_id, source, created_at, updated_at) VALUES ('t10', 'movie', 'Rated one', 2001, 10, 'search', 1, 1)");
    db.exec("INSERT INTO rating (rater, title_id, score, rated_at, source) VALUES ('A', 't10', 8, 1, 'manual')");
    const sweep = await loadSweep(query);
    expect(sweep.genres).toEqual(['Drama']);
    expect(sweep.items.map((item) => [item.key, item.name, item.posterPath])).toEqual([
      ['movie:11', 'Title movie:11', '/p.jpg'],
      ['series:12', 'Title series:12', '/p.jpg'],
    ]);
  });
});

describe('marking a sweep title seen', () => {
  const run = (statements: { sql: string; bind?: unknown[] }[]) => statements.forEach((statement) => db.exec({ sql: statement.sql, bind: statement.bind as never }));
  const item = { key: 'movie:42', name: 'A Known Film', year: 1999 };

  it('adds it to the library as watched by that person, with their rating, all marked as from the sweep', () => {
    const { id, statements } = seenStatements(item, 'A', 7.5, null, 5);
    run(statements);
    expect(db.exec({ sql: 'SELECT kind, name, year, tmdb_id, source FROM title WHERE id = ?', bind: [id], rowMode: 'array', returnValue: 'resultRows' })).toEqual([
      ['movie', 'A Known Film', 1999, 42, 'sweep'],
    ]);
    expect(db.exec({ sql: 'SELECT profile_id, status FROM title_state WHERE title_id = ?', bind: [id], rowMode: 'array', returnValue: 'resultRows' })).toEqual([['A', 'watched']]);
    expect(db.exec({ sql: 'SELECT participants, source, completion FROM watch_event WHERE title_id = ?', bind: [id], rowMode: 'array', returnValue: 'resultRows' })).toEqual([[1, 'sweep', 1]]);
    expect(db.exec({ sql: 'SELECT rater, score, source FROM rating WHERE title_id = ?', bind: [id], rowMode: 'array', returnValue: 'resultRows' })).toEqual([['A', 7.5, 'sweep']]);
    // Not a pick, so no signal: the month's already-seen rate is about picks only.
    expect(db.selectValue('SELECT COUNT(*) FROM signal')).toBe(0);
  });

  it('marks both of you with an agreed rating, or none, and reuses a title already in the library', () => {
    db.exec("INSERT INTO title (id, kind, name, year, tmdb_id, source, created_at, updated_at) VALUES ('t42', 'movie', 'A Known Film', 1999, 42, 'search', 1, 1)");
    const { id, statements } = seenStatements(item, 'both', null, 't42', 5);
    run(statements);
    expect(id).toBe('t42');
    expect(db.selectValue('SELECT COUNT(*) FROM title')).toBe(1);
    expect(db.exec({ sql: "SELECT profile_id FROM title_state WHERE title_id = 't42' AND status = 'watched' ORDER BY profile_id", rowMode: 'array', returnValue: 'resultRows' })).toEqual([['A'], ['B']]);
    expect(db.selectValue("SELECT participants FROM watch_event WHERE title_id = 't42'")).toBe(3);
    expect(db.selectValue('SELECT COUNT(*) FROM rating')).toBe(0);
    run(seenStatements(item, 'both', 8, 't42', 6).statements);
    expect(db.exec({ sql: "SELECT rater, score FROM rating WHERE title_id = 't42'", rowMode: 'array', returnValue: 'resultRows' })).toEqual([['US', 8]]);
  });
});

describe('the sweep offer', () => {
  function reviewFor(month: string, seen: [number, number]) {
    const decisions = [sweepDecision({ alreadySeen: share(...seen) }, { number: 1 })];
    db.exec({
      sql: 'INSERT INTO cqi_review (month, created_at, metrics) VALUES (?, ?, ?)',
      bind: [month, 1, JSON.stringify({ version: REVIEW_VERSION, month, at: 1, modes: [], decisions })],
    });
  }

  it('is made by the latest review that offers one, until this phone marks it done', async () => {
    expect(await sweepOffer(query)).toBeNull();
    reviewFor('2027-01', [8, 25]);
    expect(await sweepOffer(query)).toBe('2027-01');
    await markSweepDone('2027-01', query);
    expect(await sweepOffer(query)).toBeNull();
    // A later review that offers another brings it back; one that does not, does not.
    reviewFor('2027-02', [2, 25]);
    expect(await sweepOffer(query)).toBeNull();
    reviewFor('2027-03', [9, 25]);
    expect(await sweepOffer(query)).toBe('2027-03');
  });

  it('never moves the done marker back, and keeps it on this phone: a backup leaves it out', async () => {
    await markSweepDone('2027-03', query);
    await markSweepDone('2027-01', query);
    expect(db.selectValue("SELECT value FROM settings WHERE key = 'sweep_done_month'")).toBe('2027-03');
    expect(db.selectValue(`SELECT COUNT(*) FROM settings WHERE key = 'sweep_done_month' AND (${DEVICE_ONLY_SETTINGS_SQL})`)).toBe(1);
  });
});
