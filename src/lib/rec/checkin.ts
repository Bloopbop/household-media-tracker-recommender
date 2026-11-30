// The monthly check-in (spec, section 4): how the recommender did, in numbers,
// from a backtest and from what was logged in the month. Pure, unit tested;
// review.ts loads the data, runs the job and saves the result.
//
// Three rules from the spec keep small numbers honest: every number carries the
// size of the sample behind it, the lift over the baseline is the number to act
// on (unrated candidates are assumed not relevant, so absolute precision is
// understated), and the first three reviews are baseline months. Nothing here
// changes the recommender.

import { MIN_NEUTRAL, MIN_RATED, type ModeBacktest } from './backtest';
import { referencePoints } from './profile';
import { MODES, type Arm, type Mode, type Weights } from './types';
import type { Profiles, Rater } from '../types';

export const REVIEW_VERSION = 1;

/** The first reviews are baseline months: the numbers are read and nothing is adjusted. */
export const BASELINE_MONTHS = 3;

/** The spec's starting targets (section 4, Metrics). They are reset after the baseline months. */
export const TARGET = {
  /** Precision at 10 above the baseline's. */
  lift: 0.1,
  recall: 0.4,
  coverage: { low: 0.15, high: 0.4 },
  /** The most-shown genre's share of impressions, at most. */
  genre: 0.4,
  /** Hit rate above the base rate, in points. */
  hitRate: 0.15,
  /** Seen it as a share of picks shown, at most. */
  alreadySeen: 0.1,
  complete: 0.98,
  fresh: 0.8,
} as const;

/** A share, with the counts behind it so a reader can see how small the sample is. */
export interface Share {
  value: number | null;
  hits: number;
  n: number;
}

export const share = (hits: number, n: number): Share => ({ value: n > 0 ? hits / n : null, hits, n });

export interface ModeCheck {
  mode: Mode;
  /** Rated titles with details, titles hidden in a draw, and draws. */
  rated: number;
  testSize: number;
  draws: number;
  /** Null when the backtest could not run: `why` says so. */
  result: { precision: number; baseline: number; lift: number; recall: number; chance: number; candidates: number } | null;
  /** The best balance of the parts on one set of draws and how it did on fresh ones, kept for the weight update. */
  tuned: { weights: Weights; fresh: number; freshBaseline: number; freshLift: number } | null;
  why: string;
}

export interface Review {
  version: number;
  /** The month reviewed, 'YYYY-MM'. */
  month: string;
  /** When the review ran. */
  at: number;
  modes: ModeCheck[];
  /** Distinct picks shown in any slate that month, and the candidates they were picked from. */
  coverage: { value: number | null; shown: number; pool: number };
  /** The most-shown primary genre's share of impressions. */
  genre: { value: number | null; impressions: number; genre: string | null };
  /** Recommendation-sourced watches rated and liked, over those rated. */
  hitRate: Share;
  exploratoryHitRate: Share;
  /** The share of all ratings that are liked. */
  baseRate: Share;
  /** Picks marked Seen it, over picks shown. */
  alreadySeen: Share;
  /** Mean rating of recommendation-sourced watches (1 to 10), for the satisfaction score. */
  meanRating: { value: number | null; n: number };
  data: { complete: Share; fresh: Share };
}

// ------------------------------------------------------------------ months

const pad = (value: number) => String(value).padStart(2, '0');

