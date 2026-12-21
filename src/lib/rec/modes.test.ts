// Which picks For you shows on a phone: its person's and Together, or all three
// on a phone both use. The setting is the phone's own, on real SQLite in memory.

import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { describe, expect, it } from 'vitest';
import { DEVICE_ONLY_SETTINGS_SQL, HOUSEHOLD_MIGRATIONS } from '../schema';
import { lastMode, MODES, modesFor } from './types';

describe('the picks For you shows on a phone', () => {
  it("shows the phone's person and Together, the person first", () => {
    expect(modesFor('A')).toEqual(['A', 'US']);
    expect(modesFor('B')).toEqual(['B', 'US']);
  });

  it('shows both people and Together on a phone both use', () => {
    expect(modesFor(null)).toEqual(['A', 'B', 'US']);
    expect(modesFor(null)).toBe(MODES);
  });

  it('opens on the picks last shown, unless the phone no longer shows them', () => {
    expect(lastMode('A', modesFor('A'))).toBe('A');
    expect(lastMode('B', modesFor(null))).toBe('B');
    // Alex's picks were last shown before the phone became Sam's: it opens on Sam's.
    expect(lastMode('A', modesFor('B'))).toBe('B');
  });

  it('opens on Together when nothing, or something unknown, was saved', () => {
    expect(lastMode(undefined, modesFor('A'))).toBe('US');
    expect(lastMode('both', modesFor(null))).toBe('US');
    expect(lastMode('US')).toBe('US');
  });

  it('keeps whose phone it is on the phone: a backup leaves it out', async () => {
    const sqlite3 = await sqlite3InitModule();
    const db = new sqlite3.oo1.DB('/modes.db', 'c');
    HOUSEHOLD_MIGRATIONS.forEach((sql) => db.exec(sql));
    db.exec("INSERT INTO settings (key, value) VALUES ('phone_person', 'A'), ('region', 'CA')");
    expect(db.selectValues(`SELECT key FROM settings WHERE ${DEVICE_ONLY_SETTINGS_SQL} ORDER BY key`)).toEqual(['phone_person']);
    db.close();
  });
});
