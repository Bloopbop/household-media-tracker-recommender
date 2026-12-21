// The recommender's settings that the monthly check-in can change (spec,
// section 4: model_state). Each change is a row keyed by the month reviewed;
// a setting's value is the one its latest row set, or its starting value.
// So far: the balance of the content, collaborative and quality parts
// (trigger 1, a row for each part), the relevance weight (trigger 5), how many of the picks are
// exploratory (trigger 6), the days a title is shown without
// a reaction before it rests (trigger 8), whether the refresh fetches missing
// and out-of-date details first (trigger 10), the month's sweep offer
// (trigger 11), and each rater's score calibration (trigger 9, a row for each
// of its numbers).

import type { Query } from '../continue';
import { exec, type Statement } from '../db';
import { BALANCE_PARTS, type Balance } from './backtest';
import { EXPLORATION, FATIGUE, isChange, RELEVANCE, type Calibrations, type Decision, type RaterFit } from './checkin';
import type { Rater } from '../types';
import { START_WEIGHTS, type Weights } from './types';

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

/** The model_state setting that holds each part of the balance (trigger 1). */
export const WEIGHT_SETTINGS: Record<keyof Balance, string> = {
  content: 'weight_content',
  collaborative: 'weight_collaborative',
  quality: 'weight_quality',
};

async function balanceAt(beforeMonth: string, query: Query): Promise<Weights> {
  const weights: Weights = { ...START_WEIGHTS };
  for (const part of BALANCE_PARTS) weights[part] = (await latest(query, WEIGHT_SETTINGS[part], beforeMonth)) ?? START_WEIGHTS[part];
  return weights;
}

/** The weights in force: the parts as the weight update last set them (trigger 1), or the starting weights. */
export async function loadWeights(query: Query = exec): Promise<Weights> {
  return balanceAt(ANY_MONTH, query);
}

/** The weights a month's review starts from, so a month run again searches from the same place. */
export async function weightsBefore(month: string, query: Query = exec): Promise<Weights> {
  return balanceAt(month, query);
}

const RATERS: Rater[] = ['A', 'B', 'US'];
const FIT_PARTS = ['a', 'b', 'n', 'liked', 'ratings'] as const satisfies readonly (keyof RaterFit)[];
const fitSetting = (rater: Rater, part: (typeof FIT_PARTS)[number]) => `calibration_${rater}_${part}`;

async function calibrationsAt(beforeMonth: string, query: Query): Promise<Calibrations> {
  const out: Calibrations = {};
  for (const rater of RATERS) {
    const values = await Promise.all(FIT_PARTS.map((part) => latest(query, fitSetting(rater, part), beforeMonth)));
    if (values.every((value) => value != null)) {
      const [a, b, n, liked, ratings] = values as number[];
      out[rater] = { a, b, n, liked, ratings };
    }
  }
  return out;
}

/** Each rater's score calibration in force (trigger 9), for those fitted so far. */
export async function loadCalibrations(query: Query = exec): Promise<Calibrations> {
  return calibrationsAt(ANY_MONTH, query);
}

/** The calibrations a month's review starts from. */
export async function calibrationsBefore(month: string, query: Query = exec): Promise<Calibrations> {
  return calibrationsAt(month, query);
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
  return decisions.flatMap((decision): Statement[] => {
    if (decision.trigger === 9) {
      // A row for each number of each rater refitted, the rest cleared from an earlier run of the month.
      return RATERS.flatMap((rater) =>
        FIT_PARTS.flatMap((part): Statement[] => [
          { sql: 'DELETE FROM model_state WHERE month = ? AND setting = ?', bind: [month, fitSetting(rater, part)] },
          ...(decision.refit.includes(rater)
            ? [
                {
                  sql: 'INSERT INTO model_state (month, setting, value, previous, trigger, created_at) VALUES (?, ?, ?, ?, ?, ?)',
                  bind: [month, fitSetting(rater, part), decision.after[rater]![part], decision.before[rater]?.[part] ?? 0, 9, at],
                },
              ]
            : []),
        ]),
      );
    }
    if (decision.trigger !== 1) return settingStatements(month, decision, at);
    // The balance is a row for each part, all three written when any moves.
    return BALANCE_PARTS.flatMap((part): Statement[] => [
      { sql: 'DELETE FROM model_state WHERE month = ? AND setting = ?', bind: [month, WEIGHT_SETTINGS[part]] },
      ...(isChange(decision)
        ? [
            {
              sql: 'INSERT INTO model_state (month, setting, value, previous, trigger, created_at) VALUES (?, ?, ?, ?, ?, ?)',
              bind: [month, WEIGHT_SETTINGS[part], decision.after[part], decision.before[part], 1, at],
            },
          ]
        : []),
    ]);
  });
}

function settingStatements(month: string, decision: Exclude<Decision, { trigger: 1 | 9 }>, at: number): Statement[] {
  return [
    { sql: 'DELETE FROM model_state WHERE month = ? AND setting = ?', bind: [month, decision.setting] },
    ...(decision.after !== decision.before
      ? [
          {
            sql: 'INSERT INTO model_state (month, setting, value, previous, trigger, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            bind: [month, decision.setting, decision.after, decision.before, decision.trigger, at],
          },
        ]
      : []),
  ];
}
