// The migration that removes the notes the vault import made, on real SQLite
// (in memory) with hand-written rows.

import sqlite3InitModule, { type Database } from '@sqlite.org/sqlite-wasm';
import { beforeAll, describe, expect, it } from 'vitest';
import { runMerge } from './merge';
import { DEVICE_ONLY_SETTINGS_SQL, HOUSEHOLD_MIGRATIONS, REBUILD_FILE_AT } from './schema';

type Sqlite3 = Awaited<ReturnType<typeof sqlite3InitModule>>;
let sqlite3: Sqlite3;
let counter = 0;

beforeAll(async () => {
  sqlite3 = await sqlite3InitModule();
});

/** The migrations under test: 7 removes the notes it can match to their import rows, 8 those it cannot. */
const REMOVE_VAULT_NOTES = 6;
const REMOVE_BY_TIME = 7;

/** A phone with the first `count` migrations applied. */
function phoneAt(count: number): Database {
  const db = new sqlite3.oo1.DB(`/notes-${++counter}.db`, 'c');
  db.exec('PRAGMA foreign_keys = ON');
  HOUSEHOLD_MIGRATIONS.slice(0, count).forEach((sql, index) => {
    db.exec(sql);
    db.exec(`PRAGMA user_version = ${index + 1}`);
  });
  return db;
}

/** A phone as it was before migration 7: the first six applied. */
const phoneBefore = () => phoneAt(REMOVE_VAULT_NOTES);

const migrate = (db: Database) => db.exec(HOUSEHOLD_MIGRATIONS[REMOVE_VAULT_NOTES]);
const migrateByTime = (db: Database) => db.exec(HOUSEHOLD_MIGRATIONS[REMOVE_BY_TIME]);
/** What the app does with an older backup before it uses it: every migration the file has not had yet, in order. */
const bringUpToDate = (db: Database, applied: number) => HOUSEHOLD_MIGRATIONS.slice(applied).forEach((sql) => db.exec(sql));
const all = (db: Database, sql: string) => db.exec({ sql, rowMode: 'object', returnValue: 'resultRows' }) as Record<string, unknown>[];
const one = (db: Database, sql: string) => db.selectValue(sql);
const noteIds = (db: Database) => all(db, 'SELECT id FROM title_note ORDER BY id').map((row) => row.id);

const T0 = 1_700_000_000_000;
const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;

/** A library row as the importer staged it before: the vault's note fields inside its data. */
function importRow(db: Database, id: number, titleId: string, at: number, fields: { notes: string; what_works: string; what_doesnt: string }) {
  const data = JSON.stringify({ title: `Sample ${titleId}`, year: 2001, rating: 8, ...fields });
  db.exec(`INSERT INTO import_row (id, batch, row_type, source_ref, data, state, title_id, updated_at)
           VALUES (${id}, 'b1', 'library', 'ref-${id}', ${quote(data)}, 'imported', '${titleId}', ${at})`);
}

const note = (db: Database, id: string, titleId: string, author: string, text: string, at: number) =>
  db.exec(`INSERT INTO title_note (id, title_id, author, text, updated_at) VALUES ('${id}', '${titleId}', '${author}', ${quote(text)}, ${at})`);

/** A household as the importer left it, plus notes typed in the app. */
function household(): Database {
  const db = phoneBefore();
  for (const id of ['t1', 't2', 't3', 't4', 't5']) {
    db.exec(`INSERT INTO title (id, kind, name, year, tmdb_id, source, created_at, updated_at)
             VALUES ('${id}', 'movie', 'Sample ${id}', 2001, NULL, 'vault', ${T0}, ${T0})`);
  }
  importRow(db, 1, 't1', T0 + 1, { notes: 'Loved the pacing.', what_works: 'The score', what_doesnt: '' });
  importRow(db, 2, 't2', T0 + 2, { notes: '  Rewatch soon. ', what_works: '', what_doesnt: 'Too long' });
  importRow(db, 3, 't3', T0 + 3, { notes: 'Season 1: 8', what_works: '', what_doesnt: '' });
  importRow(db, 4, 't4', T0 + 4, { notes: 'Only in the text', what_works: '', what_doesnt: '' });
  // A staged row that is not a library row, and one whose data cannot be read: both left as they are.
  db.exec(`INSERT INTO import_row (id, batch, row_type, source_ref, data, state, title_id, updated_at)
           VALUES (5, 'b1', 'candidate', 'ref-5', '{"title":"Wanted","notes":"kept"}', 'imported', NULL, ${T0}),
                  (6, 'b1', 'library', 'ref-6', 'not json', 'review', NULL, ${T0})`);

  // Imported: the same time as the import row, or the same text.
  note(db, 'n1', 't1', 'US', 'Loved the pacing.\n\nWhat works: The score', T0 + 1);
  note(db, 'n2', 't2', 'US', "Rewatch soon.\n\nWhat doesn't: Too long", T0 + 2);
  note(db, 'n4', 't4', 'US', 'Only in the text', T0 + 400);
  // Imported, then edited in the app: the household's own words by now.
  note(db, 'n3', 't3', 'US', 'Season 1: 8, and I changed my mind about it', T0 + 5_000);
  // Typed in the app: one by a person, one by both, one on a title the import never touched.
  note(db, 'n5', 't1', 'A', 'My own note about the ending', T0 + 1_000);
  note(db, 'n6', 't1', 'US', 'Typed together: a good one for a rainy night', T0 + 2_000);
  note(db, 'n7', 't5', 'US', 'Typed on a title that was never imported', T0 + 3_000);

  db.exec(`INSERT INTO import_check (batch, source_ref, title, issue, detail, updated_at) VALUES
    ('b1', 'ref-3', 'Sample t3', 'per-season scores in the notes', 'S1 8 | S2 7', ${T0}),
    ('b1', 'ref-1', 'Sample t1', 'mentions a rewatch', 'set the rewatch flag by hand if it applies', ${T0})`);
  return db;
}

