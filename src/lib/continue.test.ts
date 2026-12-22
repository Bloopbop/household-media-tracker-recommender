// The Continue row: which series each mode lists, on hand-written series and on
// real SQLite in memory.

import sqlite3InitModule, { type Database } from '@sqlite.org/sqlite-wasm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CONTINUE_LIMIT, continueFor, continueLabel, loadContinue, type ContinueSeries, type Query } from './continue';
import { checkStatements, episodeCode } from './episodes';
import { CACHE_MIGRATIONS, HOUSEHOLD_MIGRATIONS } from './schema';
import type { EpisodeItem } from './types';

const TODAY = '2026-11-30';

function ep(season: number, number: number, airdate: string | null, checks: number[] = []): EpisodeItem {
  return { id: episodeCode(season, number), season, number, name: '', airdate, checks };
}

/** A series both people are watching, one episode of three checked off together. */
function together(id: string, extra: Partial<ContinueSeries> = {}): ContinueSeries {
  return {
    id,
    name: `Show ${id}`,
    year: 2024,
    posterPath: null,
    status: { A: 'watching', B: 'watching' },
    together: true,
    checkedAt: 1000,
    statusAt: 500,
    episodes: [ep(1, 1, '2024-01-01', [3]), ep(1, 2, '2024-01-08'), ep(1, 3, '2024-01-15')],
    ...extra,
  };
}

/** A series one person is watching on their own, one episode of three checked off. */
function solo(id: string, extra: Partial<ContinueSeries> = {}): ContinueSeries {
  return together(id, { status: { A: 'watching' }, together: false, episodes: [ep(1, 1, '2024-01-01', [1]), ep(1, 2, '2024-01-08'), ep(1, 3, '2024-01-15')], ...extra });
}

const ids = (items: { id: string }[]) => items.map((item) => item.id);

describe('which series a mode lists', () => {
  it('lists, for Together, a series both are watching together, with the next episode and how far they are', () => {
    expect(continueFor([together('a', { posterPath: '/a.png' })], 'US', TODAY)).toEqual([
      { id: 'a', name: 'Show a', year: 2024, posterPath: '/a.png', next: { season: 1, number: 2 }, watched: 1, aired: 3 },
    ]);
  });

  it('lists a series one person watches on their own for that person only', () => {
    const mine = solo('mine');
    const theirs = solo('theirs', { status: { B: 'watching' } });
    expect(ids(continueFor([mine, theirs], 'A', TODAY))).toEqual(['mine']);
    expect(ids(continueFor([mine, theirs], 'B', TODAY))).toEqual(['theirs']);
    expect(continueFor([mine, theirs], 'US', TODAY)).toEqual([]);
  });

  it('keeps a series the two watch together out of the person rows, and a solo one out of Together', () => {
    const shared = together('shared');
    const alone = solo('alone');
    expect(ids(continueFor([shared, alone], 'US', TODAY))).toEqual(['shared']);
    expect(ids(continueFor([shared, alone], 'A', TODAY))).toEqual(['alone']);
    expect(continueFor([shared, alone], 'B', TODAY)).toEqual([]);
  });

  it('counts one person’s progress by their own check-offs, not the other’s', () => {
    // Each watched on their own: Alex the first episode, Sam the first two.
    const apart = together('apart', {
      together: false,
      episodes: [ep(1, 1, '2024-01-01', [1, 2]), ep(1, 2, '2024-01-08', [2]), ep(1, 3, '2024-01-15')],
    });
    expect(continueFor([apart], 'A', TODAY)[0]).toMatchObject({ next: { season: 1, number: 2 }, watched: 1, aired: 3 });
    expect(continueFor([apart], 'B', TODAY)[0]).toMatchObject({ next: { season: 1, number: 3 }, watched: 2, aired: 3 });
    expect(continueFor([apart], 'US', TODAY)).toEqual([]);
  });

  it('treats a series both have set to Watching, with nothing checked off, as theirs together', () => {
    const set = together('set', { together: false, checkedAt: null, episodes: [ep(1, 1, '2024-01-01'), ep(1, 2, '2024-01-08')] });
    expect(continueFor([set], 'US', TODAY)[0]).toMatchObject({ id: 'set', next: { season: 1, number: 1 }, watched: 0, aired: 2 });
    expect(continueFor([set], 'A', TODAY)).toEqual([]);
    // One person's status alone is theirs.
    const mine = solo('mine', { checkedAt: null, episodes: [ep(1, 1, '2024-01-01')] });
    expect(ids(continueFor([mine], 'A', TODAY))).toEqual(['mine']);
    expect(continueFor([mine], 'US', TODAY)).toEqual([]);
  });

  it('needs both people watching for Together, and the person watching for their row', () => {
    const dropped = together('dropped', { status: { A: 'watching', B: 'dropped' } });
    expect(continueFor([dropped], 'US', TODAY)).toEqual([]);
    const watched = together('watched', { status: { A: 'watched', B: 'watched' } });
    const listed = together('listed', { status: { A: 'watchlist', B: 'watchlist' }, together: false });
    expect(continueFor([watched, listed], 'US', TODAY)).toEqual([]);
    expect(continueFor([watched, listed], 'A', TODAY)).toEqual([]);
    // Only Alex is watching, and Sam dropped it: it is still Alex's.
    expect(ids(continueFor([solo('alex', { status: { A: 'watching', B: 'dropped' } })], 'A', TODAY))).toEqual(['alex']);
  });
});

