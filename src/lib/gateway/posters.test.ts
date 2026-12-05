// The poster cache's name, and removing the cache under its old name once,
// with Cache Storage and the settings table stood in for by hand.

import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEVICE_ONLY_SETTINGS_SQL } from '../schema';
import { OLD_POSTER_CACHE, POSTER_CACHE } from './posterCache';
import { OLD_POSTER_CACHE_REMOVED, removeOldPosterCache } from './posters';

const settings = new Map<string, string>();
vi.mock('../db', () => ({
  getSetting: async (key: string) => settings.get(key),
  setSetting: async (key: string, value: string) => void settings.set(key, value),
}));

/** The site's Cache Storage: the cache names in it. */
let names: Set<string>;

beforeEach(() => {
  settings.clear();
  names = new Set();
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('caches', {
    delete: async (name: string) => names.delete(name),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the poster cache', () => {
  it("is named for this app, not like another app's", () => {
    expect(POSTER_CACHE.startsWith('hmtr-')).toBe(true);
    expect(POSTER_CACHE).not.toBe(OLD_POSTER_CACHE);
  });

  it('deletes the cache under the old name on the first launch, and leaves the new one', async () => {
    names.add(OLD_POSTER_CACHE).add(POSTER_CACHE);
    expect(await removeOldPosterCache()).toBe(true);
    expect([...names]).toEqual([POSTER_CACHE]);
    expect(settings.has(OLD_POSTER_CACHE_REMOVED)).toBe(true);
  });

  it('never touches the old name again: another app on the site may use it later', async () => {
    names.add(OLD_POSTER_CACHE);
    await removeOldPosterCache();
    names.add(OLD_POSTER_CACHE);
    expect(await removeOldPosterCache()).toBe(false);
    expect(names.has(OLD_POSTER_CACHE)).toBe(true);
  });

  it('records it on a phone that never had the old cache', async () => {
    expect(await removeOldPosterCache()).toBe(false);
    expect(settings.has(OLD_POSTER_CACHE_REMOVED)).toBe(true);
  });

  it('tries again next launch if the deletion fails', async () => {
    vi.stubGlobal('caches', { delete: async () => Promise.reject(new Error('Storage is busy')) });
    await expect(removeOldPosterCache()).rejects.toThrow('Storage is busy');
    expect(settings.has(OLD_POSTER_CACHE_REMOVED)).toBe(false);
  });

  it('keeps the marker on this phone: a backup leaves it out', async () => {
    const sqlite3 = await sqlite3InitModule();
    const db = new sqlite3.oo1.DB(':memory:', 'c');
    db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    db.exec({ sql: 'INSERT INTO settings (key, value) VALUES (?, ?)', bind: [OLD_POSTER_CACHE_REMOVED, 'x'] });
    expect(db.selectValue(`SELECT COUNT(*) FROM settings WHERE ${DEVICE_ONLY_SETTINGS_SQL}`)).toBe(1);
    db.close();
  });
});