describe('removing the notes the vault import made', () => {
  it('removes notes that match their import row by time or by text, and keeps every other note', () => {
    const db = household();
    migrate(db);
    expect(noteIds(db)).toEqual(['n3', 'n5', 'n6', 'n7']);
    expect(one(db, "SELECT text FROM title_note WHERE id = 'n3'")).toBe('Season 1: 8, and I changed my mind about it');
  });

  it('blanks the vault note text kept with the import, and nothing else in it', () => {
    const db = household();
    migrate(db);
    for (const id of [1, 2, 3, 4]) {
      const row = all(db, `SELECT json_extract(data, '$.notes') AS notes, json_extract(data, '$.what_works') AS works,
                                  json_extract(data, '$.what_doesnt') AS doesnt, json_extract(data, '$.title') AS title,
                                  json_extract(data, '$.rating') AS rating FROM import_row WHERE id = ${id}`)[0];
      expect([row.notes, row.works, row.doesnt]).toEqual(['', '', '']);
      expect([row.title, row.rating]).toEqual([`Sample t${id}`, 8]);
    }
    expect(one(db, 'SELECT data FROM import_row WHERE id = 5')).toBe('{"title":"Wanted","notes":"kept"}');
    expect(one(db, 'SELECT data FROM import_row WHERE id = 6')).toBe('not json');
  });

  it('blanks the season-score lines of the review list, and leaves the other checks', () => {
    const db = household();
    migrate(db);
    expect(one(db, "SELECT detail FROM import_check WHERE issue = 'per-season scores in the notes'")).toBe('');
    expect(one(db, "SELECT detail FROM import_check WHERE issue = 'mentions a rewatch'")).toBe('set the rewatch flag by hand if it applies');
  });

  it('keeps the number removed on this device, and is safe to run again', () => {
    const db = household();
    migrate(db);
    expect(one(db, "SELECT value FROM settings WHERE key = 'vault_notes_removed'")).toBe('3');
    migrate(db); // nothing left to remove: the number stays
    expect(one(db, "SELECT value FROM settings WHERE key = 'vault_notes_removed'")).toBe('3');
    expect(noteIds(db)).toEqual(['n3', 'n5', 'n6', 'n7']);
  });

  it('cleans an older file on its own data, so combining it cannot bring the notes back', () => {
    // An older file still holding the imported notes, brought up to date the way the app does before it uses it.
    const old = household();
    bringUpToDate(old, REMOVE_VAULT_NOTES);
    const file = old.filename;
    old.close();
    // A phone that was cleaned already combines it: only the notes typed in the app arrive.
    const mine = new sqlite3.oo1.DB(`/notes-${++counter}.db`, 'c');
    HOUSEHOLD_MIGRATIONS.forEach((sql) => mine.exec(sql));
    mine.exec(`ATTACH DATABASE '${file}' AS other`);
    const summary = runMerge(mine, true);
    expect(summary.notes).toBe(4);
    expect(noteIds(mine)).toEqual(['n3', 'n5', 'n6', 'n7']);
    expect(one(mine, "SELECT COUNT(*) FROM title_note WHERE text LIKE '%pacing%' OR text LIKE '%Too long%' OR text LIKE '%Only in the text%'")).toBe(0);
  });

  it('leaves none of the removed text in the database file once the file is rebuilt', () => {
    const db = household();
    // Text that was only ever in an imported note, or in a copy of one kept with the import.
    const gone = ['Loved the pacing', 'Rewatch soon', 'Only in the text', 'The score', 'Too long', 'S1 8 | S2 7'];
    const inFile = (text: string) => Buffer.from(sqlite3.capi.sqlite3_js_db_export(db.pointer as never)).includes(text);
    expect(gone.filter(inFile)).toEqual(gone); // before: all of it is in the file
    migrate(db);
    // Deleting is not enough: SQLite leaves deleted text in the file's unused space, so the
    // worker rebuilds the file (REBUILD_FILE_AT) as it brings a file up to this migration.
    db.exec('VACUUM main');
    expect(gone.filter(inFile)).toEqual([]); // after: none of it is, in use or not
    expect(inFile('My own note about the ending')).toBe(true); // the household's own notes are untouched
  });

  it('is rebuilt when the file passes the last migration that removes notes, and only then', () => {
    expect(REBUILD_FILE_AT).toBe(REMOVE_BY_TIME + 1);
    expect(HOUSEHOLD_MIGRATIONS.length).toBeGreaterThanOrEqual(REBUILD_FILE_AT);
    expect(HOUSEHOLD_MIGRATIONS[REMOVE_VAULT_NOTES]).toContain('DELETE FROM title_note');
    expect(HOUSEHOLD_MIGRATIONS[REMOVE_BY_TIME]).toContain('DELETE FROM title_note');
  });

  it('keeps the number out of backups, like the keys', () => {
    const db = household();
    migrate(db);
    expect(one(db, `SELECT COUNT(*) FROM settings WHERE key = 'vault_notes_removed' AND (${DEVICE_ONLY_SETTINGS_SQL})`)).toBe(1);
  });

  it('does nothing, and says nothing, where the import never made a note', () => {
    const db = phoneBefore();
    db.exec(`INSERT INTO title (id, kind, name, year, tmdb_id, source, created_at, updated_at) VALUES ('t1', 'movie', 'Sample', 2001, NULL, 'manual', ${T0}, ${T0})`);
    note(db, 'n1', 't1', 'US', 'Typed together', T0);
    migrate(db);
    expect(noteIds(db)).toEqual(['n1']);
    expect(one(db, "SELECT COUNT(*) FROM settings WHERE key = 'vault_notes_removed'")).toBe(0);
  });

  it('is the last step of a fresh database too', () => {
    const db = new sqlite3.oo1.DB(`/notes-${++counter}.db`, 'c');
    HOUSEHOLD_MIGRATIONS.forEach((sql) => db.exec(sql));
    expect(noteIds(db)).toEqual([]);
  });
});

