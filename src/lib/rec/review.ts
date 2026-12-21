// The monthly review job (spec, section 4): on the first launch of a month it
// looks back at the month just ended, runs the backtest for each mode, works out
// the month's other numbers from the slates and signals logged in it (checkin.ts)
// and saves the result in household.db. Then the triggers decide what the
// numbers call for, and a change they make is saved with it, in model_state
// (modelstate.ts). It needs no network.

import type { Query } from '../continue';
import { batch, exec, type Statement } from '../db';
import { isStale, tmdbMaxAgeDays } from '../gateway/policy';
import { changed } from '../state.svelte';
import type { TmdbTitle } from '../types';
import { backtestMode, balanceOf, searchWeights, type ModeBacktest, type WeightSearch } from './backtest';
import { calibrated, fitCalibration, profileScore, type Fit } from './calibration';
import {
  baseRate,
  baselineOf,
  calibrationDecision,
  calibrationDrift,
  coverage,
  dataHealthDecision,
  diversityDecision,
  EXPLORATION,
  explorationDecision,
  FATIGUE,
  stalenessDecision,
  sweepDecision,
  genreConcentration,
  meanPulse,
  modeCheck,
  monthBounds,
  monthKey,
  pickRates,
  previousMonth,
  REVIEW_VERSION,
  reviewDue,
  satisfaction,
  seedFor,
  share,
  weightsDecision,
  NO_PULSES,
  type Decision,
  type ModeCheck,
  type PickOutcome,
  type Pulses,
  type Review,
} from './checkin';
import { loadRecInput } from './data';
import { activeWeights, createContext } from './engine';
import { calibrationsBefore, changedLater, decisionStatements, relevanceBefore, settingBefore, WEIGHT_SETTINGS, weightsBefore } from './modelstate';
import { explicitRating, referencePoints } from './profile';
import { MODES, type Arm, type Mode, type RecInput } from './types';
import type { Rater } from '../types';

/** Gives the page a turn between the steps of a long job. */
const yieldToUi = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const parse = <T>(text: string, fallback: T): T => {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
};

/** What a month logged, as rows. */
export interface MonthRows {
  shown: { key: string }[];
  pool: number;
  impressions: { key: string }[];
  /** Distinct picks shown (a mode and a title), and those marked Seen it. */
  shownPicks: number;
  seenPicks: number;
  /** Picks shown (mode and title) that were opened or reacted to in the month. */
  touchedPicks: number;
  /** Picks logged in the month, each with the profile score it was shown at, if its slate is still kept. */
  picks: { mode: Mode; id: string | null; arm: Arm | null; profile: number | null }[];
}

/** Whether anything was logged in a month: slates built, or reactions and impressions. */
export async function monthHasActivity(month: string, query: Query = exec): Promise<boolean> {
  const { from, to } = monthBounds(month);
  const [row] = await query<{ n: number }>(
    `SELECT (SELECT COUNT(*) FROM slate WHERE created_at >= ? AND created_at < ?)
          + (SELECT COUNT(*) FROM signal WHERE at >= ? AND at < ?) AS n`,
    [from, to, from, to],
  );
  return (row?.n ?? 0) > 0;
}

