// Episode rules, on hand-written episodes and on real SQLite in memory.

import sqlite3InitModule, { type Database } from '@sqlite.org/sqlite-wasm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Statement } from './db';
import {
  checkStatements,
  episodeCode,
  episodeLabel,
  groupBySeason,
  hasAired,
  nextUnwatched,
  progress,
  showStatements,
  uncheckStatements,
  watchedBy,
  watchedLabel,
} from './episodes';
import { CACHE_MIGRATIONS, HOUSEHOLD_MIGRATIONS } from './schema';
import type { EpisodeItem, TvmazeShow } from './types';

const names = { A: 'Alex', B: 'Sam' };
const TODAY = '2026-11-28';

function episode(season: number, number: number, airdate: string | null, checks: number[] = []): EpisodeItem {
  return { id: episodeCode(season, number), season, number, name: `Episode ${number}`, airdate, checks };
}

describe('episode codes and dates', () => {
  it('names an episode by its place in the series', () => {
    expect(episodeCode(2, 10)).toBe('s2e10');
    expect(episodeLabel(2, 10)).toBe('S2 E10');
  });

  it('counts an episode as aired from its air date, and not before or without one', () => {
    expect(hasAired('2026-11-28', TODAY)).toBe(true);
    expect(hasAired('2026-11-27', TODAY)).toBe(true);
    expect(hasAired('2026-11-29', TODAY)).toBe(false);
    expect(hasAired(null, TODAY)).toBe(false);
  });
});

describe('who watched an episode', () => {
  it('counts a person for any check-off they were in, and the two only for a check-off together', () => {
    expect(watchedBy([3], 'both')).toBe(true);
    expect(watchedBy([3], 'A')).toBe(true);
    expect(watchedBy([3], 'B')).toBe(true);
    expect(watchedBy([1], 'A')).toBe(true);
    expect(watchedBy([1], 'B')).toBe(false);
    expect(watchedBy([1, 2], 'both')).toBe(false);
    expect(watchedBy([], 'A')).toBe(false);
  });

  it('says who watched in words', () => {
    expect(watchedLabel([], names)).toBe('');
    expect(watchedLabel([3], names)).toBe('Together');
    expect(watchedLabel([1], names)).toBe('Alex');
    expect(watchedLabel([2], names)).toBe('Sam');
    expect(watchedLabel([1, 2], names)).toBe('Alex and Sam, separately');
    expect(watchedLabel([1, 3], names)).toBe('Together');
  });
});

describe('what to watch next', () => {
  const season = (checked: number[], airdates: (string | null)[]) =>
    airdates.map((airdate, index) => episode(1, index + 1, airdate, checked.includes(index + 1) ? [3] : []));

  it('starts at the first aired episode when nothing is checked off', () => {
    const episodes = season([], ['2026-01-01', '2026-01-08', '2026-01-15']);
    expect(nextUnwatched(episodes, 'both', TODAY)?.id).toBe('s1e1');
  });

  it('carries on after the latest episode checked off, so a series can be picked up midway', () => {
    const episodes = season([3], ['2026-01-01', '2026-01-08', '2026-01-15', '2026-01-22']);
    expect(nextUnwatched(episodes, 'both', TODAY)?.id).toBe('s1e4');
  });

  it('does not offer an episode that has not aired, and is undefined once caught up', () => {
    const episodes = season([1, 2], ['2026-01-01', '2026-01-08', '2026-12-25', null]);
    expect(nextUnwatched(episodes, 'both', TODAY)).toBeUndefined();
  });

  it('is judged separately for each person and for the two together', () => {
    const episodes = [episode(1, 1, '2026-01-01', [3]), episode(1, 2, '2026-01-08', [1]), episode(1, 3, '2026-01-15')];
    expect(nextUnwatched(episodes, 'both', TODAY)?.id).toBe('s1e2');
    expect(nextUnwatched(episodes, 'A', TODAY)?.id).toBe('s1e3');
    expect(nextUnwatched(episodes, 'B', TODAY)?.id).toBe('s1e2');
  });

  it('crosses into the next season', () => {
    const episodes = [episode(1, 1, '2026-01-01', [3]), episode(1, 2, '2026-01-08', [3]), episode(2, 1, '2026-03-01')];
    expect(nextUnwatched(episodes, 'both', TODAY)?.id).toBe('s2e1');
  });
});