// ---------------------------------------------------------------- migration 8

/** The time the importer stamped on everything it wrote for a title in one step. */
const AT = (n: number) => T0 + n * 1_000;

const title = (db: Database, id: string, source: string, createdAt: number) =>
  db.exec(`INSERT INTO title (id, kind, name, year, tmdb_id, source, created_at, updated_at)
           VALUES ('${id}', 'movie', 'Sample ${id}', 2001, NULL, '${source}', ${createdAt}, ${createdAt})`);
const viewing = (db: Database, id: string, titleId: string, source: string, at: number) =>
  db.exec(`INSERT INTO watch_event (id, title_id, participants, watched_on, completion, is_rewatch, source, created_at)
           VALUES ('${id}', '${titleId}', 3, NULL, 1, 0, '${source}', ${at})`);
const rated = (db: Database, titleId: string, source: string, at: number) =>
  db.exec(`INSERT INTO rating (rater, title_id, score, rated_at, source) VALUES ('US', '${titleId}', 8, ${at}, '${source}')`);

/**
 * A phone whose vault import was finished, as the real ones were: Finish import
 * deleted the import rows, so only the times are left to go by.
 */
function finishedImport(version = 7): Database {
  const db = phoneAt(version);
  // 1. Made by the import (title, viewing and note all stamped AT(1)).
  title(db, 't1', 'vault', AT(1)); viewing(db, 'w1', 't1', 'vault', AT(1)); note(db, 'n1', 't1', 'US', 'Loved the pacing.\n\nWhat works: The score', AT(1));
  // 2. A title the household had already added; the import stamped its viewing and note AT(2).
  title(db, 't2', 'search', AT(0)); viewing(db, 'w2', 't2', 'vault', AT(2)); note(db, 'n2', 't2', 'US', 'Only in the text', AT(2));
  // 3. The household removed the imported viewing, but the title is still the import's.
  title(db, 't3', 'vault', AT(3)); note(db, 'n3', 't3', 'US', 'Season 2: 6.5', AT(3));
  // 4. The viewing is gone and the title was theirs; the vault's rating remains.
  title(db, 't4', 'search', AT(0)); rated(db, 't4', 'vault', AT(4)); note(db, 'n4', 't4', 'US', 'Too long', AT(4));
  // Kept: typed in the app on an imported title, by both of you and by one of you.
  note(db, 'n5', 't1', 'US', 'Typed together, a good one for a rainy night', AT(10));
  note(db, 'n6', 't1', 'A', 'My own note about the ending', AT(11));
  // Kept: an imported note saved again since, so its time is its own.
  title(db, 't7', 'vault', AT(7)); viewing(db, 'w7', 't7', 'vault', AT(7)); note(db, 'n7', 't7', 'US', 'Saw it on a plane, then again at home.', AT(70));
  // Kept: the same time as another title's imported viewing, but on a title of its own.
  title(db, 't8', 'search', AT(0)); note(db, 'n8', 't8', 'US', 'Typed on a title with no import', AT(1));
  // Kept: by one of you, even at the import's time.
  note(db, 'n9', 't2', 'B', 'Typed by one of us', AT(2));
  // Kept: a viewing the household logged, not the import's, at the same time.
  title(db, 't10', 'search', AT(0)); viewing(db, 'w10', 't10', 'manual', AT(10)); note(db, 'n10', 't10', 'US', 'Typed while logging a viewing', AT(10));
  // The import rows are gone.
  db.exec("DELETE FROM import_row WHERE state IN ('imported', 'skipped')");
  return db;
}