export async function loadMonth(month: string, query: Query = exec): Promise<MonthRows> {
  const { from, to } = monthBounds(month);
  const [shown, pool, impressions, [shownPicks], [seenPicks], picks, [touchedPicks]] = await Promise.all([
    query<{ key: string }>(
      `SELECT i.title_key AS key FROM slate_item i JOIN slate s ON s.id = i.slate_id
        WHERE s.created_at >= ? AND s.created_at < ? AND i.reserve = 0`,
      [from, to],
    ),
    query<{ candidates: number | null }>(
      `SELECT json_extract(stats, '$.candidates') AS candidates FROM slate
        WHERE created_at >= ? AND created_at < ? ORDER BY created_at DESC LIMIT 1`,
      [from, to],
    ),
    query<{ key: string }>(`SELECT title_key AS key FROM signal WHERE type = 'impression' AND title_key IS NOT NULL AND at >= ? AND at < ?`, [from, to]),
    query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM (SELECT DISTINCT mode, title_key FROM signal WHERE type = 'impression' AND title_key IS NOT NULL AND at >= ? AND at < ?)`,
      [from, to],
    ),
    query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM (SELECT DISTINCT mode, title_key FROM signal WHERE type = 'seen' AND title_key IS NOT NULL AND at >= ? AND at < ?)`,
      [from, to],
    ),
    query<{ mode: Mode; id: string | null; arm: Arm | null; evidence: string | null }>(
      `SELECT s.mode, s.title_id AS id, s.arm,
              (SELECT i.evidence FROM slate_item i WHERE i.slate_id = s.slate_id AND i.title_key = s.title_key) AS evidence
         FROM signal s WHERE s.type = 'pick' AND s.at >= ? AND s.at < ?`,
      [from, to],
    ),
    query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM (SELECT DISTINCT i.mode, i.title_key FROM signal i
        WHERE i.type = 'impression' AND i.title_key IS NOT NULL AND i.at >= ? AND i.at < ?
          AND EXISTS (SELECT 1 FROM signal o WHERE o.mode = i.mode AND o.title_key = i.title_key AND o.type <> 'impression' AND o.at >= ? AND o.at < ?))`,
      [from, to, from, to],
    ),
  ]);
  return {
    shown,
    pool: pool[0]?.candidates ?? 0,
    impressions,
    shownPicks: shownPicks?.n ?? 0,
    seenPicks: seenPicks?.n ?? 0,
    picks: picks.map(({ evidence, ...pick }) => ({ ...pick, profile: profileScore(evidence) })),
    touchedPicks: touchedPicks?.n ?? 0,
  };
}

/** The label of a title's primary genre (the first TMDB lists), or null when its record is not cached. */
export function primaryGenre(input: RecInput, key: string): string | null {
  const feature = input.features.get(key);
  const token = feature?.genres[0];
  if (!feature || !token) return null;
  return feature.labels[feature.tokens.indexOf(token)] ?? null;
}

/** Whether a watch credited to a pick has a rating that counts for its mode, and whether that rating is liked. */
export function outcomes(input: RecInput, picks: readonly Omit<MonthRows['picks'][number], 'profile'>[]): PickOutcome[] {
  const points = Object.fromEntries(
    MODES.map((mode) => [mode, referencePoints(input.library.map((title) => explicitRating(title, mode)?.score).filter((score): score is number => score != null))]),
  ) as Record<Mode, ReturnType<typeof referencePoints>>;
  const byId = new Map(input.library.map((title) => [title.id, title]));
  return picks.map((pick): PickOutcome => {
    const title = pick.id ? byId.get(pick.id) : undefined;
    if (!title) return { arm: pick.arm, liked: null, score: null };
    const rating = explicitRating(title, pick.mode);
    if (rating) return { arm: pick.arm, liked: rating.score >= points[pick.mode].liked, score: rating.score };
    // Together, rated separately: it counts as liked only if both liked it.
    const a = title.ratings.A?.score;
    const b = title.ratings.B?.score;
    if (pick.mode === 'US' && a != null && b != null) return { arm: pick.arm, liked: a >= points.A.liked && b >= points.B.liked, score: (a + b) / 2 };
    return { arm: pick.arm, liked: null, score: null };
  });
}

/** The library's titles that have their TMDB details cached, and the cached TMDB records still inside their refresh age. */
export async function dataHealth(now: number, query: Query = exec): Promise<Review['data']> {
  const [[titles], [complete], records] = await Promise.all([
    query<{ n: number }>('SELECT COUNT(*) AS n FROM title'),
    query<{ n: number }>(`SELECT COUNT(*) AS n FROM title t JOIN cache.tmdb_title c ON c.key = t.kind || ':' || t.tmdb_id`),
    query<{ fetched_at: number; kind: string | null; status: string | null; first_air_date: string | null; year: number | null }>(
      `SELECT fetched_at, json_extract(data, '$.kind') AS kind, json_extract(data, '$.status') AS status,
              json_extract(data, '$.firstAirDate') AS first_air_date, json_extract(data, '$.year') AS year
         FROM cache.tmdb_title`,
    ),
  ]);
  const fresh = records.filter(
    (row) =>
      !isStale(
        row.fetched_at,
        tmdbMaxAgeDays({ kind: row.kind, status: row.status ?? '', firstAirDate: row.first_air_date, year: row.year } as unknown as TmdbTitle, now),
        now,
      ),
  ).length;
  return { complete: share(complete?.n ?? 0, titles?.n ?? 0), fresh: share(fresh, records.length) };
}

export interface ReviewOptions {
  /** Called as each step finishes, for a progress line. */
  onStep?: (text: string) => void;
}

/**
 * Reviews a month: the backtest for each mode, and the month's numbers. Saves
 * it, replacing an earlier review of the month, with what the triggers decided
 * (`decide`).
 */
export async function runReview(month: string, now: number = Date.now(), options: ReviewOptions = {}): Promise<Review> {
  const step = options.onStep ?? (() => undefined);
  step('Loading what the month logged…');
  // The picks tests use the weights in force before the month, as its decisions do, so a month run again tests the same.
  const input = { ...(await loadRecInput(now)), weights: await weightsBefore(month) };
  const rows = await loadMonth(month);
  await yieldToUi();
  const context = createContext(input);
  const modes: ModeCheck[] = [];
  const backtests: ModeBacktest[] = [];
  for (const mode of MODES) {
    step(`Testing the picks for ${mode === 'US' ? 'Together' : mode === 'A' ? input.names.A : input.names.B}…`);
    const backtest = backtestMode(context, mode, seedFor(month));
    backtests.push(backtest);
    modes.push(modeCheck(backtest));
    await yieldToUi();
  }
  const watched = outcomes(input, rows.picks);
  const picks = pickRates(watched);
  const scores = (rater: 'A' | 'B' | 'US') => input.library.map((title) => title.ratings[rater]?.score).filter((score): score is number => score != null);
  const review: Review = {
    version: REVIEW_VERSION,
    month,
    at: now,
    modes,
    coverage: coverage(rows.shown.map((row) => row.key), rows.pool),
    genre: genreConcentration(rows.impressions.map((row) => primaryGenre(input, row.key))),
    hitRate: picks.hitRate,
    exploratoryHitRate: picks.exploratoryHitRate,
    baseRate: baseRate({ A: scores('A'), B: scores('B'), US: scores('US') }),
    alreadySeen: share(rows.seenPicks, rows.shownPicks),
    stale: share(rows.shownPicks - rows.touchedPicks, rows.shownPicks),
    meanRating: picks.meanRating,
    data: await dataHealth(now),
  };
  const { decisions, changes } = await decide(review, now, exec, {
    search: searchWeights(backtests, input.weights),
    fits: Object.fromEntries(backtests.map((backtest) => [backtest.mode, fitCalibration(backtest.calibration)]).filter(([, fit]) => fit)),
    picks: rows.picks.map((pick, index) => ({ mode: pick.mode, profile: pick.profile, liked: watched[index].liked })),
  });
  review.decisions = decisions;
  await batch([
    {
      sql: `INSERT INTO cqi_review (month, created_at, metrics) VALUES (?, ?, ?)
            ON CONFLICT (month) DO UPDATE SET created_at = excluded.created_at, metrics = excluded.metrics`,
      bind: [month, now, JSON.stringify(review)],
    },
    ...changes,
  ]);
  changed();
  return review;
}

/**
 * What the triggers decide for a review, and the statements that save the
 * change. It starts from the settings as they were before the month, so a month
 * run again decides the same way and moves nothing twice. Once a later month
 * has changed a setting, a month run again keeps the decisions it made then.
 */
/** What the review measured for the triggers besides its numbers: the weight search, the calibration fits, and the month's picks. */
export interface Measured {
  search?: WeightSearch | null;
  fits?: Partial<Record<Rater, Fit>>;
  picks?: { mode: Mode; profile: number | null; liked: boolean | null }[];
}

export async function decide(review: Review, now: number, query: Query = exec, measured: Measured = {}): Promise<{ decisions: Decision[]; changes: Statement[] }> {
  const month = review.month;
  const reviews = await loadReviews(query);
  if (await changedLater(month, query)) {
    return { decisions: reviews.find((saved) => saved.month === month)?.decisions ?? [], changes: [] };
  }
  const place = baselineOf(await reviewedMonths(query), month);
  // Triggers 5, 6 and 8 need two months in a row: they read the review of the month before.
  const earlier = reviews.find((saved) => saved.month === previousMonth(month)) ?? null;
  const last = reviews.find((saved) => saved.month < month) ?? null;
  const weights = {
    newRatings: await ratingsSince(month, query),
    last,
    satisfaction: await satisfactionBefore(month, reviews, query),
    search: measured.search ?? null,
  };
  const calibrations = await calibrationsBefore(month, query);
  const decisions: Decision[] = [
    weightsDecision(review, balanceOf(activeWeights(await weightsBefore(month, query))), place, weights),
    diversityDecision(review, await relevanceBefore(month, query), place, earlier),
    explorationDecision(review, await settingBefore('exploratory_slots', month, EXPLORATION.start, query), place, earlier),
    stalenessDecision(review, await settingBefore('fatigue_days', month, FATIGUE.start, query), place, earlier),
    calibrationDecision(calibrations, place, {
      fits: measured.fits ?? {},
      ratings: await ratingCounts(month, query),
      drift: calibrationDrift(measured.picks ?? [], calibrations, calibrated),
    }),
    dataHealthDecision(review, await settingBefore('refresh_first', month, 0, query), place),
    sweepDecision(review, place),
  ];
  return { decisions, changes: decisionStatements(month, decisions, now) };
}

/**
 * Ratings made since the check-ins began (the first month reviewed), or since
 * the end of the month the weights last changed, up to the end of the month
 * reviewed: what trigger 1's 25 new ratings counts.
 */
export async function ratingsSince(month: string, query: Query = exec): Promise<number> {
  const [[change], [first]] = await Promise.all([
    query<{ month: string | null }>('SELECT MAX(month) AS month FROM model_state WHERE setting = ? AND month < ?', [WEIGHT_SETTINGS.content, month]),
    query<{ month: string | null }>('SELECT MIN(month) AS month FROM cqi_review'),
  ]);
  const start = change?.month ? monthBounds(change.month).to : monthBounds(first?.month && first.month < month ? first.month : month).from;
  const [row] = await query<{ n: number }>('SELECT COUNT(*) AS n FROM rating WHERE rated_at >= ? AND rated_at < ?', [start, monthBounds(month).to]);
  return row?.n ?? 0;
}

/**
 * Each rater's ratings made by the end of a month, for the calibration's refit
 * after 10 new ones. They are counted as the profiles count them
 * (`explicitRating`): a person's are the titles they rated, or else rated
 * together; Together's are the agreed ratings.
 */
export async function ratingCounts(month: string, query: Query = exec): Promise<Partial<Record<Rater, number>>> {
  const to = monthBounds(month).to;
  const rows = await query<{ rater: Rater; n: number }>(
    `SELECT 'A' AS rater, COUNT(DISTINCT title_id) AS n FROM rating WHERE rater IN ('A', 'US') AND rated_at < ?
     UNION ALL SELECT 'B', COUNT(DISTINCT title_id) FROM rating WHERE rater IN ('B', 'US') AND rated_at < ?
     UNION ALL SELECT 'US', COUNT(*) FROM rating WHERE rater = 'US' AND rated_at < ?`,
    [to, to, to],
  );
  return Object.fromEntries(rows.filter((row) => row.n > 0).map((row) => [row.rater, row.n]));
}

/** The satisfaction scores of the two calendar months before a month, the nearer first: each month's review and pulse answers. */
export async function satisfactionBefore(month: string, reviews: readonly Review[], query: Query = exec): Promise<[number | null, number | null]> {
  const nearer = previousMonth(month);
  const farther = previousMonth(nearer);
  const rows = await query<{ month: string; profile_id: 'A' | 'B'; score: number }>('SELECT month, profile_id, score FROM pulse WHERE month IN (?, ?)', [nearer, farther]);
  const score = (key: string) => {
    const pulses: Pulses = { ...NO_PULSES };
    for (const row of rows) if (row.month === key && (row.profile_id === 'A' || row.profile_id === 'B')) pulses[row.profile_id] = row.score;
    const saved = reviews.find((review) => review.month === key);
    return saved ? satisfaction(saved.meanRating.value, meanPulse(pulses).value) : null;
  };
  return [score(nearer), score(farther)];
}

/** Every saved review, the latest month first. */
export async function loadReviews(query: Query = exec): Promise<Review[]> {
  const rows = await query<{ metrics: string }>('SELECT metrics FROM cqi_review ORDER BY month DESC');
  return rows.map((row) => parse<Review | null>(row.metrics, null)).filter((review): review is Review => review != null && review.version === REVIEW_VERSION);
}

export async function reviewedMonths(query: Query = exec): Promise<string[]> {
  return (await query<{ month: string }>('SELECT month FROM cqi_review')).map((row) => row.month);
}

/** How many reviews there have been up to a month, and whether it is a baseline month. */
export async function baselineFor(month: string): Promise<{ number: number; baseline: boolean }> {
  return baselineOf(await reviewedMonths(), month);
}

let running: Promise<Review | null> | undefined;

/**
 * The first launch on or after the 1st reviews the month before, once. A month in
 * which nothing was logged is not reviewed. Resolves to the review, or null.
 */
export function reviewIfDue(now: Date = new Date(), options: ReviewOptions = {}): Promise<Review | null> {
  running ??= (async () => {
    const month = reviewDue(now, await reviewedMonths());
    if (!month || !(await monthHasActivity(month))) return null;
    return runReview(month, now.getTime(), options);
  })().finally(() => (running = undefined));
  return running;
}

export { monthKey, previousMonth };
