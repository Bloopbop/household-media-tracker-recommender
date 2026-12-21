// The recommender's settings that the monthly check-in can change (spec,
// section 4: model_state). Each change is a row keyed by the month reviewed;
// a setting's value is the one its latest row set, or its starting value.
// So far: the relevance weight (trigger 5), how many of the picks are
// exploratory (trigger 6), the days a title is shown without
// a reaction before it rests (trigger 8), whether the refresh fetches missing
// and out-of-date details first (trigger 10), and the month's sweep offer
// (trigger 11).

import type { Query } from '../continue';
import { exec, type Statement } from '../db';
import { EXPLORATION, FATIGUE, RELEVANCE, type Decision } from './checkin';

/** Sorts after every month ('YYYY-MM'), so "before it" means every row. */
const ANY_MONTH = '9999-99';

async function latest(query: Query, setting: string, beforeMonth: string): Promise<number | null> {
  const rows = await query<{ value: number }>(
    'SELECT value FROM model_state WHERE setting = ? AND month < ? ORDER BY month DESC LIMIT 1',
    [setting, beforeMonth],
  );
  return rows[0]?.value ?? null;
}

/** A setting the check-in changes, as it stands: its latest value, or its starting value. */
export async function loadSetting(setting: string, start: number, query: Query = exec): Promise<number> {
  return (await latest(query, setting, ANY_MONTH)) ?? start;
}

/** A setting as a month's review starts from it: the value an earlier month set, if any. */
export async function settingBefore(setting: string, month: string, start: number, query: Query = exec): Promise<number> {
  return (await latest(query, setting, month)) ?? start;
}

/** How many of the 20 picks are exploratory (trigger 6). */
export async function loadExploratorySlots(query: Query = exec): Promise<number> {
  return loadSetting('exploratory_slots', EXPLORATION.start, query);
}

/** The days a title is shown without a reaction before it rests (trigger 8). */
export async function loadFatigueDays(query: Query = exec): Promise<number> {
  return loadSetting('fatigue_days', FATIGUE.start, query);
}

/** Whether the daily refresh fetches missing and out-of-date details first (trigger 10). */
export async function loadRefreshFirst(query: Query = exec): Promise<boolean> {
  return (await loadSetting('refresh_first', 0, query)) === 1;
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
