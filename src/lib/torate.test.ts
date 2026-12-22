// The To rate shelf: which watched titles each mode is asked to rate, on real
// SQLite in memory. Sample titles only.

import sqlite3InitModule, { type Database } from '@sqlite.org/sqlite-wasm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Query } from './continue';
import { CACHE_MIGRATIONS, HOUSEHOLD_MIGRATIONS } from './schema';
import { loadToRate, TO_RATE_DAYS, TO_RATE_LIMIT } from './torate';

type Sqlite3 = Awaited<ReturnType<typeof sqlite3InitModule>>;
let sqlite3: Sqlite3;
let db: Database;
let counter = 0;

beforeAll(async () => {
  sqlite3 = await sqlite3InitModule();
});

beforeEach(() => {
  db = new sqlite3.oo1.DB(`/torate-${++counter}.db`, 'c');
  db.exec('PRAGMA foreign_keys = ON');
  HOUSEHOLD_MIGRATIONS.forEach((sql) => db.exec(sql));
  db.exec("ATTACH DATABASE ':memory:' AS cache");
  CACHE_MIGRATIONS.forEach((sql) => db.exec(sql));
});

const query: Query = (sql, bind = []) =>
  Promise.resolve(db.exec({ sql, bind: bind.length ? (bind as never) : undefined, rowMode: 'object', returnValue: 'resultRows' }) as never);

const DAY = 86_400_000;
const NOW = 1_766_000_000_000;
let tmdb = 100;
let events = 0;

function addTitle(id: string, kind: 'movie' | 'series' = 'movie') {
  db.exec({
    sql: `INSERT INTO title (id, kind, name, year, tmdb_id, source, created_at, updated_at) VALUES (?, ?, ?, 2024, ?, 'search', 0, 0)`,
    bind: [id, kind, `Film ${id}`, ++tmdb],
  });
}

/** A watch of a whole title: participants 1 is Alex (A), 2 Sam (B), 3 both. */
function watch(
  titleId: string,
  participants: 1 | 2 | 3,
  daysAgo: number,
  extra: { source?: string; completion?: number; episode?: string } = {},
) {
  db.exec({
    sql: `INSERT INTO watch_event (id, title_id, episode_id, participants, watched_on, completion, is_rewatch, source, created_at)
          VALUES (?, ?, ?, ?, NULL, ?, 0, ?, ?)`,
    bind: [`w${++events}`, titleId, extra.episode ?? null, participants, extra.completion ?? 1, extra.source ?? 'manual', NOW - daysAgo * DAY],
  });
}

function rate(rater: 'A' | 'B' | 'US', titleId: string, score = 8) {
  db.exec({ sql: `INSERT INTO rating (rater, title_id, score, rated_at, source) VALUES (?, ?, ?, 0, 'manual')`, bind: [rater, titleId, score] });
}

const ids = async (mode: 'A' | 'B' | 'US') => (await loadToRate(mode, NOW, query)).map((item) => item.id);

describe('who is asked to rate a watch', () => {
  it('asks the person who watched, and not the other', async () => {
    addTitle('alone');
    watch('alone', 1, 1);
    expect(await ids('A')).toEqual(['alone']);
    expect(await ids('B')).toEqual([]);
    expect(await ids('US')).toEqual([]);
  });

  it('asks each person and the two together about a watch together', async () => {
    addTitle('both');
    watch('both', 3, 1);
    expect(await ids('A')).toEqual(['both']);
    expect(await ids('B')).toEqual(['both']);
    expect(await ids('US')).toEqual(['both']);
  });

  it("takes a title off a person's shelf once they rate it, or once the two agree a rating", async () => {
    addTitle('mine');
    addTitle('agreed');
    watch('mine', 3, 1);
    watch('agreed', 3, 2);
    rate('A', 'mine');
    rate('US', 'agreed');
    expect(await ids('A')).toEqual([]);
    expect(await ids('B')).toEqual(['mine']);
  });

  it("keeps a title on Together's shelf until there is an agreed rating, whatever each person gave", async () => {
    addTitle('both');
    watch('both', 3, 1);
    rate('A', 'both');
    rate('B', 'both');
    expect(await ids('US')).toEqual(['both']);
    rate('US', 'both');
    expect(await ids('US')).toEqual([]);
  });
});

describe('which watches count', () => {
  it('counts watches logged by hand and with Seen it, not from the sweep or the vault import', async () => {
    for (const source of ['manual', 'slate', 'sweep', 'vault']) {
      addTitle(source);
      watch(source, 1, 1, { source });
    }
    expect((await ids('A')).sort()).toEqual(['manual', 'slate']);
  });

  it('leaves out an episode check-off and a watch given up partway', async () => {
    addTitle('series', 'series');
    addTitle('gave-up');
    watch('series', 1, 1, { episode: 's1e1', source: 'episode' });
    watch('series', 1, 1, { episode: 's1e2' });
    watch('gave-up', 1, 1, { completion: 0.5 });
    expect(await ids('A')).toEqual([]);
  });

  it(`keeps a watch for ${TO_RATE_DAYS} days`, async () => {
    addTitle('recent');
    addTitle('old');
    watch('recent', 1, TO_RATE_DAYS - 1);
    watch('old', 1, TO_RATE_DAYS + 1);
    expect(await ids('A')).toEqual(['recent']);
  });
});

describe('the order of the shelf', () => {
  it(`puts the latest watch first, lists a title once, and shows at most ${TO_RATE_LIMIT}`, async () => {
    for (let i = 0; i < TO_RATE_LIMIT + 3; i++) {
      addTitle(`t${i}`);
      watch(`t${i}`, 1, 30 - i);
    }
    watch('t0', 1, 0.5); // watched again, most recently of all
    const shelf = await ids('A');
    expect(shelf).toHaveLength(TO_RATE_LIMIT);
    expect(shelf[0]).toBe('t0');
    expect(shelf.slice(1, 4)).toEqual([`t${TO_RATE_LIMIT + 2}`, `t${TO_RATE_LIMIT + 1}`, `t${TO_RATE_LIMIT}`]);
  });

  it('carries the name, kind, year and poster', async () => {
    addTitle('one', 'series');
    db.exec(`INSERT INTO cache.tmdb_title (key, data, region, fetched_at) VALUES ('series:${tmdb}', '{"posterPath":"/one.png"}', NULL, 0)`);
    watch('one', 2, 1);
    expect(await loadToRate('B', NOW, query)).toEqual([
      { id: 'one', kind: 'series', name: 'Film one', year: 2024, posterPath: '/one.png', watchedAt: NOW - DAY },
    ]);
  });
});