describe('what is left to watch', () => {
  it('leaves out a series that is caught up, and brings it back when a new episode airs', () => {
    const caughtUp = together('caught', {
      episodes: [ep(1, 1, '2026-11-01', [3]), ep(1, 2, '2026-11-08', [3]), ep(1, 3, '2026-12-05')],
    });
    expect(continueFor([caughtUp], 'US', TODAY)).toEqual([]);
    expect(continueFor([caughtUp], 'US', '2026-12-05')[0]).toMatchObject({ next: { season: 1, number: 3 }, watched: 2, aired: 3 });
  });

  it('leaves out a series with nothing aired yet', () => {
    expect(continueFor([together('future', { episodes: [ep(1, 1, '2099-01-01')] })], 'US', TODAY)).toEqual([]);
  });

  it('shows a series with no episode list without a next episode', () => {
    expect(continueFor([together('bare', { episodes: [] })], 'US', TODAY)).toEqual([
      { id: 'bare', name: 'Show bare', year: 2024, posterPath: null, next: null, watched: 0, aired: 0 },
    ]);
  });
});

describe("a card's label", () => {
  const item = { id: 't1', name: 'Sample Show', year: 2020, posterPath: null };
  it('names the series, the next episode and how far along', () => {
    expect(continueLabel({ ...item, next: { season: 2, number: 4 }, watched: 5, aired: 6 })).toBe('Sample Show, next S2 E4, 5 of 6 watched');
  });
  it('is the name alone for a series with no episode list', () => {
    expect(continueLabel({ ...item, next: null, watched: 0, aired: 0 })).toBe('Sample Show');
  });
});

describe('the order of the row', () => {
  it('puts the most recently watched first, by name when two tie, and shows at most twelve', () => {
    const many = Array.from({ length: CONTINUE_LIMIT + 3 }, (_, index) => together(`s${String(index).padStart(2, '0')}`, { checkedAt: 1000 + index }));
    const row = continueFor(many, 'US', TODAY);
    expect(row).toHaveLength(CONTINUE_LIMIT);
    expect(row[0].id).toBe('s14');
    expect(row.at(-1)?.id).toBe('s03');
    const tied = [together('b', { checkedAt: 5 }), together('a', { checkedAt: 5 })];
    expect(ids(continueFor(tied, 'US', TODAY))).toEqual(['a', 'b']);
  });

  it('counts the time Watching was set when nothing was checked off', () => {
    const set = together('set', { together: false, checkedAt: null, statusAt: 9000, episodes: [] });
    const older = together('older', { checkedAt: 2000 });
    expect(ids(continueFor([older, set], 'US', TODAY))).toEqual(['set', 'older']);
  });

  it('does not change what it is given', () => {
    const input = [together('a'), solo('b')];
    const copy = JSON.stringify(input);
    continueFor(input, 'US', TODAY);
    expect(JSON.stringify(input)).toBe(copy);
  });
});

// ---------------------------------------------------------------- the database

type Sqlite3 = Awaited<ReturnType<typeof sqlite3InitModule>>;
let sqlite3: Sqlite3;
let db: Database;
let counter = 0;

beforeAll(async () => {
  sqlite3 = await sqlite3InitModule();
});

beforeEach(() => {
  db = new sqlite3.oo1.DB(`/continue-${++counter}.db`, 'c');
  db.exec('PRAGMA foreign_keys = ON');
  HOUSEHOLD_MIGRATIONS.forEach((sql) => db.exec(sql));
  db.exec("ATTACH DATABASE ':memory:' AS cache");
  CACHE_MIGRATIONS.forEach((sql) => db.exec(sql));
});

const query: Query = (sql, bind = []) =>
  Promise.resolve(db.exec({ sql, bind: bind.length ? (bind as never) : undefined, rowMode: 'object', returnValue: 'resultRows' }) as never);

const T0 = 1_764_000_000_000;