describe('removing the imported notes that migration 7 could not recognise', () => {
  it('finds them by their time once Finish import has deleted the import rows', () => {
    const db = finishedImport(6);
    migrate(db); // migration 7 first, as on a phone that has not updated yet: it finds nothing to go by
    expect(noteIds(db)).toEqual(['n1', 'n10', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8', 'n9']);
    migrateByTime(db);
    expect(noteIds(db)).toEqual(['n10', 'n5', 'n6', 'n7', 'n8', 'n9']);
  });

  it('does the same on a phone already at migration 7, which removed nothing', () => {
    const db = finishedImport(7);
    expect(one(db, "SELECT COUNT(*) FROM settings WHERE key = 'vault_notes_removed'")).toBe(0);
    migrateByTime(db);
    expect(noteIds(db)).toEqual(['n10', 'n5', 'n6', 'n7', 'n8', 'n9']);
    expect(one(db, "SELECT value FROM settings WHERE key = 'vault_notes_removed'")).toBe('4');
  });

  it('adds to the number migration 7 kept, and says nothing where there is nothing to remove', () => {
    const db = finishedImport(7);
    db.exec("INSERT INTO settings (key, value) VALUES ('vault_notes_removed', '3')");
    migrateByTime(db);
    expect(one(db, "SELECT value FROM settings WHERE key = 'vault_notes_removed'")).toBe('7');
    migrateByTime(db); // nothing left to match: the number stays
    expect(one(db, "SELECT value FROM settings WHERE key = 'vault_notes_removed'")).toBe('7');
    const plain = phoneAt(7);
    title(plain, 't1', 'search', AT(0)); note(plain, 'n1', 't1', 'US', 'Typed together', AT(1));
    migrateByTime(plain);
    expect(noteIds(plain)).toEqual(['n1']);
    expect(one(plain, "SELECT COUNT(*) FROM settings WHERE key = 'vault_notes_removed'")).toBe(0);
  });

  it('leaves none of the removed text in the file once it is rebuilt', () => {
    const db = finishedImport(6);
    const gone = ['Loved the pacing', 'The score', 'Only in the text', 'Season 2: 6.5', 'Too long'];
    const inFile = (text: string) => Buffer.from(sqlite3.capi.sqlite3_js_db_export(db.pointer as never)).includes(text);
    expect(gone.filter(inFile)).toEqual(gone);
    migrate(db);
    migrateByTime(db);
    db.exec('VACUUM main'); // the worker does this as it brings a file up to migration 8
    expect(gone.filter(inFile)).toEqual([]);
    expect(inFile('My own note about the ending')).toBe(true);
  });

  it('cleans a backup made after migration 7 too, so combining it cannot bring the notes back', () => {
    const old = finishedImport(7); // a phone that updated to migration 7 and kept making backups
    bringUpToDate(old, REMOVE_BY_TIME); // brought up to date the way the app does before it uses the file
    const file = old.filename;
    old.close();
    const mine = phoneAt(HOUSEHOLD_MIGRATIONS.length);
    mine.exec(`ATTACH DATABASE '${file}' AS other`);
    runMerge(mine, true);
    expect(noteIds(mine)).toEqual(['n10', 'n5', 'n6', 'n7', 'n8', 'n9']);
  });
});
