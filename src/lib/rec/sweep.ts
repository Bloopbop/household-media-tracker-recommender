// The sweep of unlogged history (trigger 11, spec section 4): when over 20% of
// the picks shown in a month were ones someone had already seen, the check-in
// offers a list of well-known titles from the household's top genres to mark
// as seen and rate. At most one sweep a month: the month's review offers it,
// and marking it done on this phone takes the offer away until a later review
// offers another.
//
// The list is chosen here, pure, from the stored TMDB records; loading and
// saving are below it.

import type { Query } from '../continue';
import { batch, exec, type Statement } from '../db';
import { formatRating, participantsFor } from '../ratings';
import { newTitleStatement, ratingStatement, stateStatement } from '../repo';
import { changed } from '../state.svelte';
import type { Kind, ProfileId, Profiles, Rater } from '../types';
import { loadReviews } from './review';
import { offersSweep } from './checkin';

/** How many titles a sweep lists. */
export const SWEEP_SIZE = 20;
/** How many of the household's genres the sweep draws from. */
export const SWEEP_GENRES = 3;

/** A stored TMDB record, as the sweep reads it. */
export interface SweepRecord {
  key: string;
  name: string;
  year: number | null;
  genres: string[];
  voteCount: number;
  posterPath: string | null;
}

export interface SweepItem extends SweepRecord {
  /** The household's genre it was chosen for. */
  genre: string;
}

/** The household's most-rated genres, the most first; ties go by name. */
export function topGenres(rated: readonly string[][], count = SWEEP_GENRES): string[] {
  const counts = new Map<string, number>();
  for (const genres of rated) for (const genre of new Set(genres)) counts.set(genre, (counts.get(genre) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, count)
    .map(([genre]) => genre);
}

/**
 * The titles a sweep offers: the most-voted on TMDB (the well-known ones) in the
 * household's top genres, that are not in the library already.
 */
export function sweepItems(records: readonly SweepRecord[], genres: readonly string[], inLibrary: ReadonlySet<string>, size = SWEEP_SIZE): SweepItem[] {
  const wanted = new Set(genres);
  return records
    .filter((record) => !inLibrary.has(record.key) && record.genres.some((genre) => wanted.has(genre)))
    .sort((a, b) => b.voteCount - a.voteCount || a.name.localeCompare(b.name))
    .slice(0, size)
    .map((record) => ({ ...record, genre: record.genres.find((genre) => wanted.has(genre)) as string }));
}

// ------------------------------------------------------------------ loading

/** The sweep's list, from what is stored on this phone. */
export async function loadSweep(query: Query = exec): Promise<{ genres: string[]; items: SweepItem[] }> {
  const [rated, records, library] = await Promise.all([
    query<{ genres: string | null }>(
      `SELECT json_extract(c.data, '$.genres') AS genres FROM title t
         JOIN cache.tmdb_title c ON c.key = t.kind || ':' || t.tmdb_id
        WHERE EXISTS (SELECT 1 FROM rating r WHERE r.title_id = t.id)`,
    ),
    query<{ key: string; name: string; year: number | null; genres: string | null; votes: number | null; poster: string | null }>(
      `SELECT key, json_extract(data, '$.name') AS name, json_extract(data, '$.year') AS year, json_extract(data, '$.genres') AS genres,
              json_extract(data, '$.voteCount') AS votes, json_extract(data, '$.posterPath') AS poster
         FROM cache.tmdb_title`,
    ),
    query<{ key: string }>(`SELECT kind || ':' || tmdb_id AS key FROM title WHERE tmdb_id IS NOT NULL`),
  ]);
  const list = (text: string | null): string[] => {
    try {
      const value = text ? (JSON.parse(text) as unknown) : [];
      return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
    } catch {
      return [];
    }
  };
  const genres = topGenres(rated.map((row) => list(row.genres)));
  const items = sweepItems(
    records.map((row) => ({ key: row.key, name: row.name, year: row.year, genres: list(row.genres), voteCount: row.votes ?? 0, posterPath: row.poster })),
    genres,
    new Set(library.map((row) => row.key)),
  );
  return { genres, items };
}

// ------------------------------------------------------------------- saving

/** Who marks a title seen: one person, or both together (an agreed rating). */
export type SweepWho = ProfileId | 'both';

/**
 * The statements that record a sweep title as seen: in the library if new,
 * watched by whoever marked it, with its rating if one was given. Watches and
 * ratings from a sweep say so (source 'sweep'). No signal is logged: the
 * title was not a pick.
 */
export function seenStatements(item: Pick<SweepRecord, 'key' | 'name' | 'year'>, who: SweepWho, rating: number | null, titleId: string | null, at: number): { id: string; statements: Statement[] } {
  const [kind, tmdbId] = item.key.split(':');
  const id = titleId ?? crypto.randomUUID();
  const people: ProfileId[] = who === 'both' ? ['A', 'B'] : [who];
  const rater: Rater = who === 'both' ? 'US' : who;
  const statements: Statement[] = [];
  if (!titleId) statements.push(newTitleStatement(id, { kind: kind as Kind, name: item.name, year: item.year, tmdbId: Number(tmdbId), source: 'sweep' }));
  statements.push({
    sql: `INSERT INTO watch_event (id, title_id, participants, watched_on, completion, is_rewatch, source, created_at)
          VALUES (?, ?, ?, NULL, 1, 0, 'sweep', ?)`,
    bind: [crypto.randomUUID(), id, participantsFor(who), at],
  });
  for (const person of people) statements.push(stateStatement(person, id, 'watched'));
  if (rating != null) statements.push(ratingStatement(rater, id, rating, 'sweep'));
  return { id, statements };
}

/** What the sweep says once a title is marked seen: by whom, and with what rating. */
export function seenText(who: SweepWho, rating: number | null, profiles: Profiles): string {
  const by = who === 'both' ? 'both of you' : profiles[who];
  return `Seen by ${by}${rating == null ? '' : `, rated ${formatRating(rating)}`}.`;
}

/** Records a sweep title as seen. */
export async function markSeen(item: Pick<SweepRecord, 'key' | 'name' | 'year'>, who: SweepWho, rating: number | null): Promise<void> {
  const [kind, tmdbId] = item.key.split(':');
  const [row] = await exec<{ id: string }>('SELECT id FROM title WHERE kind = ? AND tmdb_id = ?', [kind, Number(tmdbId)]);
  await batch(seenStatements(item, who, rating, row?.id ?? null, Date.now()).statements);
  changed();
}

// ------------------------------------------------------------- the offer

const DONE_KEY = 'sweep_done_month';

/** The month whose review offers a sweep this phone has not done yet, or null. */
export async function sweepOffer(query: Query = exec): Promise<string | null> {
  const [latest] = await loadReviews(query);
  if (!latest || !offersSweep(latest)) return null;
  const done = await doneSweep(query);
  return done != null && done >= latest.month ? null : latest.month;
}

async function doneSweep(query: Query): Promise<string | undefined> {
  const [row] = await query<{ value: string }>('SELECT value FROM settings WHERE key = ?', [DONE_KEY]);
  return row?.value;
}

/** Marks a month's sweep done on this phone: the offer goes until a later review makes another. It never moves back. */
export async function markSweepDone(month: string, query: Query = exec): Promise<void> {
  const done = await doneSweep(query);
  if (done != null && done >= month) return;
  await query('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [DONE_KEY, month]);
  changed();
}
