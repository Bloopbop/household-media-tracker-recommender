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

/** The migration under test: the one that removes the notes. */
const REMOVE_VAULT_NOTES = 6;

/** A phone as it was before the migration: the first six applied. */
function phoneBefore(): Database {
  const db = new sqlite3.oo1.DB(`/notes-${++counter}.db`, 'c');
  db.exec('PRAGMA foreign_keys = ON');
  HOUSEHOLD_MIGRATIONS.slice(0, REMOVE_VAULT_NOTES).forEach((sql, index) => {
    db.exec(sql);
    db.exec(`PRAGMA user_version = ${index + 1}`);
  });
  return db;
}

const migrate = (db: Database) => db.exec(HOUSEHOLD_MIGRATIONS[REMOVE_VAULT_NOTES]);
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
    migrate(old);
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

  it('is rebuilt when the file passes the migration that removes the notes, and only then', () => {
    expect(REBUILD_FILE_AT).toBe(REMOVE_VAULT_NOTES + 1);
    expect(HOUSEHOLD_MIGRATIONS[REBUILD_FILE_AT - 1]).toContain('DELETE FROM title_note');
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
