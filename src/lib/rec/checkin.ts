// The monthly check-in (spec, section 4): how the recommender did, in numbers,
// from a backtest and from what was logged in the month. Pure, unit tested;
// review.ts loads the data, runs the job and saves the result.
//
// Three rules from the spec keep small numbers honest: every number carries the
// size of the sample behind it, the lift over the baseline is the number to act
// on (unrated candidates are assumed not relevant, so absolute precision is
// understated), and the first three reviews are baseline months.
//
// The triggers (spec, section 4, Improvement triggers) decide here what a
// review calls for; review.ts saves the decision and the setting it changes
// (modelstate.ts). Built so far: trigger 1, the weight update; trigger 5, the
// variety of the picks;
// trigger 6, the exploration budget; trigger 8, staleness; trigger 9, the
// score calibration's drift (and its refits); trigger 10, data
// health; and trigger 11, the sweep of unlogged history.
//
// The satisfaction score joins the review with the monthly pulse, which people
// answer on the check-in card after the review is made. So it is worked out when
// shown, from the review's mean rating and the pulse answers as they stand.

import { BALANCE_PARTS, MIN_NEUTRAL, MIN_RATED, type Balance, type ModeBacktest, type WeightSearch } from './backtest';
import { CALIBRATION, type Fit } from './calibration';
import { referencePoints } from './profile';
import { MODES, type Arm, type Mode, type Weights } from './types';
import { PROFILE_IDS, type ProfileId, type Profiles, type Rater } from '../types';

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
  /** Picks shown that nobody reacted to or opened, at most (trigger 8). */
  stale: 0.7,
  complete: 0.98,
  fresh: 0.8,
  /** The satisfaction score, 0 to 100. */
  satisfaction: 80,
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
  result: {
    precision: number;
    baseline: number;
    lift: number;
    recall: number;
    /** What a random order of the same list would score for precision and for recall. Recall's is missing from reviews made before it was kept. */
    chance: number;
    chanceRecall?: number;
    candidates: number;
  } | null;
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
  /** Picks shown that nobody opened or reacted to in the month, over picks shown. Missing from reviews made before trigger 8. */
  stale?: Share;
  /** Mean rating of recommendation-sourced watches (1 to 10), for the satisfaction score. */
  meanRating: { value: number | null; n: number };
  data: { complete: Share; fresh: Share };
  /** What the triggers decided. Missing from reviews made before the app could adjust itself. */
  decisions?: Decision[];
}

/**
 * The relevance weight of the picks' diversity step (maximal marginal
 * relevance): how much a pick's score counts against how much it resembles
 * the picks above it. Lower means more variety. Trigger 5 moves it a step at a time
 * within its bounds (spec, section 4).
 */
export const RELEVANCE = { start: 0.7, step: 0.1, min: 0.5, max: 0.9 } as const;

/** What the month's variety numbers point to. */
export type DiversityCause = 'coverage-low' | 'genre-high' | 'both' | 'coverage-high' | 'opposed' | 'in-band' | 'no-data';

/** What a trigger decided at a review: the setting before and after, and why. */
export type Decision = WeightsDecision | DiversityDecision | ExplorationDecision | StalenessDecision | CalibrationDecision | DataHealthDecision | SweepDecision;

/** Trigger 5's decision: the relevance weight. */
export interface DiversityDecision {
  /** The spec's trigger number. */
  trigger: 5;
  setting: 'relevance';
  before: number;
  after: number;
  cause: DiversityCause;
  /** The value the numbers call for, or null when they call for none. */
  proposed: number | null;
  /**
   * Why the setting stayed put although the numbers called for a change:
   * a baseline month, a bound, or a first month of two (`waiting`).
   */
  held: 'baseline' | 'floor' | 'ceiling' | 'waiting' | null;
  /**
   * What the month before said, for the two-months-in-a-row rule: the same
   * change, another or none, no review of it, or a change it made itself.
   * Missing from decisions made before the rule.
   */
  earlier?: 'same' | 'different' | 'missing' | 'changed' | null;
  /** Which review this was, counting from the first, for the baseline note. */
  review: number;
}

/** Trigger 1's thresholds (spec, section 4). */
export const WEIGHT_UPDATE = {
  /** New ratings since the check-ins began or the weights last changed that start a search. */
  ratings: 25,
  /** A mean lift under this at two check-ins in a row starts one. */
  lift: 0.05,
  /** A satisfaction score under this two months in a row starts one. */
  satisfaction: 70,
  /** The rise in fresh precision a new balance needs to be adopted. */
  gain: 0.02,
} as const;

/** Trigger 1's decision: the balance of the content, collaborative and quality parts. */
export interface WeightsDecision {
  trigger: 1;
  setting: 'weights';
  before: Balance;
  after: Balance;
  /**
   * What started a search (new ratings, a low lift, low satisfaction), or
   * none; or, the check-in after a change, whether it was undone or kept.
   */
  cause: 'ratings' | 'lift' | 'satisfaction' | 'none' | 'rollback' | 'kept';
  /** Why a search changed nothing: a baseline month, no test to search on, too small a rise, or variety outside its targets. */
  held: 'baseline' | 'no-search' | 'small-gain' | 'coverage' | null;
  /** What the conditions read: ratings since the start or the last change, the mean lift now and at the check-in before, the satisfaction of the two months before. */
  newRatings: number;
  lift: number | null;
  earlierLift: number | null;
  satisfaction: [number | null, number | null];
  search: WeightSearch | null;
  review: number;
}

/** A rater's calibration in force, with the count of their ratings when it was fitted. */
export type RaterFit = Fit & { ratings: number };
export type Calibrations = Partial<Record<Rater, RaterFit>>;

/** How the picks watched and rated in a month did against what the calibration in force predicted. */
export interface Drift {
  /** Mean predicted probability of a liked rating, and the share liked. */
  predicted: number | null;
  actual: number | null;
  /** Picks watched and rated that had a saved score and a calibration to read it with. */
  n: number;
}

/**
 * Trigger 9's decision, with the calibration's scheduled refits: which raters'
 * calibrations were fitted again, and why. Refits are saved under trigger 9
 * whichever caused them.
 */
export interface CalibrationDecision {
  trigger: 9;
  setting: 'calibration';
  before: Calibrations;
  after: Calibrations;
  /** Everyone refitted for the drift; some for a first fit or 10 new ratings; none; or no picks test to fit on. */
  cause: 'drift' | 'refit' | 'none' | 'no-data';
  refit: Rater[];
  drift: Drift;
  review: number;
}

/**
 * The exploratory picks in a slate (spec, section 3): 4 of the 20 to start,
 * moved a slot at a time by trigger 6, between 2 and 6.
 */
export const EXPLORATION = { start: 4, step: 1, min: 2, max: 6 } as const;

/** Trigger 6's decision: how many of the 20 picks are exploratory. */
export interface ExplorationDecision {
  trigger: 6;
  setting: 'exploratory_slots';
  before: number;
  after: number;
  /**
   * What the month's hit rates point to: exploratory picks liked nearly as often
   * as all picks (`close`), less than half as often as all ratings (`low`), both
   * at once, neither, or too few to say.
   */
  cause: 'close' | 'low' | 'opposed' | 'between' | 'no-data';
  /** The count the numbers call for, or null when they call for none. */
  proposed: number | null;
  /** Why it stayed put although the numbers called for a change, as for trigger 5. */
  held: 'baseline' | 'floor' | 'ceiling' | 'waiting' | null;
  earlier: 'same' | 'different' | 'missing' | 'changed' | null;
  review: number;
}

