// The monthly pulse and the check-in card (spec, section 4). Each person answers
// once a month, with one tap from 1 to 5, how well the month's picks fit them;
// the answers feed the satisfaction score (checkin.ts). The pulse is household
// data: a backup keeps it, and Combine adds the other phone's answers. Whether
// this phone has marked a month's check-in done belongs to the phone alone.

import type { Query } from '../continue';
import { exec } from '../db';
import { changed } from '../state.svelte';
import { PROFILE_IDS, type ProfileId } from '../types';
import { cardMonth, NO_PULSES, type Pulses, type Review } from './checkin';
import { loadReviews } from './review';

/** The question the pulse answers. The spec gives the scale; the wording is ours. */
export const PULSE_QUESTION = "Overall, how well did this month's picks fit you?";

/** The words at the ends of the scale. */
export const PULSE_LOW = 'Not at all';
export const PULSE_HIGH = 'Very well';

export const PULSE_SCORES = [1, 2, 3, 4, 5] as const;

/** The phone's own marker for the last month whose check-in was marked done (never in a backup). */
const DONE_KEY = 'checkin_done_month';

/** A month's pulse answers. */
export async function loadPulses(month: string, query: Query = exec): Promise<Pulses> {
  const rows = await query<{ profile_id: ProfileId; score: number }>('SELECT profile_id, score FROM pulse WHERE month = ?', [month]);
  const pulses: Pulses = { ...NO_PULSES };
  for (const row of rows) if (PROFILE_IDS.includes(row.profile_id)) pulses[row.profile_id] = row.score;
  return pulses;
}

/** Saves one person's answer for a month, replacing their earlier one. */
export async function savePulse(month: string, person: ProfileId, score: number, now: number = Date.now(), query: Query = exec): Promise<void> {
  if (!Number.isInteger(score) || score < 1 || score > 5) throw new Error('The pulse is a whole number from 1 to 5.');
  await query(
    `INSERT INTO pulse (month, profile_id, score, answered_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (month, profile_id) DO UPDATE SET score = excluded.score, answered_at = excluded.answered_at`,
    [month, person, score, now],
  );
  changed();
}

/** The latest month marked done on this phone, if any. */
export async function doneMonth(query: Query = exec): Promise<string | undefined> {
  const rows = await query<{ value: string }>('SELECT value FROM settings WHERE key = ?', [DONE_KEY]);
  return rows[0]?.value;
}

/** Marks a month's check-in done on this phone, which takes the card off For you. It never moves back to an earlier month. */
export async function markDone(month: string, query: Query = exec): Promise<void> {
  const current = await doneMonth(query);
  if (current != null && current >= month) return;
  await query('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [DONE_KEY, month]);
  changed();
}

/** What the check-in card on For you shows: the latest review and its pulse answers, or null when there is nothing to ask about. */
export async function loadCard(query: Query = exec): Promise<{ review: Review; pulses: Pulses } | null> {
  const reviews = await loadReviews(query);
  const month = cardMonth(
    reviews.map((review) => review.month),
    await doneMonth(query),
  );
  const review = reviews.find((candidate) => candidate.month === month);
  return review ? { review, pulses: await loadPulses(review.month, query) } : null;
}