describe('progress and seasons', () => {
  const episodes = [
    episode(1, 1, '2026-01-01', [3]),
    episode(1, 2, '2026-01-08', [1]),
    episode(2, 1, '2026-03-01'),
    episode(2, 2, '2027-03-08'),
    episode(2, 3, null),
  ];

  it('counts aired episodes checked off, out of the aired ones', () => {
    expect(progress(episodes, 'both', TODAY)).toEqual({ watched: 1, aired: 3, total: 5 });
    expect(progress(episodes, 'A', TODAY)).toEqual({ watched: 2, aired: 3, total: 5 });
    expect(progress(episodes, 'B', TODAY)).toEqual({ watched: 1, aired: 3, total: 5 });
  });

  it('groups episodes by season in order', () => {
    expect(groupBySeason(episodes).map((group) => [group.season, group.episodes.length])).toEqual([
      [1, 2],
      [2, 3],
    ]);
    expect(groupBySeason([])).toEqual([]);
  });
});

// ------------------------------------------------------------ the statements

type Sqlite3 = Awaited<ReturnType<typeof sqlite3InitModule>>;
let sqlite3: Sqlite3;
let db: Database;
let counter = 0;
let ids = 0;

const newId = () => `id-${++ids}`;
const run = (statements: Statement[]) => {
  for (const statement of statements) db.exec({ sql: statement.sql, bind: statement.bind as never });
};
const rows = (sql: string) => db.exec({ sql, rowMode: 'object', returnValue: 'resultRows' }) as Record<string, unknown>[];
const events = (episodeId: string) =>
  rows(`SELECT participants, watched_on, source FROM watch_event WHERE episode_id = '${episodeId}' ORDER BY participants`);
const status = (person: string) =>
  db.selectValue('SELECT status FROM title_state WHERE profile_id = ? AND title_id = ?', [person, 't1']) as string | undefined;

beforeAll(async () => {
  sqlite3 = await sqlite3InitModule();
});

beforeEach(() => {
  ids = 0;
  db = new sqlite3.oo1.DB(`/episodes-${++counter}.db`, 'c');
  db.exec('PRAGMA foreign_keys = ON');
  HOUSEHOLD_MIGRATIONS.forEach((sql, index) => {
    db.exec(sql);
    db.exec(`PRAGMA user_version = ${index + 1}`);
  });
  db.exec(`
    INSERT INTO title (id, kind, name, year, tmdb_id, source, created_at, updated_at)
      VALUES ('t1', 'series', 'Sample Show', 2020, 202, 'search', 1, 1);
    INSERT INTO episode (title_id, id, season, number, airdate) VALUES
      ('t1', 's1e1', 1, 1, '2026-01-01'), ('t1', 's1e2', 1, 2, '2026-01-08');
  `);
});

describe('checking episodes off', () => {
  it('records a check-off for both, and makes both people Watching', () => {
    run(checkStatements({ titleId: 't1', episodeIds: ['s1e1', 's1e2'], who: 'both', watchedOn: TODAY }, 100, newId));
    expect(events('s1e1')).toEqual([{ participants: 3, watched_on: TODAY, source: 'episode' }]);
    expect(events('s1e2')).toHaveLength(1);
    expect(status('A')).toBe('watching');
    expect(status('B')).toBe('watching');
  });

  it('does nothing twice', () => {
    const input = { titleId: 't1', episodeIds: ['s1e1'], who: 'both' as const, watchedOn: TODAY };
    run(checkStatements(input, 100, newId));
    run(checkStatements(input, 200, newId));
    expect(events('s1e1')).toHaveLength(1);
  });

  it('records a check-off for one person only, leaving the other with no status', () => {
    run(checkStatements({ titleId: 't1', episodeIds: ['s1e1'], who: 'A', watchedOn: null }, 100, newId));
    expect(events('s1e1')).toEqual([{ participants: 1, watched_on: null, source: 'episode' }]);
    expect(status('A')).toBe('watching');
    expect(status('B')).toBeUndefined();
  });

  it('adds nothing for a person who already watched it together with the other', () => {
    run(checkStatements({ titleId: 't1', episodeIds: ['s1e1'], who: 'both', watchedOn: TODAY }, 100, newId));
    run(checkStatements({ titleId: 't1', episodeIds: ['s1e1'], who: 'A', watchedOn: TODAY }, 200, newId));
    expect(events('s1e1')).toHaveLength(1);
  });

  it('moves Want to watch, Dropped and Not interested to Watching, and leaves Watching and Watched alone', () => {
    const set = (person: string, value: string) =>
      db.exec({
        sql: `INSERT INTO title_state (profile_id, title_id, status, updated_at) VALUES (?, 't1', ?, 1)
              ON CONFLICT (profile_id, title_id) DO UPDATE SET status = excluded.status`,
        bind: [person, value],
      });
    set('A', 'watchlist');
    set('B', 'watched');
    run(checkStatements({ titleId: 't1', episodeIds: ['s1e1'], who: 'both', watchedOn: TODAY }, 100, newId));
    expect(status('A')).toBe('watching');
    expect(status('B')).toBe('watched');

    set('A', 'dropped');
    run(checkStatements({ titleId: 't1', episodeIds: ['s1e2'], who: 'A', watchedOn: TODAY }, 200, newId));
    expect(status('A')).toBe('watching');

    set('A', 'not_interested');
    run(checkStatements({ titleId: 't1', episodeIds: ['s1e2'], who: 'B', watchedOn: TODAY }, 300, newId));
    expect(status('A')).toBe('not_interested');
    run(checkStatements({ titleId: 't1', episodeIds: ['s1e1'], who: 'A', watchedOn: TODAY }, 400, newId));
    expect(status('A')).toBe('watching');
  });

  it('writes nothing for no episodes', () => {
    expect(checkStatements({ titleId: 't1', episodeIds: [], who: 'both', watchedOn: null }, 100, newId)).toEqual([]);
  });
});