/** The local calendar month of a date, 'YYYY-MM'. */
export const monthKey = (date: Date): string => `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;

/** The month before a 'YYYY-MM'. */
export function previousMonth(key: string): string {
  const [year, month] = key.split('-').map(Number);
  return month === 1 ? `${year - 1}-12` : `${year}-${pad(month - 1)}`;
}

/** The first moment of a month and of the next, in local time, as milliseconds. */
export function monthBounds(key: string): { from: number; to: number } {
  const [year, month] = key.split('-').map(Number);
  return { from: new Date(year, month - 1, 1).getTime(), to: new Date(year, month, 1).getTime() };
}

/** The seed for a month's draws, as the Recommendation check uses it: 202611 for November 2026. */
export const seedFor = (key: string): number => Number(key.replace('-', ''));

/**
 * The month to review on the first launch of a month: the one just ended, if it
 * has not been reviewed. A phone that was not opened for a month skips it.
 */
export function reviewDue(now: Date, reviewed: readonly string[]): string | null {
  const month = previousMonth(monthKey(now));
  return reviewed.includes(month) ? null : month;
}

/** Which review this is, counting from the first, and whether it is a baseline month. */
export function baselineOf(reviewed: readonly string[], month: string): { number: number; baseline: boolean } {
  const number = [...new Set([...reviewed, month])].filter((other) => other <= month).length;
  return { number, baseline: number <= BASELINE_MONTHS };
}

// ----------------------------------------------------------------- metrics

/** What the backtest says for one mode, or why it says nothing. */
export function modeCheck(backtest: ModeBacktest): ModeCheck {
  const neutral = backtest.neutral;
  let why = '';
  if (!neutral) {
    why =
      backtest.rated < MIN_RATED
        ? `Fewer than ${MIN_RATED} rated titles with details (${backtest.rated}).`
        : backtest.neutralAvailable < MIN_NEUTRAL
          ? `Fewer than ${MIN_NEUTRAL} taste-neutral candidates (${backtest.neutralAvailable}).`
          : 'The check could not run.';
  }
  return {
    mode: backtest.mode,
    rated: backtest.rated,
    testSize: backtest.testSize,
    draws: backtest.draws,
    result: neutral
      ? {
          precision: neutral.measures.model.precision,
          baseline: neutral.measures.baseline.precision,
          lift: neutral.measures.model.precision - neutral.measures.baseline.precision,
          recall: neutral.measures.model.recall,
          chance: neutral.chance,
          candidates: neutral.candidates,
        }
      : null,
    tuned: backtest.tuned
      ? { weights: backtest.tuned.weights, fresh: backtest.tuned.fresh, freshBaseline: backtest.tuned.freshBaseline, freshLift: backtest.tuned.freshLift }
      : null,
    why,
  };
}

/** Distinct titles shown in a month's slates, over the candidates they were picked from. */
export function coverage(shownKeys: readonly string[], pool: number): Review['coverage'] {
  const shown = new Set(shownKeys).size;
  return { value: pool > 0 ? shown / pool : null, shown, pool };
}

/** The most-shown primary genre's share of impressions. `genres` has one entry per impression, null when the genre is not known. */
export function genreConcentration(genres: readonly (string | null)[]): Review['genre'] {
  const counts = new Map<string, number>();
  for (const genre of genres) if (genre != null) counts.set(genre, (counts.get(genre) ?? 0) + 1);
  const impressions = [...counts.values()].reduce((sum, count) => sum + count, 0);
  if (impressions === 0) return { value: null, impressions: 0, genre: null };
  const [genre, top] = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  return { value: top / impressions, impressions, genre };
}

/** A watch credited to a pick: its arm, and whether it has a rating that counts and whether that rating is liked. */
export interface PickOutcome {
  arm: Arm | null;
  liked: boolean | null;
  score: number | null;
}

export interface PickRates {
  hitRate: Share;
  exploratoryHitRate: Share;
  meanRating: { value: number | null; n: number };
}

/** Hit rates of recommendation-sourced watches: those liked, over those with a rating. */
export function pickRates(picks: readonly PickOutcome[]): PickRates {
  const rated = picks.filter((pick) => pick.liked != null);
  const exploratory = rated.filter((pick) => pick.arm === 'explore');
  const scores = picks.map((pick) => pick.score).filter((score): score is number => score != null);
  return {
    hitRate: share(rated.filter((pick) => pick.liked).length, rated.length),
    exploratoryHitRate: share(exploratory.filter((pick) => pick.liked).length, exploratory.length),
    meanRating: { value: scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null, n: scores.length },
  };
}

/** The share of all ratings that are liked, each rater's against their own liked point. */
export function baseRate(scores: Partial<Record<Rater, readonly number[]>>): Share {
  let liked = 0;
  let all = 0;
  for (const list of Object.values(scores)) {
    if (!list || list.length === 0) continue;
    const point = referencePoints([...list]).liked;
    liked += list.filter((score) => score >= point).length;
    all += list.length;
  }
  return share(liked, all);
}

// ----------------------------------------------------------------- reading

const pct = (value: number) => `${Math.round(value * 100)}%`;
const two = (value: number) => value.toFixed(2);
const signed = (value: number) => `${value >= 0 ? '+' : '−'}${Math.abs(value).toFixed(2)}`;

export type Standing = 'on' | 'off' | 'none';

export interface Line {
  label: string;
  /** The number, ready to show; '–' when there is none. */
  value: string;
  target: string;
  standing: Standing;
  /** The size of the sample behind it, in words. */
  sample: string;
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** The review as lines to show: each number with its target, whether it is on target, and its sample. */
export function lines(review: Review, names: Profiles): Line[] {
  const who = (mode: Mode) => (mode === 'US' ? 'Together' : names[mode]);
  const out: Line[] = [];
  for (const mode of MODES) {
    const check = review.modes.find((candidate) => candidate.mode === mode);
    if (!check) continue;
    const sample = `${plural(check.rated, 'rated title')}, ${check.testSize} hidden in each of ${check.draws} draws`;
    if (!check.result) {
      out.push({ label: `Picks against review scores alone, ${who(mode)}`, value: '–', target: `at least ${signed(TARGET.lift)}`, standing: 'none', sample: check.why || sample });
      continue;
    }
    const { result } = check;
    out.push({
      label: `Picks against review scores alone, ${who(mode)}`,
      value: `${signed(result.lift)} (${two(result.precision)} against ${two(result.baseline)})`,
      target: `at least ${signed(TARGET.lift)}`,
      standing: result.lift >= TARGET.lift ? 'on' : 'off',
      sample,
    });
    out.push({
      label: `Liked titles found in the top 10, ${who(mode)}`,
      value: two(result.recall),
      target: `${two(TARGET.recall)} or higher`,
      standing: result.recall >= TARGET.recall ? 'on' : 'off',
      sample,
    });
  }
  const { coverage: cover, genre, hitRate, exploratoryHitRate, baseRate: base, alreadySeen, data } = review;
  out.push({
    label: 'Different titles shown',
    value: cover.value == null ? '–' : `${pct(cover.value)} (${cover.shown} of ${cover.pool})`,
    target: `${pct(TARGET.coverage.low)} to ${pct(TARGET.coverage.high)}`,
    standing: cover.value == null ? 'none' : cover.value >= TARGET.coverage.low && cover.value <= TARGET.coverage.high ? 'on' : 'off',
    sample: `${plural(cover.shown, 'title')} shown out of ${cover.pool.toLocaleString()} candidates`,
  });
  out.push({
    label: 'Most-shown genre',
    value: genre.value == null ? '–' : `${pct(genre.value)}${genre.genre ? ` ${genre.genre}` : ''}`,
    target: `${pct(TARGET.genre)} or lower`,
    standing: genre.value == null ? 'none' : genre.value <= TARGET.genre ? 'on' : 'off',
    sample: plural(genre.impressions, 'impression'),
  });
  out.push({
    label: 'Picks watched that you liked',
    value: hitRate.value == null ? '–' : `${pct(hitRate.value)}${base.value == null ? '' : ` against ${pct(base.value)} of all ratings`}`,
    target: `${Math.round(TARGET.hitRate * 100)} points above the share of all ratings that are liked`,
    standing: hitRate.value == null || base.value == null ? 'none' : hitRate.value - base.value >= TARGET.hitRate ? 'on' : 'off',
    sample: `${hitRate.hits} liked of ${plural(hitRate.n, 'rated pick')}`,
  });
  out.push({
    label: 'Exploratory picks watched that you liked',
    value: exploratoryHitRate.value == null ? '–' : pct(exploratoryHitRate.value),
    target: 'at or above the share of all ratings that are liked',
    standing: exploratoryHitRate.value == null || base.value == null ? 'none' : exploratoryHitRate.value >= base.value ? 'on' : 'off',
    sample: `${exploratoryHitRate.hits} liked of ${plural(exploratoryHitRate.n, 'rated exploratory pick')}`,
  });
  out.push({
    label: 'Picks you had already seen',
    value: alreadySeen.value == null ? '–' : pct(alreadySeen.value),
    target: `${pct(TARGET.alreadySeen)} or lower`,
    standing: alreadySeen.value == null ? 'none' : alreadySeen.value <= TARGET.alreadySeen ? 'on' : 'off',
    sample: `${alreadySeen.hits} marked Seen it of ${plural(alreadySeen.n, 'pick')} shown`,
  });
  out.push({
    label: 'Library titles with their details',
    value: data.complete.value == null ? '–' : pct(data.complete.value),
    target: `${pct(TARGET.complete)} or higher`,
    standing: data.complete.value == null ? 'none' : data.complete.value >= TARGET.complete ? 'on' : 'off',
    sample: `${data.complete.hits} of ${plural(data.complete.n, 'title')}`,
  });
  out.push({
    label: 'Fetched records inside their refresh age',
    value: data.fresh.value == null ? '–' : pct(data.fresh.value),
    target: `${pct(TARGET.fresh)} or higher`,
    standing: data.fresh.value == null ? 'none' : data.fresh.value >= TARGET.fresh ? 'on' : 'off',
    sample: `${data.fresh.hits} of ${plural(data.fresh.n, 'record')}`,
  });
  return out;
}
