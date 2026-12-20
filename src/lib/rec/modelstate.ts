// The recommender's settings that the monthly check-in can change (spec,
// section 4: model_state). Each change is a row keyed by the month reviewed;
// a setting's value is the one its latest row set, or its starting value.
// Only the relevance weight is changed so far (trigger 5).

import type { Query } from '../continue';
import { exec, type Statement } from '../db';
import { RELEVANCE, type Decision } from './checkin';

/** Sorts after every month ('YYYY-MM'), so "before it" means every row. */
const ANY_MONTH = '9999-99';

async function latest(query: Query, setting: string, beforeMonth: string): Promise<number | null> {
  const rows = await query<{ value: number }>(
    'SELECT value FROM model_state WHERE setting = ? AND month < ? ORDER BY month DESC LIMIT 1',
    [setting, beforeMonth],
  );
  return rows[0]?.value ?? null;
}

/** The relevance weight in force. */
export async function loadRelevance(query: Query = exec): Promise<number> {
  return (await latest(query, 'relevance', ANY_MONTH)) ?? RELEVANCE.start;
}

/** The relevance weight a month's review starts from: the one set by an earlier month, if any. Running a month again starts from the same value. */
export async function relevanceBefore(month: string, query: Query = exec): Promise<number> {
  return (await latest(query, 'relevance', month)) ?? RELEVANCE.start;
}

/** Whether a later month's review has already changed a setting, so running this month again must not. */
export async function changedLater(month: string, query: Query = exec): Promise<boolean> {
  const [row] = await query<{ n: number }>('SELECT COUNT(*) AS n FROM model_state WHERE month > ?', [month]);
  return (row?.n ?? 0) > 0;
}

/** Saves a month's decisions: the changes they made, replacing what an earlier run of the same month saved. */
export function decisionStatements(month: string, decisions: readonly Decision[], at: number): Statement[] {
  return decisions.flatMap((decision): Statement[] => [
    { sql: 'DELETE FROM model_state WHERE month = ? AND setting = ?', bind: [month, decision.setting] },
    ...(decision.after !== decision.before
      ? [
          {
            sql: 'INSERT INTO model_state (month, setting, value, previous, trigger, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            bind: [month, decision.setting, decision.after, decision.before, decision.trigger, at],
          },
        ]
      : []),
  ]);
}