function addTitle(id: string, kind: 'movie' | 'series', tmdbId: number) {
  db.exec({
    sql: `INSERT INTO title (id, kind, name, year, tmdb_id, source, created_at, updated_at) VALUES (?, ?, ?, 2024, ?, 'search', ?, ?)`,
    bind: [id, kind, `Show ${id}`, tmdbId, T0, T0],
  });
}

function addEpisodes(titleId: string, airdates: Record<string, string>) {
  for (const [code, airdate] of Object.entries(airdates)) {
    const [, season, number] = /^s(\d+)e(\d+)$/.exec(code) ?? [];
    db.exec({ sql: 'INSERT INTO episode (title_id, id, season, number, airdate) VALUES (?, ?, ?, ?, ?)', bind: [titleId, code, Number(season), Number(number), airdate] });
  }
}

function checkOff(titleId: string, episodeIds: string[], who: 'A' | 'B' | 'both', at: number) {
  for (const statement of checkStatements({ titleId, episodeIds, who, watchedOn: null }, at)) {
    db.exec({ sql: statement.sql, bind: statement.bind?.length ? (statement.bind as never) : undefined });
  }
}

describe('loading the series from the database', () => {
  it('finds the series checking an episode off set to Watching, with their episodes and posters', async () => {
    addTitle('one', 'series', 101);
    addEpisodes('one', { s1e1: '2024-01-01', s1e2: '2024-01-08', s1e3: '2024-01-15' });
    db.exec(`INSERT INTO cache.tmdb_title (key, data, region, fetched_at) VALUES ('series:101', '{"posterPath":"/one.png"}', NULL, 0)`);
    checkOff('one', ['s1e1'], 'both', T0 + 10);
    expect(await loadContinue('US', TODAY, query)).toEqual([
      { id: 'one', name: 'Show one', year: 2024, posterPath: '/one.png', next: { season: 1, number: 2 }, watched: 1, aired: 3 },
    ]);
    expect(await loadContinue('A', TODAY, query)).toEqual([]);
  });

  it('keeps each person’s solo series apart, and a series both checked off apart in both rows', async () => {
    addTitle('mine', 'series', 201);
    addEpisodes('mine', { s1e1: '2024-01-01', s1e2: '2024-01-08' });
    checkOff('mine', ['s1e1'], 'A', T0 + 10);
    addTitle('apart', 'series', 202);
    addEpisodes('apart', { s1e1: '2024-01-01', s1e2: '2024-01-08', s1e3: '2024-01-15' });
    checkOff('apart', ['s1e1'], 'A', T0 + 20);
    checkOff('apart', ['s1e1', 's1e2'], 'B', T0 + 30);
    expect((await loadContinue('A', TODAY, query)).map((item) => [item.id, item.next?.number, item.watched])).toEqual([
      ['apart', 2, 1],
      ['mine', 2, 1],
    ]);
    expect((await loadContinue('B', TODAY, query)).map((item) => [item.id, item.next?.number, item.watched])).toEqual([['apart', 3, 2]]);
    expect(await loadContinue('US', TODAY, query)).toEqual([]);
  });

  it('ignores movies, and series nobody has set to Watching', async () => {
    addTitle('film', 'movie', 301);
    db.exec("INSERT INTO title_state (profile_id, title_id, status, updated_at) VALUES ('A', 'film', 'watching', 1)");
    addTitle('later', 'series', 302);
    db.exec("INSERT INTO title_state (profile_id, title_id, status, updated_at) VALUES ('A', 'later', 'watchlist', 1)");
    expect(await loadContinue('A', TODAY, query)).toEqual([]);
    expect(await loadContinue('US', TODAY, query)).toEqual([]);
  });

  it('lists a series set to Watching by hand with no episode list, and Together’s when both set it', async () => {
    addTitle('bare', 'series', 401);
    db.exec(`INSERT INTO title_state (profile_id, title_id, status, updated_at) VALUES ('A', 'bare', 'watching', ${T0}), ('B', 'bare', 'watching', ${T0})`);
    expect(await loadContinue('US', TODAY, query)).toEqual([
      { id: 'bare', name: 'Show bare', year: 2024, posterPath: null, next: null, watched: 0, aired: 0 },
    ]);
    expect(await loadContinue('A', TODAY, query)).toEqual([]);
  });

  it('drops a series from the row once it is caught up', async () => {
    addTitle('short', 'series', 501);
    addEpisodes('short', { s1e1: '2020-01-01', s1e2: '2020-01-08' });
    checkOff('short', ['s1e1'], 'both', T0 + 10);
    expect(await loadContinue('US', TODAY, query)).toHaveLength(1);
    checkOff('short', ['s1e2'], 'both', T0 + 20);
    expect(await loadContinue('US', TODAY, query)).toEqual([]);
  });
});
