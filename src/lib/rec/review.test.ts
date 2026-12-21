// The monthly review's loading, on real SQLite in memory and on hand-written
// library titles.

import sqlite3InitModule, { type Database } from '@sqlite.org/sqlite-wasm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Query } from '../continue';
import { CACHE_MIGRATIONS, HOUSEHOLD_MIGRATIONS } from '../schema';
import type { Statement } from '../db';
import type { Rater } from '../types';
import { coverage, REVIEW_VERSION, share, type Decision, type ModeCheck, type Review } from './checkin';
import { START_WEIGHTS } from './types';
import { calibrationsBefore, changedLater, decisionStatements, loadCalibrations, loadExploratorySlots, loadFatigueDays, loadRefreshFirst, loadRelevance, loadWeights, relevanceBefore, weightsBefore } from './modelstate';
import { dataHealth, decide, loadMonth, monthHasActivity, outcomes, primaryGenre, ratingCounts, ratingsSince, satisfactionBefore } from './review';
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
    // Opened or reacted to in the month: A movie:1 (picked) and A movie:2 (Seen it). The pick of series:9 was never shown.
    expect(rows.touchedPicks).toBe(2);
    // No slate is kept for these picks' signals, so no profile score.
    expect(rows.picks).toEqual([
      { mode: 'A', id: 't1', arm: 'model', profile: null },
      { mode: 'US', id: 't2', arm: 'explore', profile: null },
    ]);
  });

  it('reads the profile score a pick was shown at from its slate, when the slate is still kept', async () => {
    db.exec({
      sql: `INSERT INTO slate_item (slate_id, rank, title_key, score, availability, reserve, reason, evidence) VALUES ('n1', 9, 'movie:77', 1, 1, 0, 'r', ?)`,
      bind: [JSON.stringify({ contributions: { content: 0.3, collaborative: 0.15, quality: 0.1 } })],
    });
    db.exec({ sql: `INSERT INTO signal (id, at, mode, type, title_key, title_id, slate_id, arm) VALUES ('p77', ?, 'A', 'pick', 'movie:77', 't77', 'n1', 'model')`, bind: [at(11, 25)] });
    const pick = (await loadMonth('2026-11', query)).picks.find((row) => row.id === 't77');
    expect(pick).toEqual({ mode: 'A', id: 't77', arm: 'model', profile: expect.closeTo(0.55, 9) });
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

describe('what the triggers decide, and the setting they save', () => {
  const run = (statements: Statement[]) => statements.forEach((statement) => db.exec({ sql: statement.sql, bind: statement.bind as never }));

  /** A month's review with only the variety numbers that trigger 5 reads, the staleness trigger 8 reads, and the data health trigger 10 reads. */
  function monthReview(
    month: string,
    shown: number,
    data: Review['data'] = { complete: share(0, 0), fresh: share(0, 0) },
    stale = share(0, 0),
    rates: Partial<Pick<Review, 'hitRate' | 'exploratoryHitRate' | 'baseRate' | 'modes'>> = {},
  ): Review {
    return {
      version: REVIEW_VERSION,
      month,
      at: 0,
      modes: [],
      coverage: coverage(Array.from({ length: shown }, (_, i) => `k${i}`), 100),
      genre: { value: 0.3, impressions: 50, genre: 'Drama' },
      hitRate: share(0, 0),
      exploratoryHitRate: share(0, 0),
      baseRate: share(0, 0),
      alreadySeen: share(0, 0),
      stale,
      meanRating: { value: null, n: 0 },
      data,
      ...rates,
    };
  }

  /** Runs a month's review as runReview saves it: the review and its changes together. */
  async function review(month: string, shown: number, now = 1_000, data?: Review['data'], stale?: Review['stale'], rates?: Parameters<typeof monthReview>[4]) {
    const saved = monthReview(month, shown, data, stale, rates);
    const { decisions, changes } = await decide(saved, now, query);
    saved.decisions = decisions;
    db.exec({
      sql: `INSERT INTO cqi_review (month, created_at, metrics) VALUES (?, ?, ?)
            ON CONFLICT (month) DO UPDATE SET created_at = excluded.created_at, metrics = excluded.metrics`,
      bind: [month, now, JSON.stringify(saved)],
    });
    run(changes);
    return decisions;
  }

  /** A trigger's decision in a review, whatever its place in the list. */
  const of = <T extends number>(decisions: Decision[], trigger: T) => decisions.find((decision) => decision.trigger === trigger);

  const rows = () => query<{ month: string; setting: string; value: number; previous: number; trigger: number }>(
    'SELECT month, setting, value, previous, trigger FROM model_state ORDER BY month',
  );

  it('starts from 0.7, and changes nothing in the three baseline months', async () => {
    expect(await loadRelevance(query)).toBe(0.7);
    for (const month of ['2026-11', '2026-12', '2027-01']) {
      const decision = of(await review(month, 5), 5);
      expect(decision).toMatchObject({ before: 0.7, after: 0.7, proposed: 0.6, held: 'baseline' });
    }
    expect(await rows()).toEqual([]);
    expect(await loadRelevance(query)).toBe(0.7);
  });

  it('saves a change from the fourth month on, when two months in a row call for it, with the value before it', async () => {
    for (const month of ['2026-11', '2026-12', '2027-01']) await review(month, 5);
    // The third, a baseline month, is the first of the two.
    expect(of(await review('2027-02', 5), 5)).toMatchObject({ before: 0.7, after: 0.6, held: null, review: 4, earlier: 'same' });
    expect(await rows()).toEqual([{ month: '2027-02', setting: 'relevance', value: 0.6, previous: 0.7, trigger: 5 }]);
    expect(await loadRelevance(query)).toBe(0.6);
    // The month after a change gives it time; the next one may change it again.
    expect(of(await review('2027-03', 5), 5)).toMatchObject({ before: 0.6, after: 0.6, held: 'waiting', earlier: 'changed' });
    expect(of(await review('2027-04', 5), 5)).toMatchObject({ before: 0.6, after: 0.5, earlier: 'same' });
    // Too many shown for one month only: it waits.
    expect(of(await review('2027-05', 50), 5)).toMatchObject({ before: 0.5, after: 0.5, cause: 'coverage-high', held: 'waiting', earlier: 'changed' });
    expect(of(await review('2027-06', 50), 5)).toMatchObject({ before: 0.5, after: 0.6, earlier: 'same' });
    expect((await rows()).map((row) => [row.month, row.value, row.previous])).toEqual([
      ['2027-02', 0.6, 0.7],
      ['2027-04', 0.5, 0.6],
      ['2027-06', 0.6, 0.5],
    ]);
    expect(await loadRelevance(query)).toBe(0.6);
  });

  it('waits when the month before had no check-in, or said otherwise', async () => {
    for (const month of ['2026-11', '2026-12']) await review(month, 5);
    await review('2027-01', 20);
    expect(of(await review('2027-02', 5), 5)).toMatchObject({ after: 0.7, held: 'waiting', earlier: 'different' });
    // March was not reviewed (the phone was not opened), so April starts a new run.
    expect(of(await review('2027-04', 5), 5)).toMatchObject({ after: 0.7, held: 'waiting', earlier: 'missing' });
    expect(await rows()).toEqual([]);
  });

  it('decides the same way when a month is run again, and moves nothing twice', async () => {
    for (const month of ['2026-11', '2026-12', '2027-01']) await review(month, 5);
    await review('2027-02', 5);
    expect(of(await review('2027-02', 5, 2_000), 5)).toMatchObject({ before: 0.7, after: 0.6 });
    expect(await rows()).toHaveLength(1);
    expect(await loadRelevance(query)).toBe(0.6);
    // Run again after the numbers moved back into their targets, the change is taken back.
    expect(of(await review('2027-02', 20, 3_000), 5)).toMatchObject({ before: 0.7, after: 0.7, cause: 'in-band' });
    expect(await rows()).toEqual([]);
    expect(await loadRelevance(query)).toBe(0.7);
  });

  it('keeps an earlier month’s decisions once a later month has changed the setting', async () => {
    for (const month of ['2026-11', '2026-12', '2027-01']) await review(month, 5);
    const february = await review('2027-02', 5);
    await review('2027-03', 5);
    await review('2027-04', 5);
    expect(await changedLater('2027-02', query)).toBe(true);
    expect(await changedLater('2027-04', query)).toBe(false);
    expect(await review('2027-02', 50, 4_000)).toEqual(february);
    expect((await rows()).map((row) => [row.month, row.value])).toEqual([
      ['2027-02', 0.6],
      ['2027-04', 0.5],
    ]);
    expect(await relevanceBefore('2027-04', query)).toBe(0.6);
    expect(await relevanceBefore('2027-02', query)).toBe(0.7);
  });

  it('has the refresh fetch missing details first from the month data health falls short, baseline or not, until it recovers', async () => {
    const short = { complete: share(95, 100), fresh: share(900, 1000) };
    const healthy = { complete: share(100, 100), fresh: share(950, 1000) };
    expect(await loadRefreshFirst(query)).toBe(false);
    expect(of(await review('2026-11', 20, 1_000, short), 10)).toMatchObject({ trigger: 10, before: 0, after: 1, cause: 'unmatched', review: 1 });
    expect(await rows()).toEqual([{ month: '2026-11', setting: 'refresh_first', value: 1, previous: 0, trigger: 10 }]);
    expect(await loadRefreshFirst(query)).toBe(true);
    // Run again, it decides the same and writes the row once.
    expect(of(await review('2026-11', 20, 2_000, short), 10)).toMatchObject({ before: 0, after: 1 });
    expect(await rows()).toHaveLength(1);
    // Still short: it stays on, with no new row.
    expect(of(await review('2026-12', 20, 1_000, { complete: share(100, 100), fresh: share(700, 1000) }), 10)).toMatchObject({ before: 1, after: 1, cause: 'expired' });
    expect(await rows()).toHaveLength(1);
    // Back within the targets: the usual order, kept as a change with the value before it.
    expect(of(await review('2027-01', 20, 1_000, healthy), 10)).toMatchObject({ before: 1, after: 0, cause: 'healthy' });
    expect((await rows()).map((row) => [row.month, row.setting, row.value, row.previous])).toEqual([
      ['2026-11', 'refresh_first', 1, 0],
      ['2027-01', 'refresh_first', 0, 1],
    ]);
    expect(await loadRefreshFirst(query)).toBe(false);
    // The relevance weight is untouched.
    expect(await loadRelevance(query)).toBe(0.7);
  });

  it('rests titles sooner after two stale months from the fourth on, and goes back the first month they are not', async () => {
    const stale = share(80, 100);
    const fresh = share(50, 100);
    expect(await loadFatigueDays(query)).toBe(5);
    for (const month of ['2026-11', '2026-12', '2027-01']) {
      expect(of(await review(month, 20, 1_000, undefined, stale), 8)).toMatchObject({ before: 5, after: 5, cause: 'stale', held: 'baseline' });
    }
    expect(await rows()).toEqual([]);
    // The third, a baseline month, is the first of the two.
    expect(of(await review('2027-02', 20, 1_000, undefined, stale), 8)).toMatchObject({ before: 5, after: 3, held: null, earlier: 'same', review: 4 });
    expect(await rows()).toEqual([{ month: '2027-02', setting: 'fatigue_days', value: 3, previous: 5, trigger: 8 }]);
    expect(await loadFatigueDays(query)).toBe(3);
    // Still stale: it stays at 3, with no new row.
    expect(of(await review('2027-03', 20, 1_000, undefined, stale), 8)).toMatchObject({ before: 3, after: 3, cause: 'stale', held: null });
    expect(await rows()).toHaveLength(1);
    // Reacted to again: back to 5 at once, kept with the value before it.
    expect(of(await review('2027-04', 20, 1_000, undefined, fresh), 8)).toMatchObject({ before: 3, after: 5, cause: 'fresh' });
    expect((await rows()).map((row) => [row.month, row.setting, row.value, row.previous])).toEqual([
      ['2027-02', 'fatigue_days', 3, 5],
      ['2027-04', 'fatigue_days', 5, 3],
    ]);
    expect(await loadFatigueDays(query)).toBe(5);
    // The month after a change gives it time, as for trigger 5.
    expect(of(await review('2027-05', 20, 1_000, undefined, stale), 8)).toMatchObject({ after: 5, held: 'waiting', earlier: 'changed' });
    expect(of(await review('2027-06', 20, 1_000, undefined, stale), 8)).toMatchObject({ after: 3, earlier: 'same' });
    // The relevance weight is untouched.
    expect(await loadRelevance(query)).toBe(0.7);
  });

  it('adds an exploratory slot after two months of exploratory picks liked nearly as often as the rest, from the fourth on', async () => {
    const close = { exploratoryHitRate: share(5, 10), hitRate: share(11, 20), baseRate: share(30, 100) };
    const low = { exploratoryHitRate: share(1, 10), hitRate: share(10, 20), baseRate: share(30, 100) };
    const at = (month: string, rates: typeof close) => review(month, 20, 1_000, undefined, undefined, rates);
    expect(await loadExploratorySlots(query)).toBe(4);
    for (const month of ['2026-11', '2026-12', '2027-01']) expect(of(await at(month, close), 6)).toMatchObject({ after: 4, proposed: 5, held: 'baseline' });
    expect(of(await at('2027-02', close), 6)).toMatchObject({ before: 4, after: 5, earlier: 'same', review: 4 });
    expect(await rows()).toEqual([{ month: '2027-02', setting: 'exploratory_slots', value: 5, previous: 4, trigger: 6 }]);
    expect(await loadExploratorySlots(query)).toBe(5);
    // Run again, it decides the same and moves nothing twice.
    expect(of(await at('2027-02', close), 6)).toMatchObject({ before: 4, after: 5 });
    expect(await rows()).toHaveLength(1);
    // The month after a change waits; two low months then take one away.
    expect(of(await at('2027-03', low), 6)).toMatchObject({ before: 5, after: 5, held: 'waiting', earlier: 'changed' });
    expect(of(await at('2027-04', low), 6)).toMatchObject({ before: 5, after: 4, earlier: 'same' });
    expect(await loadExploratorySlots(query)).toBe(4);
    // The other settings are untouched.
    expect(await loadRelevance(query)).toBe(0.7);
    expect(await loadFatigueDays(query)).toBe(5);
  });

  /** A picks test for a mode that ran, with this lift. */
  const tested = (lift: number): ModeCheck => ({
    mode: 'A',
    rated: 60,
    testSize: 12,
    draws: 10,
    result: { precision: 0.3, baseline: 0.3 - lift, lift, recall: 0.4, chance: 0.05, candidates: 200 },
    tuned: null,
    why: '',
  });
  let titles = 0;
  /** Ratings made on a day of a month. */
  function rate(count: number, month: number, day: number, year = 2026, raters: readonly Rater[] = ['A']) {
    for (let i = 0; i < count; i++) {
      const id = `rated-${++titles}`;
      db.exec({ sql: `INSERT INTO title (id, kind, name, year, tmdb_id, source, created_at, updated_at) VALUES (?, 'movie', ?, 2010, ?, 'search', 1, 1)`, bind: [id, `Film ${titles}`, titles] });
      for (const rater of raters) {
        db.exec({ sql: `INSERT INTO rating (rater, title_id, score, rated_at, source) VALUES (?, ?, 8, ?, 'app')`, bind: [rater, id, new Date(year, month - 1, day, 12).getTime()] });
      }
    }
  }

  it('counts the ratings since the check-ins began, or since the month the balance last changed', async () => {
    rate(10, 10, 20); // before the first month reviewed
    rate(5, 11, 3);
    rate(7, 12, 9);
    await review('2026-11', 20);
    await review('2026-12', 20);
    expect(await ratingsSince('2026-11', query)).toBe(5);
    expect(await ratingsSince('2026-12', query)).toBe(12);
    // Before any review, from the month itself.
    db.exec('DELETE FROM cqi_review');
    expect(await ratingsSince('2026-12', query)).toBe(7);
  });

  it('works out the satisfaction of the two months before, from their reviews and pulse answers', async () => {
    db.exec(`INSERT INTO pulse (month, profile_id, score, answered_at) VALUES ('2027-01', 'A', 4, 1), ('2027-01', 'B', 2, 1), ('2026-12', 'A', 5, 1)`);
    const saved = (month: string, value: number | null) => ({ ...monthReview(month, 5), meanRating: { value, n: value == null ? 0 : 3 } });
    // January: 60 x 8 / 10 + 40 x 3 / 5 = 72. December: 60 x 7 / 10 + 40 x 5 / 5 = 82.
    expect(await satisfactionBefore('2027-02', [saved('2027-01', 8), saved('2026-12', 7)], query)).toEqual([72, 82]);
    expect(await satisfactionBefore('2027-02', [saved('2027-01', null)], query)).toEqual([null, null]);
  });

  it('changes the balance with a row for each part after 25 new ratings and a better search, and undoes it when the lift falls', async () => {
    const better = { content: 0.55, collaborative: 0.25, quality: 0.2 };
    const search = { modes: 1, current: { content: 0.47, collaborative: 0.32, quality: 0.21 }, best: better, train: { current: 0.3, best: 0.36 }, fresh: { current: 0.3, best: 0.34 } };
    for (const month of ['2026-11', '2026-12', '2027-01']) await review(month, 20);
    rate(30, 1, 15, 2027);
    const run = async (month: string, lift: number, now = 1_000) => {
      const saved = monthReview(month, 20, undefined, undefined, { modes: [tested(lift)] });
      const { decisions, changes } = await decide(saved, now, query, { search });
      saved.decisions = decisions;
      db.exec({
        sql: `INSERT INTO cqi_review (month, created_at, metrics) VALUES (?, ?, ?) ON CONFLICT (month) DO UPDATE SET metrics = excluded.metrics`,
        bind: [month, now, JSON.stringify(saved)],
      });
      changes.forEach((statement) => db.exec({ sql: statement.sql, bind: statement.bind as never }));
      return of(decisions, 1)!;
    };
    expect(await run('2027-02', 0.1)).toMatchObject({ cause: 'ratings', after: better, held: null, newRatings: 30 });
    expect((await rows()).filter((row) => row.trigger === 1).map((row) => [row.setting, row.value, row.previous]).sort()).toEqual([
      ['weight_collaborative', 0.25, START_WEIGHTS.collaborative / 0.95],
      ['weight_content', 0.55, START_WEIGHTS.content / 0.95],
      ['weight_quality', 0.2, START_WEIGHTS.quality / 0.95],
    ]);
    expect(await loadWeights(query)).toEqual({ ...better, partner: START_WEIGHTS.partner });
    expect(await weightsBefore('2027-02', query)).toEqual(START_WEIGHTS);
    // Run again, it decides the same and writes the rows once.
    expect(await run('2027-02', 0.1, 2_000)).toMatchObject({ after: better });
    expect((await rows()).filter((row) => row.trigger === 1)).toHaveLength(3);
    // The next check-in finds the lift lower than before the change: back to the balance before it.
    const undo = await run('2027-03', 0.06);
    expect(undo).toMatchObject({ cause: 'rollback', before: better, earlierLift: 0.1, lift: 0.06 });
    const restored = await loadWeights(query);
    for (const part of ['content', 'collaborative', 'quality'] as const) {
      expect(restored[part] / (restored.content + restored.collaborative + restored.quality)).toBeCloseTo(START_WEIGHTS[part] / 0.95, 9);
    }
    // New ratings count again from the end of the month the balance last changed.
    rate(4, 4, 2, 2027);
    expect(await ratingsSince('2027-04', query)).toBe(4);
  });

  it('counts each rater’s ratings as their profile does: a person’s own, else the agreed one', async () => {
    rate(3, 11, 5); // Sam alone
    rate(4, 11, 6, 2026, ['US']); // agreed only
    rate(2, 11, 7, 2026, ['A', 'US']); // both Sam's and agreed: counted once for Sam
    rate(5, 12, 2, 2026, ['US']); // after the month
    expect(await ratingCounts('2026-11', query)).toEqual({ A: 9, B: 6, US: 6 });
    expect(await ratingCounts('2026-12', query)).toEqual({ A: 14, B: 11, US: 11 });
  });

  it('saves each rater’s calibration as rows, fits a rater first and after 10 new ratings, and refits everyone on a drift', async () => {
    const fit = (a: number, b: number) => ({ a, b, n: 100, liked: 0.3 });
    const save = async (month: string, measured: Parameters<typeof decide>[3]) => {
      const saved = monthReview(month, 20);
      const { decisions, changes } = await decide(saved, 1_000, query, measured);
      saved.decisions = decisions;
      db.exec({ sql: `INSERT INTO cqi_review (month, created_at, metrics) VALUES (?, 1000, ?) ON CONFLICT (month) DO UPDATE SET metrics = excluded.metrics`, bind: [month, JSON.stringify(saved)] });
      changes.forEach((statement) => db.exec({ sql: statement.sql, bind: statement.bind as never }));
      return of(decisions, 9)!;
    };
    rate(12, 11, 5);
    expect(await ratingCounts('2026-11', query)).toEqual({ A: 12 });
    expect(await save('2026-11', { fits: { A: fit(-2, 4), US: fit(-3, 5) } })).toMatchObject({ cause: 'refit', refit: ['A', 'US'] });
    expect(await loadCalibrations(query)).toEqual({ A: { ...fit(-2, 4), ratings: 12 }, US: { ...fit(-3, 5), ratings: 0 } });
    expect((await rows()).filter((row) => row.trigger === 9)).toHaveLength(10);
    expect(await calibrationsBefore('2026-11', query)).toEqual({});
    // Run again: the same rows, written once.
    await save('2026-11', { fits: { A: fit(-2, 4), US: fit(-3, 5) } });
    expect((await rows()).filter((row) => row.trigger === 9)).toHaveLength(10);
    // Nine new ratings of A's: no refit. The tenth: A is refitted, from the fit before.
    rate(9, 12, 5);
    expect(await save('2026-12', { fits: { A: fit(-1, 3), US: fit(-1, 3) } })).toMatchObject({ cause: 'none', refit: [] });
    rate(1, 1, 5, 2027);
    const refit = await save('2027-01', { fits: { A: fit(-1, 3), US: fit(-1, 3) } });
    expect(refit).toMatchObject({ cause: 'refit', refit: ['A'] });
    expect((await rows()).find((row) => row.month === '2027-01' && row.setting === 'calibration_A_a')).toMatchObject({ value: -1, previous: -2 });
    // The picks watched liked far less often than predicted: everyone is refitted.
    const drift = await save('2027-02', { fits: { A: fit(-4, 2), US: fit(-4, 2) }, picks: [{ mode: 'A', profile: 0.9, liked: false }] });
    expect(drift).toMatchObject({ cause: 'drift', refit: ['A', 'US'], drift: { n: 1, actual: 0 } });
    expect(await loadCalibrations(query)).toEqual({ A: { ...fit(-4, 2), ratings: 22 }, US: { ...fit(-4, 2), ratings: 0 } });
  });

  it('writes no row for a decision that changes nothing, and clears what an earlier run wrote', () => {
    const decision = { trigger: 5, setting: 'relevance', before: 0.7, after: 0.7, cause: 'in-band', proposed: null, held: null, review: 4 } as const;
    expect(decisionStatements('2027-02', [decision], 1).map((statement) => statement.sql.split(' ')[0])).toEqual(['DELETE']);
    expect(decisionStatements('2027-02', [{ ...decision, after: 0.6 }], 1).map((statement) => statement.sql.split(' ')[0])).toEqual(['DELETE', 'INSERT']);
    expect(decisionStatements('2027-02', [], 1)).toEqual([]);
  });
});