describe('taking episodes off', () => {
  const together = () => run(checkStatements({ titleId: 't1', episodeIds: ['s1e1', 's1e2'], who: 'both', watchedOn: TODAY }, 100, newId));

  it('removes what the two watched together, and only that', () => {
    together();
    run(checkStatements({ titleId: 't1', episodeIds: ['s1e1'], who: 'A', watchedOn: null }, 150, newId));
    run(uncheckStatements({ titleId: 't1', episodeIds: ['s1e1'], who: 'both' }, 200, newId));
    expect(events('s1e1')).toEqual([]);
    expect(events('s1e2')).toHaveLength(1);
  });

  it('turns a check-off together into the other person’s alone when one person takes it off', () => {
    together();
    run(uncheckStatements({ titleId: 't1', episodeIds: ['s1e1'], who: 'A' }, 200, newId));
    expect(events('s1e1')).toEqual([{ participants: 2, watched_on: TODAY, source: 'episode' }]);
    expect(events('s1e2')).toEqual([{ participants: 3, watched_on: TODAY, source: 'episode' }]);
    run(uncheckStatements({ titleId: 't1', episodeIds: ['s1e2'], who: 'B' }, 300, newId));
    expect(events('s1e2')).toEqual([{ participants: 1, watched_on: TODAY, source: 'episode' }]);
  });

  it('removes a person’s own check-off and leaves the other person’s', () => {
    run(checkStatements({ titleId: 't1', episodeIds: ['s1e1'], who: 'A', watchedOn: null }, 100, newId));
    run(checkStatements({ titleId: 't1', episodeIds: ['s1e1'], who: 'B', watchedOn: null }, 150, newId));
    expect(events('s1e1').map((row) => row.participants)).toEqual([1, 2]);
    run(uncheckStatements({ titleId: 't1', episodeIds: ['s1e1'], who: 'A' }, 200, newId));
    expect(events('s1e1').map((row) => row.participants)).toEqual([2]);
    run(uncheckStatements({ titleId: 't1', episodeIds: ['s1e1'], who: 'B' }, 300, newId));
    expect(events('s1e1')).toEqual([]);
  });

  it('gives the other person one check-off even when two were made together', () => {
    together();
    db.exec(`INSERT INTO watch_event (id, title_id, episode_id, participants, watched_on, completion, is_rewatch, source, created_at)
             VALUES ('dup', 't1', 's1e1', 3, '${TODAY}', 1, 0, 'episode', 1)`);
    run(uncheckStatements({ titleId: 't1', episodeIds: ['s1e1'], who: 'A' }, 200, newId));
    expect(events('s1e1').map((row) => row.participants)).toEqual([2]);
  });

  it('leaves the title’s own watch history untouched', () => {
    db.exec(`INSERT INTO watch_event (id, title_id, participants, watched_on, completion, is_rewatch, source, created_at)
             VALUES ('w1', 't1', 3, '2026-02-02', 1, 0, 'manual', 1)`);
    together();
    run(uncheckStatements({ titleId: 't1', episodeIds: ['s1e1', 's1e2'], who: 'both' }, 200, newId));
    expect(db.selectValue("SELECT COUNT(*) FROM watch_event WHERE id = 'w1'")).toBe(1);
  });
});