/**
 * The fatigue rule (spec, section 3): a title shown on this many separate days
 * with no interaction rests for 30 days. Trigger 8 lowers it while the picks
 * go stale, and puts it back once they do not.
 */
export const FATIGUE = { start: 5, stale: 3 } as const;

/** Trigger 8's decision: the days a title is shown without a reaction before it rests. */
export interface StalenessDecision {
  trigger: 8;
  setting: 'fatigue_days';
  before: number;
  after: number;
  cause: 'stale' | 'fresh' | 'no-data';
  /** Why it stayed at 5 although the picks were stale: a baseline month, or the first month of two. */
  held: 'baseline' | 'waiting' | null;
  /** What the month before said, as for trigger 5. */
  earlier: 'same' | 'different' | 'missing' | 'changed' | null;
  review: number;
}

/**
 * Trigger 11's decision: whether the month's review offers a sweep (1) or not
 * (0). Each month's offer starts from none, so `before` is always 0.
 */
export interface SweepDecision {
  trigger: 11;
  setting: 'sweep';
  before: number;
  after: number;
  cause: 'seen-high' | 'fine' | 'no-data';
  review: number;
}

/** The share of picks already seen over which a month's review offers a sweep (spec, section 4, trigger 11). */
export const SWEEP_SEEN = 0.2;

/** What the month's data health numbers point to. */
export type DataHealthCause = 'unmatched' | 'expired' | 'both' | 'healthy' | 'no-data';

/**
 * Trigger 10's decision: whether the daily refresh fetches the missing and
 * out-of-date details first (1) or keeps its usual order (0).
 */
