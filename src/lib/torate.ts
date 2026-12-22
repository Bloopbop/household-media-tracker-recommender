// The To rate shelf on For you (ToRateShelf.svelte): titles watched lately
// that still have no rating that counts for the mode, so a Seen it saved
// without a rating, or a watch logged without one, can be rated where the
// picks are.
//
// The rating that counts is the recommender's (profile.ts): a person's own,
// or else the one the two agreed; for Together, the agreed one. Only whole
// titles count (a check-off is an episode, not the title), only finished
// watches, and only watches logged in the app, by hand or with Seen it: the
// sweep and the vault import record history, not something just watched.

import { exec } from './db';
import type { Query } from './continue';
import type { Mode } from './rec/types';
import type { Kind, Rater } from './types';

/** How long a watch stays on the shelf without a rating. */
export const TO_RATE_DAYS = 60;
/** At most this many, the most recently watched first. */
export const TO_RATE_LIMIT = 12;

export interface ToRateItem {
  id: string;
  kind: Kind;
  name: string;
  year: number | null;
  posterPath: string | null;
  /** When the latest such watch was logged (ms). */
  watchedAt: number;
}

/** The watchers a mode needs on a watch: the person, or both together. */
const PARTICIPANTS: Record<Mode, number> = { A: 1, B: 2, US: 3 };
/** The ratings that count for a mode: any of them takes the title off the shelf. */
const RATERS: Record<Mode, Rater[]> = { A: ['A', 'US'], B: ['B', 'US'], US: ['US'] };

interface Row {
  id: string;
  kind: Kind;
  name: string;
  year: number | null;
  poster_path: string | null;
  watched_at: number;
}

export async function loadToRate(mode: Mode, now: number = Date.now(), query: Query = exec): Promise<ToRateItem[]> {
  const participants = PARTICIPANTS[mode];
  const raters = RATERS[mode];
  const rows = await query<Row>(
    `SELECT t.id, t.kind, t.name, t.year,
            json_extract(c.data, '$.posterPath') AS poster_path,
            MAX(w.created_at) AS watched_at
       FROM watch_event w
       JOIN title t ON t.id = w.title_id
       LEFT JOIN cache.tmdb_title c ON c.key = t.kind || ':' || t.tmdb_id
      WHERE w.episode_id IS NULL
        AND w.completion = 1
        AND w.source IN ('manual', 'slate')
        AND w.created_at >= ?
        AND (w.participants & ?) = ?
        AND NOT EXISTS (SELECT 1 FROM rating r WHERE r.title_id = t.id AND r.rater IN (${raters.map(() => '?').join(', ')}))
      GROUP BY t.id
      ORDER BY watched_at DESC, t.name
      LIMIT ?`,
    [now - TO_RATE_DAYS * 86_400_000, participants, participants, ...raters, TO_RATE_LIMIT],
  );
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    name: row.name,
    year: row.year,
    posterPath: row.poster_path,
    watchedAt: row.watched_at,
  }));
}
