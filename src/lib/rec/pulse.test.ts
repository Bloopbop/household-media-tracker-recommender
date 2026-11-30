// The monthly pulse and the check-in card's reading and writing, on real SQLite
// in memory and hand-written reviews.

import sqlite3InitModule, { type Database } from '@sqlite.org/sqlite-wasm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Query } from '../continue';
import { DEVICE_ONLY_SETTINGS_SQL, HOUSEHOLD_MIGRATIONS } from '../schema';
import { REVIEW_VERSION } from './checkin';
import { doneMonth, loadCard, loadPulses, markDone, savePulse } from './pulse';

type Sqlite3 = Awaited<ReturnType<typeof sqlite3InitModule>>;
let sqlite3: Sqlite3;
let db: Database;
let counter = 0;

beforeAll(async () => {
  sqlite3 = await sqlite3InitModule();
});

beforeEach(() => {
  db = new sqlite3.oo1.DB(`/pulse-${++counter}.db`, 'c');
  db.exec('PRAGMA foreign_keys = ON');
  HOUSEHOLD_MIGRATIONS.forEach((sql) => db.exec(sql));
});

const query: Query = (sql, bind = []) =>
  Promise.resolve(db.exec({ sql, bind: bind.length ? (bind as never) : undefined, rowMode: 'object', returnValue: 'resultRows' }) as never);

/** A saved review holding only what the card reads: its month. */
function reviewFor(month: string, version = REVIEW_VERSION) {
  db.exec({
    sql: 'INSERT INTO cqi_review (month, created_at, metrics) VALUES (?, ?, ?)',
    bind: [month, 1, JSON.stringify({ version, month, at: 1, modes: [] })],
  });
}

const rows = () => db.exec({ sql: 'SELECT month, profile_id, score, answered_at FROM pulse ORDER BY month, profile_id', rowMode: 'object', returnValue: 'resultRows' });

describe('the monthly pulse', () => {
  it('has no answers until someone taps', async () => {
    expect(await loadPulses('2026-11', query)).toEqual({ A: null, B: null });
  });

  it('keeps one answer per person and month, and a later tap replaces an earlier one', async () => {
    await savePulse('2026-11', 'A', 4, 1000, query);
    await savePulse('2026-11', 'B', 2, 2000, query);
    expect(await loadPulses('2026-11', query)).toEqual({ A: 4, B: 2 });
    await savePulse('2026-11', 'A', 5, 3000, query);
    expect(await loadPulses('2026-11', query)).toEqual({ A: 5, B: 2 });
    expect(rows()).toEqual([
      { month: '2026-11', profile_id: 'A', score: 5, answered_at: 3000 },
      { month: '2026-11', profile_id: 'B', score: 2, answered_at: 2000 },
    ]);
  });

  it('keeps each month’s answers apart', async () => {
    await savePulse('2026-11', 'A', 3, 1000, query);
    await savePulse('2026-12', 'A', 5, 2000, query);
    expect(await loadPulses('2026-11', query)).toEqual({ A: 3, B: null });
    expect(await loadPulses('2026-12', query)).toEqual({ A: 5, B: null });
  });

  it('takes only a whole number from 1 to 5', async () => {
    for (const bad of [0, 6, 3.5, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(savePulse('2026-11', 'A', bad, 1000, query)).rejects.toThrow('whole number from 1 to 5');
    }
    expect(rows()).toEqual([]);
  });

  it('is also held to that, and to the two people, by the table itself', () => {
    expect(() => db.exec("INSERT INTO pulse (month, profile_id, score, answered_at) VALUES ('2026-11', 'A', 6, 1)")).toThrow();
    expect(() => db.exec("INSERT INTO pulse (month, profile_id, score, answered_at) VALUES ('2026-11', 'A', 0, 1)")).toThrow();
    expect(() => db.exec("INSERT INTO pulse (month, profile_id, score, answered_at) VALUES ('2026-11', 'C', 3, 1)")).toThrow();
  });
});

describe('the card on For you', () => {
  it('has nothing to ask until a month has been reviewed', async () => {
    expect(await loadCard(query)).toBeNull();
  });

  it('asks about the latest review, with its answers so far', async () => {
    reviewFor('2026-10');
    reviewFor('2026-11');
    await savePulse('2026-11', 'B', 4, 1000, query);
    await savePulse('2026-10', 'A', 1, 1000, query);
    const card = await loadCard(query);
    expect(card?.review.month).toBe('2026-11');
    expect(card?.pulses).toEqual({ A: null, B: 4 });
  });

  it('goes away when the month is marked done, and comes back with the next review', async () => {
    reviewFor('2026-11');
    await markDone('2026-11', query);
    expect(await doneMonth(query)).toBe('2026-11');
    expect(await loadCard(query)).toBeNull();
    reviewFor('2026-12');
    expect((await loadCard(query))?.review.month).toBe('2026-12');
  });

  it('never moves the done marker back to an earlier month', async () => {
    await markDone('2026-12', query);
    await markDone('2026-11', query);
    expect(await doneMonth(query)).toBe('2026-12');
  });

  it('skips a review saved by another version of the review', async () => {
    reviewFor('2026-11', REVIEW_VERSION + 1);
    expect(await loadCard(query)).toBeNull();
  });

  it('keeps the done marker on this phone: a backup leaves it out', async () => {
    await markDone('2026-11', query);
    const matched = db.selectValue(`SELECT COUNT(*) FROM settings WHERE key = 'checkin_done_month' AND (${DEVICE_ONLY_SETTINGS_SQL})`);
    expect(matched).toBe(1);
    // The pulse answers are the household's, so they are not among the device-only settings.
    expect(db.selectValue(`SELECT COUNT(*) FROM sqlite_schema WHERE name = 'pulse'`)).toBe(1);
  });
});