export interface DataHealthDecision {
  trigger: 10;
  setting: 'refresh_first';
  before: number;
  after: number;
  cause: DataHealthCause;
  review: number;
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

/** A month's name for a heading, in the phone's language: "November 2026". */
export function monthName(key: string): string {
  const [year, month] = key.split('-').map(Number);
  return new Date(year, month - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

/**
 * The month the check-in card on For you asks about: the latest one reviewed,
 * until it is marked done on this phone. A later review brings the card back.
 */
export function cardMonth(reviewed: readonly string[], done: string | undefined): string | null {
  const latest = [...reviewed].sort().pop();
  return latest && (done == null || done < latest) ? latest : null;
}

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
          chanceRecall: neutral.chanceRecall,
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

// ------------------------------------------------------------ satisfaction

/** One month's pulse answers (1 to 5), a person's being null until they answer. */
export type Pulses = Record<ProfileId, number | null>;

export const NO_PULSES: Pulses = { A: null, B: null };

/** The mean of the answers there are, and how many people gave one. */
export function meanPulse(pulses: Pulses): { value: number | null; n: number } {
  const given = PROFILE_IDS.map((id) => pulses[id]).filter((score): score is number => score != null);
  return { value: given.length ? given.reduce((sum, score) => sum + score, 0) / given.length : null, n: given.length };
}

/**
 * The satisfaction score, 0 to 100 (spec, section 4): 60 × the mean rating of
 * watches that came from a pick ÷ 10, plus 40 × the mean pulse ÷ 5. It is null
 * until there are both, rather than a score made from half of it.
 */
export function satisfaction(meanRating: number | null, pulse: number | null): number | null {
  if (meanRating == null || pulse == null) return null;
  return (60 * meanRating) / 10 + (40 * pulse) / 5;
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
  /** What a random order of the same list would score, for the lines that are a precision or a recall. */
  chance?: string;
}

/** A count in the phone's own format, with the thousands separated: 2,333. */
const num = (value: number) => value.toLocaleString();
const plural = (count: number, one: string, many = `${one}s`) => `${num(count)} ${count === 1 ? one : many}`;

/** On target, short of it, or nothing to say: no number yet, or nothing to judge it against (`met` null). */
const standingOf = (value: number | null, met: ((value: number) => boolean) | null): Standing =>
  value == null || met == null ? 'none' : met(value) ? 'on' : 'off';

/** A share as a line: its percentage, or '–' when nothing was counted. */
function shareLine(label: string, share: Share, target: string, met: ((value: number) => boolean) | null, sample: string): Line {
  return { label, value: share.value == null ? '–' : pct(share.value), target, standing: standingOf(share.value, met), sample };
}

/** The review as lines to show: each number with its target, whether it is on target, and its sample. */
export function lines(review: Review, names: Profiles, pulses: Pulses = NO_PULSES): Line[] {
  return [...picksLines(review, names), ...varietyLines(review), ...outcomeLines(review), ...dataLines(review.data), satisfactionLine(review, names, pulses)];
}

/** Each mode's picks tests: against review scores alone and the liked titles found, or why there is no result. */
function picksLines(review: Pick<Review, 'modes'>, names: Profiles): Line[] {
  const who = (mode: Mode) => (mode === 'US' ? 'Together' : names[mode]);
  return MODES.flatMap((mode): Line[] => {
    const check = review.modes.find((candidate) => candidate.mode === mode);
    if (!check) return [];
    const sample = `${plural(check.rated, 'rated title')}, ${num(check.testSize)} hidden in each of ${num(check.draws)} draws`;
    const lift = { label: `Picks against review scores alone, ${who(mode)}`, target: `at least ${signed(TARGET.lift)}` };
    const { result } = check;
    if (!result) return [{ ...lift, value: '–', standing: 'none', sample: check.why || sample }];
    return [
      {
        ...lift,
        value: `${signed(result.lift)} (${two(result.precision)} against ${two(result.baseline)})`,
        standing: standingOf(result.lift, (value) => value >= TARGET.lift),
        sample,
        chance: two(result.chance),
      },
      {
        label: `Liked titles found in the top 10, ${who(mode)}`,
        value: two(result.recall),
        target: `${two(TARGET.recall)} or higher`,
        standing: standingOf(result.recall, (value) => value >= TARGET.recall),
        sample,
        chance: result.chanceRecall == null ? undefined : two(result.chanceRecall),
      },
    ];
  });
}

/** The variety of the picks shown: how many different titles, and how much of them one genre. */
function varietyLines({ coverage: cover, genre }: Pick<Review, 'coverage' | 'genre'>): Line[] {
  return [
    {
      label: 'Different titles shown',
      value: cover.value == null ? '–' : `${pct(cover.value)} (${num(cover.shown)} of ${num(cover.pool)})`,
      target: `${pct(TARGET.coverage.low)} to ${pct(TARGET.coverage.high)}`,
      standing: standingOf(cover.value, (value) => value >= TARGET.coverage.low && value <= TARGET.coverage.high),
      sample: `${plural(cover.shown, 'title')} shown out of ${num(cover.pool)} candidates`,
    },
    {
      label: 'Most-shown genre',
      value: genre.value == null ? '–' : `${pct(genre.value)}${genre.genre ? ` ${genre.genre}` : ''}`,
      target: `${pct(TARGET.genre)} or lower`,
      standing: standingOf(genre.value, (value) => value <= TARGET.genre),
      sample: plural(genre.impressions, 'impression'),
    },
  ];
}

/** What became of the picks: watched and liked, against the share of all ratings that are liked; already seen; left alone. */
function outcomeLines(review: Pick<Review, 'hitRate' | 'exploratoryHitRate' | 'baseRate' | 'alreadySeen' | 'stale'>): Line[] {
  const { hitRate, exploratoryHitRate, alreadySeen, stale } = review;
  const floor = review.baseRate.value;
  /** Liked by at least `by` more than all ratings are; with no ratings there is nothing to judge against. */
  const above = (by: number) => (floor == null ? null : (value: number) => value - floor >= by);
  const out: Line[] = [
    {
      label: 'Picks watched that you liked',
      value: hitRate.value == null ? '–' : `${pct(hitRate.value)}${floor == null ? '' : ` against ${pct(floor)} of all ratings`}`,
      target: `${Math.round(TARGET.hitRate * 100)} points above the share of all ratings that are liked`,
      standing: standingOf(hitRate.value, above(TARGET.hitRate)),
      sample: `${num(hitRate.hits)} liked of ${plural(hitRate.n, 'rated pick')}`,
    },
    shareLine(
      'Exploratory picks watched that you liked',
      exploratoryHitRate,
      'at or above the share of all ratings that are liked',
      above(0),
      `${num(exploratoryHitRate.hits)} liked of ${plural(exploratoryHitRate.n, 'rated exploratory pick')}`,
    ),
    shareLine(
      'Picks you had already seen',
      alreadySeen,
      `${pct(TARGET.alreadySeen)} or lower`,
      (value) => value <= TARGET.alreadySeen,
      `${num(alreadySeen.hits)} marked Seen it of ${plural(alreadySeen.n, 'pick')} shown`,
    ),
  ];
  // Reviews made before trigger 8 have no count of the picks left alone.
  if (stale) {
    out.push(shareLine('Picks shown that nobody opened or reacted to', stale, `${pct(TARGET.stale)} or lower`, (value) => value <= TARGET.stale, `${num(stale.hits)} of ${plural(stale.n, 'pick')} shown`));
  }
  return out;
}

/** Data health: the library's titles with details, and the stored records inside their refresh age. */
function dataLines(data: Review['data']): Line[] {
  return [
    shareLine('Library titles with their details', data.complete, `${pct(TARGET.complete)} or higher`, (value) => value >= TARGET.complete, `${num(data.complete.hits)} of ${plural(data.complete.n, 'title')}`),
    shareLine('Fetched records inside their refresh age', data.fresh, `${pct(TARGET.fresh)} or higher`, (value) => value >= TARGET.fresh, `${num(data.fresh.hits)} of ${plural(data.fresh.n, 'record')}`),
  ];
}

/** The satisfaction score, from the mean rating of the picks watched and the month's pulse answers. */
function satisfactionLine(review: Pick<Review, 'meanRating'>, names: Profiles, pulses: Pulses): Line {
  const pulse = meanPulse(pulses);
  const score = satisfaction(review.meanRating.value, pulse.value);
  const answered = PROFILE_IDS.filter((id) => pulses[id] != null).map((id) => `${names[id]} ${pulses[id]}`);
  const rated =
    review.meanRating.value == null
      ? 'no rated pick watched yet'
      : `a mean rating of ${review.meanRating.value.toFixed(1)} over ${plural(review.meanRating.n, 'rated pick')}`;
  const tapped = pulse.value == null ? 'no pulse answered yet' : `a mean pulse of ${pulse.value.toFixed(1)} (${answered.join(', ')})`;
  return {
    label: 'Satisfaction score',
    value: score == null ? '–' : `${Math.round(score)} out of 100`,
    target: `${TARGET.satisfaction} or higher`,
    standing: standingOf(score, (value) => Math.round(value) >= TARGET.satisfaction),
    sample: `${rated} and ${tapped}`,
  };
}

/** Where a line stands, in words. */
export const standingWords = (line: Line): string =>
  line.standing === 'on' ? 'On target' : line.standing === 'off' ? 'Short of target' : 'Not enough to say';

/**
 * The review as plain text, to paste into the conversation: every number with its target, where it stands, what a
 * random order would score where that applies, and its sample. Summaries only: no titles and no individual ratings.
 */
export function resultsText(review: Review, names: Profiles, pulses: Pulses = NO_PULSES): string {
  return [
    `Monthly check-in, ${monthName(review.month)}, run ${new Date(review.at).toISOString()}`,
    ...lines(review, names, pulses).map(
      (line) =>
        `${line.label}: ${line.value} (target ${line.target}; ${standingWords(line).toLowerCase()}; ${line.chance ? `chance level ${line.chance}; ` : ''}${line.sample})`,
    ),
    ...decisionLines(review, names).map((text) => `Changes made: ${text}`),
  ].join('\n');
}

/** How many of the lines are on target, short of it, or too small a sample to say. */
export function standings(rows: readonly Line[]): Record<Standing, number> {
  const counts: Record<Standing, number> = { on: 0, off: 0, none: 0 };
  for (const row of rows) counts[row.standing]++;
  return counts;
}

// ---------------------------------------------------------------- triggers

const round2 = (value: number) => Math.round(value * 100) / 100;

/** What the month's variety numbers point to: too few titles shown, one genre too large, both, too many, or neither. */
function diversityCause(review: Pick<Review, 'coverage' | 'genre'>): DiversityCause {
  const shown = review.coverage.value;
  const genre = review.genre.value;
  if (shown == null && genre == null) return 'no-data';
  const few = shown != null && shown < TARGET.coverage.low;
  const many = shown != null && shown > TARGET.coverage.high;
  const narrow = genre != null && genre > TARGET.genre;
  if (many && narrow) return 'opposed';
  if (few && narrow) return 'both';
  if (few) return 'coverage-low';
  if (narrow) return 'genre-high';
  if (many) return 'coverage-high';
  return 'in-band';
}

/** Which way the variety numbers push the relevance weight: down for more variety, up for less, or neither. */
function diversityDirection(cause: DiversityCause): -1 | 0 | 1 {
  if (cause === 'coverage-low' || cause === 'genre-high' || cause === 'both') return -1;
  return cause === 'coverage-high' ? 1 : 0;
}

/** The earlier review the two-months-in-a-row rule reads: its month, its numbers and what it decided. */
export type EarlierReview = Pick<Review, 'month' | 'coverage' | 'genre' | 'stale' | 'hitRate' | 'exploratoryHitRate' | 'baseRate' | 'decisions'>;

/**
 * Trigger 5, diversity (spec, section 4): different titles shown under 15% of
 * the candidates, or one genre over 40% of what was shown, lowers the
 * relevance weight a step, for more variety; over 40% shown raises it a step.
 * It stays between 0.5 and 0.9, and in a baseline month nothing changes: the
 * decision only says what would have.
 *
 * A change needs two months in a row (the owner's decision of 21 December
 * 2026, as the Metrics section says): the review of the calendar month before
 * must call for the same change, and must not have changed the weight itself,
 * so that each change has a month to show its effect. A baseline month can be
 * the first of the two. When the two numbers pull opposite ways (many titles
 * shown, but most of one genre) nothing changes.
 */
export function diversityDecision(
  review: Pick<Review, 'month' | 'coverage' | 'genre'>,
  before: number,
  place: { number: number; baseline: boolean },
  earlier: EarlierReview | null = null,
): DiversityDecision {
  const cause = diversityCause(review);
  const direction = diversityDirection(cause);
  const proposed = direction === 0 ? null : round2(Math.min(RELEVANCE.max, Math.max(RELEVANCE.min, before + direction * RELEVANCE.step)));
  const previous: DiversityDecision['earlier'] =
    direction === 0
      ? null
      : earlier == null || earlier.month !== previousMonth(review.month)
        ? 'missing'
        : (earlier.decisions ?? []).some((decision) => decision.setting === 'relevance' && decision.after !== decision.before)
          ? 'changed'
          : diversityDirection(diversityCause(earlier)) === direction
            ? 'same'
            : 'different';
  let held: DiversityDecision['held'] = null;
  let after = before;
  if (proposed != null) {
    if (proposed === round2(before)) held = direction < 0 ? 'floor' : 'ceiling';
    else if (place.baseline) held = 'baseline';
    else if (previous !== 'same') held = 'waiting';
    else after = proposed;
  }
  return { trigger: 5, setting: 'relevance', before, after, cause, proposed, held, review: place.number, earlier: previous };
}

/** The points within the slate hit rate at which exploratory picks earn another slot (trigger 6). */
export const EXPLORATION_CLOSE = 0.1;

type HitRates = Pick<Review, 'hitRate' | 'exploratoryHitRate' | 'baseRate'>;

/** What a month's hit rates point to, for trigger 6. */
function explorationCause(review: HitRates): ExplorationDecision['cause'] {
  const explore = review.exploratoryHitRate.value;
  const slate = review.hitRate.value;
  const base = review.baseRate.value;
  if (explore == null || slate == null) return 'no-data';
  // A hundredth of a point of rounding is not a reason to move.
  const close = explore >= slate - EXPLORATION_CLOSE - 1e-9;
  const low = base != null && explore < base / 2;
  if (close && low) return 'opposed';
  return close ? 'close' : low ? 'low' : 'between';
}

const explorationDirection = (cause: ExplorationDecision['cause']): -1 | 0 | 1 => (cause === 'close' ? 1 : cause === 'low' ? -1 : 0);

/**
 * Trigger 6, exploration budget (spec, section 4): when the exploratory picks
 * that were watched were liked within 10 points as often as all the picks
 * watched, two months in a row, the slate gets another exploratory slot; when
 * they were liked less than half as often as all ratings are, two months in a
 * row, it gets one fewer. The spec's "raise to 5, cut to 3" is the first step
 * from 4; later steps go on a slot at a time, between 2 and 6.
 *
 * It changes the picks, so it follows trigger 5's terms: nothing changes in a
 * baseline month, the calendar month before must call for the same change and
 * must not have changed the count itself, and a baseline month can be the first
 * of the two.
 */
export function explorationDecision(
  review: Pick<Review, 'month'> & HitRates,
  before: number,
  place: { number: number; baseline: boolean },
  earlier: EarlierReview | null = null,
): ExplorationDecision {
  const cause = explorationCause(review);
  const direction = explorationDirection(cause);
  const proposed = direction === 0 ? null : Math.min(EXPLORATION.max, Math.max(EXPLORATION.min, before + direction * EXPLORATION.step));
  const previous: ExplorationDecision['earlier'] =
    direction === 0
      ? null
      : earlier == null || earlier.month !== previousMonth(review.month)
        ? 'missing'
        : (earlier.decisions ?? []).some((decision) => decision.setting === 'exploratory_slots' && decision.after !== decision.before)
          ? 'changed'
          : earlier.exploratoryHitRate && earlier.hitRate && earlier.baseRate && explorationDirection(explorationCause(earlier)) === direction
            ? 'same'
            : 'different';
  let held: ExplorationDecision['held'] = null;
  let after = before;
  if (proposed != null) {
    if (proposed === before) held = direction < 0 ? 'floor' : 'ceiling';
    else if (place.baseline) held = 'baseline';
    else if (previous !== 'same') held = 'waiting';
    else after = proposed;
  }
  return { trigger: 6, setting: 'exploratory_slots', before, after, cause, proposed, held, earlier: previous, review: place.number };
}

/** Whether two balances are the same, to the hundredth. */
export const sameBalance = (a: Balance, b: Balance): boolean => BALANCE_PARTS.every((part) => Math.abs(a[part] - b[part]) < 0.005);

/** Whether a decision changed its setting. */
export const isChange = (decision: Decision): boolean =>
  decision.trigger === 1
    ? !sameBalance(decision.before, decision.after)
    : decision.trigger === 9
      ? decision.refit.length > 0
      : decision.after !== decision.before;

/** The mean lift of a review's picks tests, over the modes whose test ran. */
export function meanLift(modes: readonly ModeCheck[]): number | null {
  const lifts = modes.map((mode) => mode.result?.lift).filter((lift): lift is number => lift != null);
  return lifts.length ? lifts.reduce((sum, lift) => sum + lift, 0) / lifts.length : null;
}

/** What trigger 1 reads besides the review: from the saved reviews, the ratings and the pulse. */
export interface WeightsContext {
  /** Ratings made since the check-ins began, or since the month the weights last changed. */
  newRatings: number;
  /** The latest review before this one, whatever its month. */
  last: Pick<Review, 'month' | 'modes' | 'decisions'> | null;
  /** The satisfaction scores of the two calendar months before, the nearer first. */
  satisfaction: [number | null, number | null];
  search: WeightSearch | null;
}

/**
 * Trigger 1, the weight update (spec, section 4). A search of the balance of
 * the parts starts when there are 25 new ratings since the check-ins began or
 * the weights last changed, when the mean lift of the picks tests is under
 * 0.05 at this check-in and the one before, or when the satisfaction score was
 * under 70 in each of the two months before (this month's pulse is answered
 * after its check-in, so it counts next month).
 *
 * The search (`searchWeights`) keeps every weight within 0.10 of where it is.
 * Its best balance is adopted only if it raises the mean precision at 10 on
 * fresh draws by 0.02 or more, and while different titles shown are within
 * their targets. The check-in after a change judges it: if the mean lift fell
 * below its value before the change, the change is undone; either way that
 * check-in searches nothing. In a baseline month nothing changes: the
 * decision says what the search found.
 */
export function weightsDecision(
  review: Pick<Review, 'modes' | 'coverage'>,
  before: Balance,
  place: { number: number; baseline: boolean },
  context: WeightsContext,
): WeightsDecision {
  const lift = meanLift(review.modes);
  const earlierLift = context.last ? meanLift(context.last.modes) : null;
  const base = { trigger: 1, setting: 'weights', before, newRatings: context.newRatings, lift, earlierLift, satisfaction: context.satisfaction, review: place.number } as const;
  const lastChange = lastWeightsChange(context.last);
  if (lastChange) return { ...base, ...judgeChange(lastChange, lift, before), held: null, search: null };
  const cause = searchCause(context.newRatings, lift, earlierLift, context.satisfaction);
  if (cause === 'none') return { ...base, after: before, cause, held: null, search: null };
  const search = context.search;
  const held = searchHeld(search, before, review.coverage.value, place.baseline);
  return { ...base, after: held == null && search ? search.best : before, cause, held, search };
}

/** The change trigger 1 made at the check-in before, which is judged now; undoing one is not judged again. */
function lastWeightsChange(last: WeightsContext['last']): WeightsDecision | undefined {
  return (last?.decisions ?? []).find((decision): decision is WeightsDecision => decision.trigger === 1 && isChange(decision) && decision.cause !== 'rollback');
}

/** Undo the change if the lift fell below the lift measured with the weights before it; otherwise keep it. */
function judgeChange(change: WeightsDecision, lift: number | null, before: Balance): Pick<WeightsDecision, 'after' | 'cause'> {
  const worse = lift != null && change.lift != null && lift < change.lift;
  return { after: worse ? change.before : before, cause: worse ? 'rollback' : 'kept' };
}

/** Whether both numbers are known and under the limit. */
function bothUnder(a: number | null, b: number | null, limit: number): boolean {
  return a != null && b != null && a < limit && b < limit;
}

/** What starts a search: enough new ratings, a low lift at two check-ins, or low satisfaction two months running. */
function searchCause(newRatings: number, lift: number | null, earlierLift: number | null, [nearer, farther]: WeightsContext['satisfaction']): WeightsDecision['cause'] {
  if (newRatings >= WEIGHT_UPDATE.ratings) return 'ratings';
  if (bothUnder(lift, earlierLift, WEIGHT_UPDATE.lift)) return 'lift';
  if (bothUnder(nearer, farther, WEIGHT_UPDATE.satisfaction)) return 'satisfaction';
  return 'none';
}

/** Why a search changes nothing, checked in this order; null when its best balance is adopted. */
function searchHeld(search: WeightSearch | null, before: Balance, shown: number | null, baseline: boolean): WeightsDecision['held'] {
  if (baseline) return 'baseline';
  if (search == null) return 'no-search';
  if (search.fresh.best - search.fresh.current < WEIGHT_UPDATE.gain - 1e-9 || sameBalance(search.best, before)) return 'small-gain';
  if (shown == null || shown < TARGET.coverage.low || shown > TARGET.coverage.high) return 'coverage';
  return null;
}

/**
 * The drift trigger 9 reads: the picks watched and rated in the month, each
 * with the profile score it was picked at and the calibration in force for its
 * rater, against whether it was liked.
 */
export function calibrationDrift(
  picks: readonly { mode: Mode; profile: number | null; liked: boolean | null }[],
  calibrations: Calibrations,
  predict: (fit: RaterFit, score: number) => number,
): Drift {
  let predicted = 0;
  let liked = 0;
  let n = 0;
  for (const pick of picks) {
    const fit = calibrations[pick.mode];
    if (pick.liked == null || pick.profile == null || !fit) continue;
    predicted += predict(fit, pick.profile);
    liked += pick.liked ? 1 : 0;
    n++;
  }
  return n ? { predicted: predicted / n, actual: liked / n, n } : { predicted: null, actual: null, n: 0 };
}

/**
 * Trigger 9, calibration drift (spec, section 4): when the picks watched and
 * rated in the month were liked more than 15 points more or less often than
 * the calibration predicted, every rater's calibration is fitted again. Apart
 * from that, a rater is fitted the first time a picks test can fit them, and
 * again after 10 new ratings of theirs (the spec's scheduled maintenance).
 *
 * Calibration changes nothing the picks are built with, so it acts in any
 * month, baseline ones too, on one month's numbers.
 */
export function calibrationDecision(
  before: Calibrations,
  place: { number: number },
  measured: { fits: Partial<Record<Rater, Fit>>; ratings: Partial<Record<Rater, number>>; drift: Drift },
): CalibrationDecision {
  const { fits, ratings, drift } = measured;
  const drifted = drift.predicted != null && drift.actual != null && Math.abs(drift.predicted - drift.actual) > CALIBRATION.drift + 1e-9;
  const raters = (['A', 'B', 'US'] as const).filter((rater) => fits[rater]);
  const refit = raters.filter((rater) => {
    const old = before[rater];
    return drifted || !old || (ratings[rater] ?? 0) - old.ratings >= CALIBRATION.refitRatings;
  });
  const after: Calibrations = { ...before };
  for (const rater of refit) after[rater] = { ...fits[rater]!, ratings: ratings[rater] ?? 0 };
  const cause: CalibrationDecision['cause'] = raters.length === 0 ? 'no-data' : refit.length === 0 ? 'none' : drifted ? 'drift' : 'refit';
  return { trigger: 9, setting: 'calibration', before, after, cause, refit, drift, review: place.number };
}

/** Whether any decision changed a setting the picks are built with, so the picks are built again. */
export const changedSettings = (review: Pick<Review, 'decisions'>): boolean =>
  (review.decisions ?? []).some((decision) => [1, 5, 6, 8].includes(decision.trigger) && isChange(decision));

/** Whether the review asks for the candidates to be gathered again: the picks went stale (trigger 8). */
export const asksForPool = (review: Pick<Review, 'decisions'>): boolean =>
  (review.decisions ?? []).some((decision) => decision.trigger === 8 && decision.after < decision.before);

const weight = (value: number) => value.toFixed(2);

/** What the month's variety numbers said, as a clause. */
function causeWords(decision: DiversityDecision, review: Pick<Review, 'coverage' | 'genre'>): string {
  const shown = review.coverage.value ?? 0;
  const genre = review.genre.value ?? 0;
  const genreName = review.genre.genre ?? 'one genre';
  const fewWords = `only ${pct(shown)} of the candidates were shown (target ${pct(TARGET.coverage.low)} or more)`;
  const manyWords = `${pct(shown)} of the candidates were shown (target ${pct(TARGET.coverage.high)} or fewer)`;
  const narrowWords = `${pct(genre)} of what was shown was ${genreName} (target ${pct(TARGET.genre)} or lower)`;
  switch (decision.cause) {
    case 'coverage-low':
      return fewWords;
    case 'genre-high':
      return narrowWords;
    case 'both':
      return `${fewWords}, and ${narrowWords}`;
    case 'coverage-high':
      return manyWords;
    case 'opposed':
      return `${manyWords}, but ${narrowWords}: one calls for less variety and the other for more`;
    case 'in-band':
      return 'different titles shown and the most-shown genre were within their targets';
    case 'no-data':
      return 'no picks were shown in the month';
  }
}

/**
 * Trigger 10, data health (spec, section 4): over 2% of the library's titles
 * without their details, or over 20% of the stored TMDB records past their
 * refresh age, shows a refresh prompt and has the daily refresh fetch those
 * first; once both are within their targets the refresh keeps its usual order.
 *
 * It acts on one month's numbers, in baseline months too: it changes nothing
 * the picks are built with, and fetching what is missing or out of date sooner
 * is what the refresh would do anyway.
 */
export function dataHealthDecision(review: Pick<Review, 'data'>, before: number, place: { number: number }): DataHealthDecision {
  const { complete, fresh } = review.data;
  const unmatched = complete.value != null && complete.value < TARGET.complete;
  const expired = fresh.value != null && fresh.value < TARGET.fresh;
  const cause: DataHealthCause =
    unmatched && expired ? 'both' : unmatched ? 'unmatched' : expired ? 'expired' : complete.value == null && fresh.value == null ? 'no-data' : 'healthy';
  const after = unmatched || expired ? 1 : cause === 'no-data' ? before : 0;
  return { trigger: 10, setting: 'refresh_first', before, after, cause, review: place.number };
}

function dataHealthText(decision: DataHealthDecision, review: Pick<Review, 'data'>): string {
  const label = 'Data health (trigger 10)';
  const { complete, fresh } = review.data;
  const missing = `${pct(1 - (complete.value ?? 1))} of the library's titles have no details (${num(complete.n - complete.hits)} of ${num(complete.n)}; target ${pct(1 - TARGET.complete)} or fewer)`;
  const old = `${pct(1 - (fresh.value ?? 1))} of the stored records are past their refresh age (${num(fresh.n - fresh.hits)} of ${num(fresh.n)}; target ${pct(1 - TARGET.fresh)} or fewer)`;
  const because = decision.cause === 'both' ? `${missing}, and ${old}` : decision.cause === 'unmatched' ? missing : old;
  if (decision.after === 1) {
    return decision.before === 1
      ? `${label}: the refresh still fetches missing and out-of-date details first, because ${because}. Refresh now, on the check-in card or in Settings, starts it at once.`
      : `${label}: the refresh now fetches missing and out-of-date details first, because ${because}. Refresh now, on the check-in card or in Settings, starts it at once.`;
  }
  if (decision.cause === 'no-data') return `${label}: no change, because there are no library titles or stored records to measure yet.`;
  return decision.before === 1
    ? `${label}: the refresh is back to its usual order, because the library's details and the stored records are within their targets.`
    : `${label}: no change, because the library's details and the stored records are within their targets.`;
}

/**
 * Trigger 8, staleness (spec, section 4): when over 70% of the picks shown in
 * a month were neither opened nor reacted to, a title rests after 3 days shown
 * without a reaction instead of 5, and the candidates are gathered again. It
 * goes back to 5 the first month that is no longer so.
 *
 * Like trigger 5 it changes the picks, so it waits out the baseline months and
 * needs two months in a row (the Metrics section, and the owner's decision of
 * 21 December 2026 for trigger 5): the calendar month before must have been
 * stale too, and must not have changed the setting itself.
 */
export function stalenessDecision(
  review: Pick<Review, 'month' | 'stale'>,
  before: number,
  place: { number: number; baseline: boolean },
  earlier: EarlierReview | null = null,
): StalenessDecision {
  const value = review.stale?.value ?? null;
  const cause: StalenessDecision['cause'] = value == null ? 'no-data' : value > TARGET.stale ? 'stale' : 'fresh';
  let after = before;
  let held: StalenessDecision['held'] = null;
  let previous: StalenessDecision['earlier'] = null;
  if (cause === 'stale' && before !== FATIGUE.stale) {
    previous =
      earlier == null || earlier.month !== previousMonth(review.month)
        ? 'missing'
        : (earlier.decisions ?? []).some((decision) => decision.setting === 'fatigue_days' && decision.after !== decision.before)
          ? 'changed'
          : (earlier.stale?.value ?? 0) > TARGET.stale
            ? 'same'
            : 'different';
    if (place.baseline) held = 'baseline';
    else if (previous !== 'same') held = 'waiting';
    else after = FATIGUE.stale;
  } else if (cause === 'fresh' && before !== FATIGUE.start) {
    after = FATIGUE.start;
  }
  return { trigger: 8, setting: 'fatigue_days', before, after, cause, held, earlier: previous, review: place.number };
}

function stalenessText(decision: StalenessDecision, review: Pick<Review, 'stale'>): string {
  const label = 'Picks going stale (trigger 8)';
  const stale = review.stale ?? share(0, 0);
  const numbers = `${pct(stale.value ?? 0)} of the picks shown were not opened or reacted to (${num(stale.hits)} of ${num(stale.n)}; target ${pct(TARGET.stale)} or lower)`;
  const sooner = `a title rests after ${FATIGUE.stale} days shown without a reaction instead of ${FATIGUE.start}, and the candidates are gathered again`;
  if (decision.cause === 'no-data') return `${label}: no change, because no picks were shown in the month.`;
  if (decision.after < decision.before) return `${label}: ${sooner}, because ${numbers}, and the month before too.`;
  if (decision.after > decision.before) return `${label}: a title rests after ${decision.after} days shown without a reaction again, because ${numbers}.`;
  if (decision.cause === 'stale' && decision.before === FATIGUE.stale) return `${label}: a title still rests after ${FATIGUE.stale} days shown without a reaction, because ${numbers}.`;
  if (decision.held === 'baseline') {
    return `${label}: no change, since this is baseline month ${decision.review} of ${BASELINE_MONTHS}. ${capitalise(numbers)}. From the fourth check-in on, two months in a row like this mean ${sooner}.`;
  }
  if (decision.held === 'waiting') {
    return `${label}: no change yet. ${capitalise(numbers)}, but a change needs two months in a row, and ${staleWaitingWords[decision.earlier ?? 'missing']}. If next month's numbers say the same, ${sooner}.`;
  }
  return `${label}: no change, because ${numbers}.`;
}

/**
 * Trigger 11, unlogged history (spec, section 4): when over 20% of the picks
 * shown in a month were marked Seen it, the review offers a sweep of
 * well-known titles from the household's top genres to mark as seen and rate
 * (sweep.ts). One month is enough, in baseline months too: it is an offer,
 * and it changes nothing the picks are built with. At most one a month: each
 * month's review makes its own offer.
 */
export function sweepDecision(review: Pick<Review, 'alreadySeen'>, place: { number: number }): SweepDecision {
  const seen = review.alreadySeen.value;
  const cause: SweepDecision['cause'] = seen == null ? 'no-data' : seen > SWEEP_SEEN ? 'seen-high' : 'fine';
  return { trigger: 11, setting: 'sweep', before: 0, after: cause === 'seen-high' ? 1 : 0, cause, review: place.number };
}

function sweepText(decision: SweepDecision, review: Pick<Review, 'alreadySeen'>): string {
  const label = 'Titles you had seen (trigger 11)';
  const { value, hits, n } = review.alreadySeen;
  const seen = `${pct(value ?? 0)} of the picks shown were ones you had already seen (${num(hits)} of ${num(n)})`;
  if (decision.cause === 'no-data') return `${label}: no sweep, because no picks were shown in the month.`;
  if (decision.after === 1) {
    return `${label}: a sweep is offered, because ${seen}, over ${pct(SWEEP_SEEN)}. Mark what you've seen, on the check-in card, lists well-known titles from your top genres to mark as seen and rate, so the picks leave them out.`;
  }
  return `${label}: no sweep, because ${seen}; one is offered over ${pct(SWEEP_SEEN)}.`;
}

/** Why a first month of two changed nothing yet, as a clause. */
const waitingWords: Record<NonNullable<DiversityDecision['earlier']>, string> = {
  same: '',
  different: 'the month before did not call for the same change',
  missing: 'there is no check-in for the month before',
  changed: 'the month before already changed it, and a change has a month to show its effect',
};

/** What the month's hit rates said, as a clause. */
function explorationWords(decision: ExplorationDecision, review: HitRates): string {
  const explore = review.exploratoryHitRate;
  const slate = review.hitRate;
  const base = review.baseRate;
  const liked = `the exploratory picks watched were liked ${pct(explore.value ?? 0)} of the time (${num(explore.hits)} of ${num(explore.n)})`;
  const closeWords = `${liked}, within ${pct(EXPLORATION_CLOSE).replace('%', '')} points of the ${pct(slate.value ?? 0)} for all picks watched`;
  const lowWords = `${liked}, under half the ${pct(base.value ?? 0)} of all ratings that are liked`;
  switch (decision.cause) {
    case 'close':
      return closeWords;
    case 'low':
      return lowWords;
    case 'opposed':
      return `${closeWords}, but under half the ${pct(base.value ?? 0)} of all ratings that are liked: one calls for more exploratory picks and the other for fewer`;
    case 'between':
      return `${liked}, against ${pct(slate.value ?? 0)} for all picks watched and ${pct(base.value ?? 0)} of all ratings that are liked`;
    case 'no-data':
      return 'no exploratory picks were watched and rated in the month';
  }
}

const slots = (count: number) => `${count} of the 20 picks`;

function explorationText(decision: ExplorationDecision, review: HitRates): string {
  const label = 'Exploratory picks (trigger 6)';
  const because = explorationWords(decision, review);
  const goes = decision.proposed != null ? `${slots(decision.proposed)} exploratory instead of ${decision.before}` : '';
  if (decision.after !== decision.before) {
    return `${label}: ${slots(decision.after)} are exploratory now, instead of ${decision.before}, because ${because}, and the month before too.`;
  }
  if (decision.held === 'baseline' && decision.proposed != null) {
    return `${label}: no change, since this is baseline month ${decision.review} of ${BASELINE_MONTHS}. ${capitalise(because)}. From the fourth check-in on, two months in a row like this make ${goes}.`;
  }
  if (decision.held === 'waiting' && decision.proposed != null) {
    return `${label}: no change yet. ${capitalise(because)}, but a change needs two months in a row, and ${waitingWords[decision.earlier ?? 'missing']}. If next month's numbers say the same, they make ${goes}.`;
  }
  if (decision.held === 'floor') return `${label}: no change. ${capitalise(because)}, but ${EXPLORATION.min} exploratory picks are already the fewest there can be.`;
  if (decision.held === 'ceiling') return `${label}: no change. ${capitalise(because)}, but ${EXPLORATION.max} exploratory picks are already the most there can be.`;
  return `${label}: no change, because ${because}. ${capitalise(slots(decision.before))} stay exploratory.`;
}


/** A balance of the parts in words. */
export const balanceWords = (balance: Balance): string =>
  `content ${balance.content.toFixed(2)}, collaborative ${balance.collaborative.toFixed(2)}, quality ${balance.quality.toFixed(2)}`;

/** What started trigger 1's search, as a clause. */
function weightsCauseWords(decision: WeightsDecision): string {
  const [nearer, farther] = decision.satisfaction;
  switch (decision.cause) {
    case 'ratings':
      return `there are ${num(decision.newRatings)} new ratings since the check-ins began or the balance last changed (a search starts at ${WEIGHT_UPDATE.ratings})`;
    case 'lift':
      return `the picks tests' mean lift was under ${WEIGHT_UPDATE.lift.toFixed(2)} at two check-ins in a row (${signed(decision.earlierLift ?? 0)}, then ${signed(decision.lift ?? 0)})`;
    case 'satisfaction':
      return `the satisfaction score was under ${WEIGHT_UPDATE.satisfaction} two months in a row (${Math.round(farther ?? 0)}, then ${Math.round(nearer ?? 0)})`;
    default:
      return '';
  }
}

function weightsText(decision: WeightsDecision): string {
  const label = 'Balance of the parts (trigger 1)';
  const search = decision.search;
  const found = search
    ? `the best balance within ${(0.1).toFixed(2)} of it, ${balanceWords(search.best)}, scored a precision of ${search.fresh.best.toFixed(2)} on fresh draws, against ${search.fresh.current.toFixed(2)} for the balance in force`
    : '';
  if (decision.cause === 'rollback') {
    return `${label}: back to ${balanceWords(decision.after)}, because the picks tests' mean lift fell to ${signed(decision.lift ?? 0)} after the last check-in's change, from ${signed(decision.earlierLift ?? 0)} before it.`;
  }
  if (decision.cause === 'kept') {
    return decision.lift == null
      ? `${label}: the last check-in's change to ${balanceWords(decision.before)} stays; no picks test ran to judge it by.`
      : `${label}: the last check-in's change to ${balanceWords(decision.before)} stays, because the picks tests' mean lift is ${signed(decision.lift)}, against ${signed(decision.earlierLift ?? 0)} before the change.`;
  }
  if (decision.cause === 'none') {
    const [nearer, farther] = decision.satisfaction;
    const satisfaction = nearer == null || farther == null ? 'not known for both of the two months before' : `${Math.round(farther)}, then ${Math.round(nearer)}`;
    return `${label}: no change, and no search: ${num(decision.newRatings)} new ratings (a search starts at ${WEIGHT_UPDATE.ratings}), a mean lift of ${
      decision.lift == null ? 'none' : signed(decision.lift)
    } (two check-ins in a row under ${WEIGHT_UPDATE.lift.toFixed(2)} start one), and a satisfaction score ${satisfaction} (two months under ${WEIGHT_UPDATE.satisfaction} start one). The balance stays at ${balanceWords(decision.before)}.`;
  }
  const because = weightsCauseWords(decision);
  if (isChange(decision)) {
    return `${label}: the balance went from ${balanceWords(decision.before)} to ${balanceWords(decision.after)}, because ${because}, and ${found}. The next check-in undoes it if the picks tests' mean lift falls below ${signed(decision.lift ?? 0)}.`;
  }
  switch (decision.held) {
    case 'baseline':
      return `${label}: no change, since this is baseline month ${decision.review} of ${BASELINE_MONTHS}. ${capitalise(because)}${search ? `, and ${found}` : ''}. From the fourth check-in on, a balance that scores ${WEIGHT_UPDATE.gain.toFixed(2)} higher is adopted.`;
    case 'no-search':
      return `${label}: no change. ${capitalise(because)}, but no picks test ran to search on.`;
    case 'small-gain':
      return `${label}: no change. ${capitalise(because)}, so the balance was searched, and ${found}; a change needs ${WEIGHT_UPDATE.gain.toFixed(2)} higher.`;
    case 'coverage':
      return `${label}: no change. ${capitalise(because)}, and ${found}, but different titles shown were outside their targets, and a change waits until they are within them.`;
    default:
      return `${label}: no change. The balance stays at ${balanceWords(decision.before)}.`;
  }
}

const raterName = (rater: Rater, names: Profiles) => (rater === 'US' ? 'Together' : names[rater]);

/** Names in a list: "Sam", "Sam and Alex", "Sam, Alex and Together". */
const listed = (items: string[]) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

function calibrationText(decision: CalibrationDecision, names: Profiles): string {
  const label = 'Score calibration (trigger 9)';
  const { predicted, actual, n } = decision.drift;
  const measured =
    predicted == null || actual == null
      ? ''
      : `the picks watched and rated were expected to be liked ${pct(predicted)} of the time and ${pct(actual)} were (${plural(n, 'pick')})`;
  const who = listed(decision.refit.map((rater) => raterName(rater, names)));
  const fitted = decision.refit
    .map((rater) => `${raterName(rater, names)} ${pct(decision.after[rater]!.liked)} liked of ${num(decision.after[rater]!.n)}`)
    .join(', ');
  switch (decision.cause) {
    case 'drift':
      return `${label}: refitted for ${who}, because ${measured}, more than ${Math.round(CALIBRATION.drift * 100)} points apart. Fitted on the picks tests' hidden titles: ${fitted}.`;
    case 'refit':
      return `${label}: fitted for ${who}, a first fit or ${CALIBRATION.refitRatings} or more new ratings since the last, on the picks tests' hidden titles: ${fitted}.${
        measured ? ` ${capitalise(measured)}, within ${Math.round(CALIBRATION.drift * 100)} points.` : ''
      }`;
    case 'none':
      return `${label}: no refit. Nobody has ${CALIBRATION.refitRatings} new ratings since their last fit${
        measured ? `, and ${measured}, within ${Math.round(CALIBRATION.drift * 100)} points` : ''
      }.`;
    case 'no-data':
      return `${label}: no fit, because no picks test ran to fit it on.`;
  }
}

const staleWaitingWords: Record<NonNullable<StalenessDecision['earlier']>, string> = {
  ...waitingWords,
  different: 'the picks were not stale the month before',
};

/** A decision in plain words, for the check-in and its copied results. */
export function decisionText(
  decision: Decision,
  review: Pick<Review, 'coverage' | 'genre' | 'data' | 'alreadySeen' | 'stale' | 'hitRate' | 'exploratoryHitRate' | 'baseRate'>,
  names: Profiles = { A: 'A', B: 'B' },
): string {
  if (decision.trigger === 1) return weightsText(decision);
  if (decision.trigger === 9) return calibrationText(decision, names);
  if (decision.trigger === 6) return explorationText(decision, review);
  if (decision.trigger === 8) return stalenessText(decision, review);
  if (decision.trigger === 10) return dataHealthText(decision, review);
  if (decision.trigger === 11) return sweepText(decision, review);
  return diversityText(decision, review);
}

function diversityText(decision: DiversityDecision, review: Pick<Review, 'coverage' | 'genre'>): string {
  const label = 'Variety of the picks (trigger 5)';
  const because = causeWords(decision, review);
  const lower = decision.proposed != null && decision.proposed < decision.before;
  const effect = lower ? 'Lower means more variety.' : 'Higher means picks closer to your taste.';
  const goes = decision.proposed != null ? `the relevance weight from ${weight(decision.before)} to ${weight(decision.proposed)}` : '';
  if (decision.after !== decision.before) {
    // Decisions made before the two-months rule have no `earlier`.
    const pair = decision.earlier === 'same' ? `, and the month before called for ${lower ? 'more' : 'less'} variety too` : '';
    return `${label}: the relevance weight went from ${weight(decision.before)} to ${weight(decision.after)}, because ${because}${pair}. ${effect}`;
  }
  if (decision.held === 'baseline' && decision.proposed != null) {
    return decision.earlier === undefined
      ? `${label}: no change, since this is baseline month ${decision.review} of ${BASELINE_MONTHS}. Outside one, the relevance weight would go from ${weight(decision.before)} to ${weight(decision.proposed)}, because ${because}.`
      : `${label}: no change, since this is baseline month ${decision.review} of ${BASELINE_MONTHS}. ${capitalise(because)}. From the fourth check-in on, two months in a row like this take ${goes}.`;
  }
  if (decision.held === 'waiting' && decision.proposed != null) {
    return `${label}: no change yet. ${capitalise(because)}, but a change needs two months in a row, and ${waitingWords[decision.earlier ?? 'missing']}. If next month's numbers say the same, they take ${goes}.`;
  }
  if (decision.held === 'floor') return `${label}: no change. ${capitalise(because)}, but the relevance weight is already at its lowest, ${weight(RELEVANCE.min)}.`;
  if (decision.held === 'ceiling') return `${label}: no change. ${capitalise(because)}, but the relevance weight is already at its highest, ${weight(RELEVANCE.max)}.`;
  return `${label}: no change, because ${because}. The relevance weight stays at ${weight(decision.before)}.`;
}

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The review's decisions as lines, for Changes made; a review made before the app could adjust itself says so. */
export function decisionLines(
  review: Pick<Review, 'coverage' | 'genre' | 'data' | 'alreadySeen' | 'stale' | 'hitRate' | 'exploratoryHitRate' | 'baseRate' | 'decisions'>,
  names: Profiles = { A: 'A', B: 'B' },
): string[] {
  if (!review.decisions) return ['None recorded. This check-in was made before the app could adjust itself: run it again to see what it calls for.'];
  if (review.decisions.length === 0) return ['None.'];
  return review.decisions.map((decision) => decisionText(decision, review, names));
}

/**
 * What the review changed, in a few words for the card on For you, or null when
 * nothing changed. Data health that needs a refresh says so for as long as it does.
 */
export function changeSummary(review: Pick<Review, 'decisions'>): string | null {
  const words = (review.decisions ?? []).flatMap((decision): string[] => {
    if (decision.trigger === 10) {
      if (decision.after === 1) return ["Some titles' details are missing or out of date, so the refresh fetches them first."];
      return decision.before === 1 ? ["The titles' details are back within their targets, so the refresh keeps its usual order."] : [];
    }
    if (decision.trigger === 1) {
      if (!isChange(decision)) return [];
      return decision.cause === 'rollback'
        ? [`The last change to the balance of the parts made the picks tests worse, so it was undone: ${balanceWords(decision.after)}.`]
        : [`The balance of the parts changed, to ${balanceWords(decision.after)}: it scored higher on the picks tests.`];
    }
    if (decision.trigger === 6) {
      if (decision.after === decision.before) return [];
      return decision.after > decision.before
        ? [`Exploratory picks were liked nearly as often as the rest: ${slots(decision.after)} are exploratory now, instead of ${decision.before}.`]
        : [`Few exploratory picks were liked: ${slots(decision.after)} are exploratory now, instead of ${decision.before}.`];
    }
    if (decision.trigger === 8) {
      if (decision.after === decision.before) return [];
      return decision.after < decision.before
        ? ['The picks were going stale: titles shown without a reaction now rest sooner, and new candidates are gathered.']
        : [`The picks are being reacted to again: titles shown without a reaction rest after ${decision.after} days again.`];
    }
    // A refit changes nothing you would see in the picks.
    if (decision.trigger === 9) return [];
    if (decision.trigger === 11) return decision.after === 1 ? ["Many picks were titles you had already seen: mark what else you've seen, so the picks leave those out."] : [];
    if (decision.after === decision.before) return [];
    const more = decision.after < decision.before;
    return [
      `${more ? 'The picks will vary more' : 'The picks will follow your taste more closely'}: the relevance weight went from ${weight(decision.before)} to ${weight(decision.after)}.`,
    ];
  });
  return words.length ? words.join(' ') : null;
}

/** Whether the review offers a sweep of titles you may have seen (trigger 11). */
export const offersSweep = (review: Pick<Review, 'decisions'>): boolean =>
  (review.decisions ?? []).some((decision) => decision.trigger === 11 && decision.after === 1);

/** Whether the review asks for a refresh (trigger 10), for the button on the check-in card. */
export const asksForRefresh = (review: Pick<Review, 'decisions'>): boolean =>
  (review.decisions ?? []).some((decision) => decision.trigger === 10 && decision.after === 1);

// ------------------------------------------------------------------ backup

/** How old a backup may be before the app says so: the same 30 days as the Library's notice. */
export const BACKUP_MAX_DAYS = 30;

/** The backup reminder for the check-in: when the last backup was made, and whether it is overdue. */
export function backupReminder(last: number | null, now: number): { text: string; overdue: boolean } {
  if (last == null || !(last > 0)) return { text: 'This phone has no backup yet.', overdue: true };
  const days = Math.max(0, Math.floor((now - last) / 86_400_000));
  const when = days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
  return { text: `Last backup: ${when}.`, overdue: days > BACKUP_MAX_DAYS };
}
