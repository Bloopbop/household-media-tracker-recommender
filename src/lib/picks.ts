// The Pick signal (spec, section 4): a watch of a title that was shown on For
// you in the last 14 days. Kept apart from repo.ts so it can be tested on real
// SQLite; a watch marked on the title page and the first episode checked off
// both use it.

import type { Statement } from './db';

export const PICK_DAYS = 14;

/**
 * Logs a watch as a pick when the title was shown on For you in the last 14
 * days, crediting the ranking that placed it, in the mode it was shown in:
 * Together for any watch, a person's own mode only if that person took part
 * (participants: 1 the first person, 2 the second, 3 both). Nothing happens
 * for a title that was not shown.
 */
export function pickStatement(
  titleId: string,
  participants: number,
  at: number = Date.now(),
  newId: () => string = () => crypto.randomUUID(),
): Statement {
  return {
    sql: `INSERT INTO signal (id, at, mode, type, title_key, title_id, slate_id, rank, session, arm)
          SELECT ?, ?, s.mode, 'pick', s.title_key, ?, s.slate_id, s.rank, s.session, s.arm
            FROM signal s JOIN title t ON t.tmdb_id IS NOT NULL AND s.title_key = t.kind || ':' || t.tmdb_id
           WHERE t.id = ? AND s.type = 'impression' AND s.at >= ?
             AND (s.mode = 'US' OR (s.mode = 'A' AND (? & 1) != 0) OR (s.mode = 'B' AND (? & 2) != 0))
           ORDER BY s.at DESC LIMIT 1`,
    bind: [newId(), at, titleId, titleId, at - PICK_DAYS * 86_400_000, participants, participants],
  };
}
