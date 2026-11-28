// The Pick signal, on real SQLite (in memory) with hand-written rows.

import sqlite3InitModule, { type Database } from '@sqlite.org/sqlite-wasm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pickStatement } from './picks';
import { HOUSEHOLD_MIGRATIONS } from './schema';

type Sqlite3 = Awaited<ReturnType<typeof sqlite3InitModule>>;
let sqlite3: Sqlite3;
let db: Database;
let counter = 0;

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

const run = (participants: number, titleId = 't1') => {
  const statement = pickStatement(titleId, participants, NOW, () => `pick-${++counter}`);
  db.exec({ sql: statement.sql, bind: statement.bind as never });
};
const picks = () =>
  db.exec({
    sql: "SELECT mode, title_key, title_id, slate_id, rank, session, arm FROM signal WHERE type = 'pick' ORDER BY mode",
    rowMode: 'object',
    returnValue: 'resultRows',
  }) as Record<string, unknown>[];
const impression = (id: string, mode: string, key: string, at: number, extra: { slate?: string; rank?: number; arm?: string } = {}) =>
  db.exec({
    sql: `INSERT INTO signal (id, at, mode, type, title_key, title_id, slate_id, rank, session, arm)
          VALUES (?, ?, ?, 'impression', ?, NULL, ?, ?, 'session-1', ?)`,
    bind: [id, at, mode, key, extra.slate ?? 'slate-1', extra.rank ?? 4, extra.arm ?? 'model'],
  });

beforeAll(async () => {
  sqlite3 = await sqlite3InitModule();
});

beforeEach(() => {
  db = new sqlite3.oo1.DB(`/picks-${++counter}.db`, 'c');
  db.exec('PRAGMA foreign_keys = ON');
  HOUSEHOLD_MIGRATIONS.forEach((sql, index) => {
    db.exec(sql);
    db.exec(`PRAGMA user_version = ${index + 1}`);
  });
  db.exec(`
    INSERT INTO title (id, kind, name, year, tmdb_id, source, created_at, updated_at) VALUES
      ('t1', 'series', 'Sample Show', 2020, 202, 'search', 1, 1),
      ('t2', 'series', 'Not Matched', NULL, NULL, 'stub', 1, 1)`);
});

describe('the Pick signal', () => {
  it('credits the slate, place and ranking that showed the title in the last 14 days', () => {
    impression('i1', 'US', 'series:202', NOW - 3 * DAY, { slate: 'slate-9', rank: 2, arm: 'reviews' });
    run(3);
    expect(picks()).toEqual([
      { mode: 'US', title_key: 'series:202', title_id: 't1', slate_id: 'slate-9', rank: 2, session: 'session-1', arm: 'reviews' },
    ]);
  });

  it('counts nothing for a title that was last shown longer ago, or never', () => {
    impression('i1', 'US', 'series:202', NOW - 15 * DAY);
    run(3);
    expect(picks()).toEqual([]);
    run(3, 't2');
    expect(picks()).toEqual([]);
  });

  it('counts a person’s own list only when that person took part', () => {
    impression('a1', 'A', 'series:202', NOW - DAY);
    impression('b1', 'B', 'series:202', NOW - DAY);
    run(2);
    expect(picks().map((pick) => pick.mode)).toEqual(['B']);
    run(1);
    expect(picks().map((pick) => pick.mode)).toEqual(['A', 'B']);
  });

  it('credits one list: the one that showed the title most recently, among those the watch counts for', () => {
    impression('us1', 'US', 'series:202', NOW - 2 * DAY);
    impression('a1', 'A', 'series:202', NOW - DAY);
    run(1);
    expect(picks().map((pick) => pick.mode)).toEqual(['A']);
    db.exec("DELETE FROM signal WHERE type = 'pick'");
    impression('us2', 'US', 'series:202', NOW - 3_600_000);
    run(1);
    expect(picks().map((pick) => pick.mode)).toEqual(['US']);
  });

  it('takes the latest time the title was shown in a list', () => {
    impression('old', 'US', 'series:202', NOW - 5 * DAY, { rank: 9 });
    impression('new', 'US', 'series:202', NOW - DAY, { rank: 1 });
    run(3);
    expect(picks()).toHaveLength(1);
    expect(picks()[0].rank).toBe(1);
  });
});
