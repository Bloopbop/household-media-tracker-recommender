// The household database and its cache on real SQLite in memory, as the
// worker opens them, for the unit tests that run the app's own statements.
// Not used by the app.

import sqlite3InitModule, { type Database } from '@sqlite.org/sqlite-wasm';
import type { Query } from './continue';
import { CACHE_MIGRATIONS, HOUSEHOLD_MIGRATIONS } from './schema';

let loading: ReturnType<typeof sqlite3InitModule> | undefined;
let counter = 0;

/** A new database with every migration applied and the cache attached. */
export async function openTestDb(name: string): Promise<Database> {
  const sqlite3 = await (loading ??= sqlite3InitModule());
  const db = new sqlite3.oo1.DB(`/${name}-${++counter}.db`, 'c');
  db.exec('PRAGMA foreign_keys = ON');
  HOUSEHOLD_MIGRATIONS.forEach((sql) => db.exec(sql));
  db.exec("ATTACH DATABASE ':memory:' AS cache");
  CACHE_MIGRATIONS.forEach((sql) => db.exec(sql));
  return db;
}

/** The rows a statement returns, as objects, as the app's queries get them. */
export function rowsOf<T>(db: Database, sql: string, bind: readonly unknown[] = []): T[] {
  return db.exec({ sql, bind: bind.length ? (bind as never) : undefined, rowMode: 'object', returnValue: 'resultRows' }) as T[];
}

/** A Query on whichever database `current` gives: the one the running test opened. */
export const queryOn =
  (current: () => Database): Query =>
  <T>(sql: string, bind: unknown[] = []) =>
    Promise.resolve(rowsOf<T>(current(), sql, bind));