describe('saving a show', () => {
  const show: TvmazeShow = {
    id: 9001,
    name: 'Sample Show',
    status: 'Running',
    premiered: '2026-01-01',
    updated: 1_700_000_000,
    url: 'https://www.tvmaze.com/shows/9001',
    episodes: [
      { season: 1, number: 1, name: 'Pilot', airdate: '2026-01-01', runtime: 60 },
      { season: 1, number: 2, name: 'Second', airdate: '2026-01-09', runtime: 60 },
      { season: 1, number: 3, name: 'Third', airdate: '2026-01-15', runtime: 60 },
      { season: 2, number: 1, name: 'Return', airdate: null, runtime: null },
    ],
  };
  const episodeRows = () => rows("SELECT id, season, number, airdate FROM episode WHERE title_id = 't1' ORDER BY season, number");

  beforeEach(() => {
    db.exec("ATTACH DATABASE ':memory:' AS cache");
    CACHE_MIGRATIONS.forEach((sql) => db.exec(sql));
  });

  it('keeps the record in the cache, the id on the title, and the episodes with their dates', () => {
    run(showStatements('t1', show, 500));
    const saved = rows('SELECT id, data, updated, fetched_at FROM cache.tvmaze_show');
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ id: 9001, updated: 1_700_000_000, fetched_at: 500 });
    expect(JSON.parse(saved[0].data as string)).toEqual(show);
    expect(db.selectValue("SELECT tvmaze_id FROM title WHERE id = 't1'")).toBe(9001);
    // Not a change a person made.
    expect(db.selectValue("SELECT updated_at FROM title WHERE id = 't1'")).toBe(1);
    expect(episodeRows()).toEqual([
      { id: 's1e1', season: 1, number: 1, airdate: '2026-01-01' },
      { id: 's1e2', season: 1, number: 2, airdate: '2026-01-09' },
      { id: 's1e3', season: 1, number: 3, airdate: '2026-01-15' },
      { id: 's2e1', season: 2, number: 1, airdate: null },
    ]);
  });

  it('changes nothing the second time, and replaces the record when the show changes', () => {
    run(showStatements('t1', show, 500));
    run(showStatements('t1', show, 600));
    expect(episodeRows()).toHaveLength(4);
    run(showStatements('t1', { ...show, status: 'Ended', updated: 1_700_000_900 }, 700));
    const [saved] = rows('SELECT data, updated, fetched_at FROM cache.tvmaze_show');
    expect(saved).toMatchObject({ updated: 1_700_000_900, fetched_at: 700 });
    expect(JSON.parse(saved.data as string).status).toBe('Ended');
  });

  it('drops an episode TVmaze no longer lists, unless one was checked off against it', () => {
    db.exec("INSERT INTO episode (title_id, id, season, number, airdate) VALUES ('t1', 's9e9', 9, 9, NULL)");
    run(checkStatements({ titleId: 't1', episodeIds: ['s1e2'], who: 'both', watchedOn: TODAY }, 100, newId));
    run(showStatements('t1', { ...show, episodes: [show.episodes[0]] }, 500));
    expect(episodeRows().map((row) => row.id)).toEqual(['s1e1', 's1e2']);
  });

  it('leaves another series alone', () => {
    db.exec(`INSERT INTO title (id, kind, name, year, tmdb_id, source, created_at, updated_at) VALUES ('t2', 'series', 'Other', 2021, 303, 'search', 1, 1);
             INSERT INTO episode (title_id, id, season, number, airdate) VALUES ('t2', 's1e1', 1, 1, '2025-05-05')`);
    run(showStatements('t1', show, 500));
    expect(rows("SELECT id, airdate FROM episode WHERE title_id = 't2'")).toEqual([{ id: 's1e1', airdate: '2025-05-05' }]);
    expect(db.selectValue("SELECT tvmaze_id FROM title WHERE id = 't2'")).toBeNull();
  });
});
