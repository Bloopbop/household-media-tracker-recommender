// The monthly check-in's numbers, on hand-written values.

import { describe, expect, it } from 'vitest';
import type { Balance, ModeBacktest } from './backtest';
import {
  backupReminder,
  baselineOf,
  baseRate,
  cardMonth,
  changedSettings,
  changeSummary,
  asksForRefresh,
  coverage,
  dataHealthDecision,
  decisionLines,
  decisionText,
  diversityDecision,
  genreConcentration,
  lines,
  meanPulse,
  modeCheck,
  monthBounds,
  monthKey,
  monthName,
  NO_PULSES,
  pickRates,
  previousMonth,
  RELEVANCE,
  resultsText,
  REVIEW_VERSION,
  reviewDue,
  satisfaction,
  seedFor,
  share,
  standings,
  standingWords,
  sweepDecision,
  offersSweep,
  asksForPool,
  EXPLORATION,
  explorationDecision,
  meanLift,
  weightsDecision,
  calibrationDecision,
  calibrationDrift,
  isChange,
  type WeightsContext,
  type WeightsDecision,
  FATIGUE,
  stalenessDecision,
  type Decision,
  type EarlierReview,
  type Review,
} from './checkin';
import { monthSeed } from './random';

const names = { A: 'Alex', B: 'Sam' };

describe('months', () => {
  it('names a month, the one before it, and where it starts and ends', () => {
    expect(monthKey(new Date(2026, 11, 1))).toBe('2026-12');
    expect(previousMonth('2026-12')).toBe('2026-11');
    expect(previousMonth('2026-01')).toBe('2025-12');
    expect(monthBounds('2026-11')).toEqual({ from: new Date(2026, 10, 1).getTime(), to: new Date(2026, 11, 1).getTime() });
    expect(monthBounds('2026-12').to).toBe(new Date(2027, 0, 1).getTime());
  });

  it('seeds a month’s draws as the Recommendation check does', () => {
    expect(seedFor('2026-11')).toBe(202611);
    expect(seedFor('2026-11')).toBe(monthSeed(new Date(2026, 10, 15)));
  });
});

describe('when a review is due', () => {
  it('reviews the month just ended on the first launch of a month, once', () => {
    expect(reviewDue(new Date(2026, 11, 1, 8), [])).toBe('2026-11');
    expect(reviewDue(new Date(2026, 11, 20), [])).toBe('2026-11');
    expect(reviewDue(new Date(2026, 11, 20), ['2026-11'])).toBeNull();
    expect(reviewDue(new Date(2026, 10, 30), [])).toBe('2026-10');
  });

  it('skips a month the phone was not opened in', () => {
    expect(reviewDue(new Date(2027, 0, 3), ['2026-11'])).toBe('2026-12');
    expect(reviewDue(new Date(2027, 1, 2), ['2026-11'])).toBe('2027-01');
  });

  it('counts the first three reviews as baseline months', () => {
    expect(baselineOf([], '2026-11')).toEqual({ number: 1, baseline: true });
    expect(baselineOf(['2026-11', '2026-12'], '2027-01')).toEqual({ number: 3, baseline: true });
    expect(baselineOf(['2026-11', '2026-12', '2027-01'], '2027-02')).toEqual({ number: 4, baseline: false });
    // Looking back at an older review keeps its own place.
    expect(baselineOf(['2026-11', '2026-12', '2027-01', '2027-02'], '2026-12')).toEqual({ number: 2, baseline: true });
  });
});

function backtest(extra: Partial<ModeBacktest> = {}): ModeBacktest {
  const measure = (precision: number, recall: number) => ({ precision, recall, auc: 0.6 });
  return {
    mode: 'A',
    rated: 60,
    testSize: 12,
    relevant: 4,
    likedPoint: 9,
    draws: 10,
    neutral: {
      candidates: 212,
      chance: 0.05,
      chanceRecall: 0.06,
      measures: { model: measure(0.31, 0.5), baseline: measure(0.19, 0.3), content: measure(0.2, 0.3), collaborative: measure(0.1, 0.2) },
    },
    lift: 0.12,
    tuned: { weights: { content: 0.5, collaborative: 0.25, quality: 0.2, partner: 0.05 }, train: 0.3, fresh: 0.32, freshBaseline: 0.2, freshLift: 0.12 },
    search: null,
    calibration: [],
    within: null,
    pool: null,
    groups: null,
    neutralAvailable: 300,
    ...extra,
  };
}

describe('the backtest for a mode', () => {
  it('keeps the precision of both rankings, the lift and the recall, with the size of the test', () => {
    const check = modeCheck(backtest());
    expect(check).toMatchObject({ mode: 'A', rated: 60, testSize: 12, draws: 10, why: '' });
    expect(check.result?.precision).toBeCloseTo(0.31);
    expect(check.result?.baseline).toBeCloseTo(0.19);
    expect(check.result?.lift).toBeCloseTo(0.12);
    expect(check.result?.recall).toBeCloseTo(0.5);
    expect(check.tuned?.freshLift).toBeCloseTo(0.12);
  });

  it('keeps what a random order of the same list would score, for precision and for recall', () => {
    const check = modeCheck(backtest());
    expect(check.result?.chance).toBeCloseTo(0.05);
    expect(check.result?.chanceRecall).toBeCloseTo(0.06);
  });

  it('says why there is no result instead of reporting noise', () => {
    expect(modeCheck(backtest({ neutral: null, rated: 10, tuned: null })).why).toBe('Fewer than 25 rated titles with details (10).');
    expect(modeCheck(backtest({ neutral: null, neutralAvailable: 12, tuned: null })).why).toBe('Fewer than 50 taste-neutral candidates (12).');
    expect(modeCheck(backtest({ neutral: null, tuned: null })).result).toBeNull();
  });
});

describe('the month’s other numbers', () => {
  it('counts distinct titles shown over the candidates they were picked from', () => {
    expect(coverage(['a', 'b', 'a', 'c'], 12)).toEqual({ value: 0.25, shown: 3, pool: 12 });
    expect(coverage([], 12)).toEqual({ value: 0, shown: 0, pool: 12 });
    expect(coverage(['a'], 0).value).toBeNull();
  });

  it('finds the most-shown genre’s share of impressions, ignoring titles whose genre is not known', () => {
    expect(genreConcentration(['Drama', 'Drama', 'Comedy', null, 'Drama'])).toEqual({ value: 0.75, impressions: 4, genre: 'Drama' });
    expect(genreConcentration(['Drama', 'Comedy']).genre).toBe('Comedy');
    expect(genreConcentration([null, null])).toEqual({ value: null, impressions: 0, genre: null });
    expect(genreConcentration([])).toEqual({ value: null, impressions: 0, genre: null });
  });

  it('works out the hit rates of the picks that were watched and rated, and their mean rating', () => {
    const rates = pickRates([
      { arm: 'model', liked: true, score: 9 },
      { arm: 'reviews', liked: false, score: 7 },
      { arm: 'explore', liked: true, score: 9.5 },
      { arm: 'explore', liked: false, score: 6 },
      { arm: 'model', liked: null, score: null },
    ]);
    expect(rates.hitRate).toEqual({ value: 0.5, hits: 2, n: 4 });
    expect(rates.exploratoryHitRate).toEqual({ value: 0.5, hits: 1, n: 2 });
    expect(rates.meanRating.n).toBe(4);
    expect(rates.meanRating.value).toBeCloseTo(7.875);
    expect(pickRates([]).hitRate.value).toBeNull();
    expect(pickRates([{ arm: 'model', liked: null, score: null }]).meanRating).toEqual({ value: null, n: 0 });
  });

  it('works out the share of all ratings that are liked, each rater against their own liked point', () => {
    const a = [10, 9, 8, 8, 7, 7, 6, 6, 5, 5]; // liked from 8.5: two of ten
    const b = [5, 5, 5, 5];
    expect(baseRate({ A: a, B: b })).toEqual({ value: 2 / 14, hits: 2, n: 14 });
    expect(baseRate({}).value).toBeNull();
    expect(baseRate({ A: [], B: [] }).n).toBe(0);
  });

  it('makes a share of two counts', () => {
    expect(share(3, 12)).toEqual({ value: 0.25, hits: 3, n: 12 });
    expect(share(0, 0)).toEqual({ value: null, hits: 0, n: 0 });
  });
});

function review(extra: Partial<Review> = {}): Review {
  return {
    version: REVIEW_VERSION,
    month: '2026-11',
    at: 1_764_000_000_000,
    modes: [
      modeCheck(backtest({ mode: 'A' })),
      modeCheck(backtest({ mode: 'B', neutral: null, rated: 10, tuned: null })),
      modeCheck(backtest({ mode: 'US', neutral: { ...backtest().neutral!, measures: { ...backtest().neutral!.measures, model: { precision: 0.22, recall: 0.35, auc: 0.6 } } } })),
    ],
    coverage: coverage(Array.from({ length: 30 }, (_, i) => `k${i}`), 200),
    genre: genreConcentration(['Drama', 'Drama', 'Comedy', 'Drama', 'Crime']),
    hitRate: share(6, 10),
    exploratoryHitRate: share(1, 4),
    baseRate: share(29, 100),
    alreadySeen: share(2, 40),
    meanRating: { value: 8.2, n: 10 },
    data: { complete: share(148, 150), fresh: share(70, 100) },
    ...extra,
  };
}

describe('reading a review', () => {
  const rows = lines(review(), names);
  const row = (label: string) => rows.find((line) => line.label === label);

  it('lists each mode’s test with its target and where it stands', () => {
    expect(row('Picks against review scores alone, Alex')).toMatchObject({
      value: '+0.12 (0.31 against 0.19)',
      target: 'at least +0.10',
      standing: 'on',
      sample: '60 rated titles, 12 hidden in each of 10 draws',
    });
    expect(row('Picks against review scores alone, Together')?.standing).toBe('off');
    expect(row('Liked titles found in the top 10, Alex')).toMatchObject({ value: '0.50', standing: 'on' });
    expect(row('Liked titles found in the top 10, Together')).toMatchObject({ value: '0.35', standing: 'off' });
  });

  it('says there is not enough to say, with the reason, where a mode has no result', () => {
    expect(row('Picks against review scores alone, Sam')).toMatchObject({
      value: '–',
      standing: 'none',
      sample: 'Fewer than 25 rated titles with details (10).',
    });
    expect(row('Liked titles found in the top 10, Sam')).toBeUndefined();
  });

  it('puts the month’s numbers beside their targets, with the counts behind them', () => {
    expect(row('Different titles shown')).toMatchObject({ value: '15% (30 of 200)', target: '15% to 40%', standing: 'on', sample: '30 titles shown out of 200 candidates' });
    expect(row('Most-shown genre')).toMatchObject({ value: '60% Drama', target: '40% or lower', standing: 'off', sample: '5 impressions' });
    expect(row('Picks watched that you liked')).toMatchObject({ value: '60% against 29% of all ratings', standing: 'on', sample: '6 liked of 10 rated picks' });
    expect(row('Exploratory picks watched that you liked')).toMatchObject({ value: '25%', standing: 'off', sample: '1 liked of 4 rated exploratory picks' });
    expect(row('Picks you had already seen')).toMatchObject({ value: '5%', standing: 'on', sample: '2 marked Seen it of 40 picks shown' });
    expect(row('Library titles with their details')).toMatchObject({ value: '99%', standing: 'on', sample: '148 of 150 titles' });
    expect(row('Fetched records inside their refresh age')).toMatchObject({ value: '70%', standing: 'off', sample: '70 of 100 records' });
  });

  it('says what a random order of the same list would score beside the precision and the recall', () => {
    expect(row('Picks against review scores alone, Alex')?.chance).toBe('0.05');
    expect(row('Liked titles found in the top 10, Alex')?.chance).toBe('0.06');
    expect(row('Picks against review scores alone, Together')?.chance).toBe('0.05');
    // Nothing else is a precision or a recall, and a mode with no result has no chance level either.
    for (const line of rows.filter((candidate) => !/^(Picks against|Liked titles)/.test(candidate.label))) expect(line.chance).toBeUndefined();
    expect(row('Picks against review scores alone, Sam')?.chance).toBeUndefined();
  });

  it('shows the precision’s chance level for a review made before the recall’s was kept, and none for the recall', () => {
    const older = modeCheck(backtest());
    delete older.result!.chanceRecall;
    const old = lines(review({ modes: [older] }), names);
    expect(old.find((line) => line.label === 'Picks against review scores alone, Alex')?.chance).toBe('0.05');
    expect(old.find((line) => line.label === 'Liked titles found in the top 10, Alex')?.chance).toBeUndefined();
  });

  it('separates the thousands in the counts', () => {
    const big = lines(
      review({
        coverage: coverage(Array.from({ length: 1500 }, (_, i) => `k${i}`), 2136),
        data: { complete: share(1187, 1187), fresh: share(2211, 2333) },
        alreadySeen: share(1234, 5678),
      }),
      names,
    );
    const find = (label: string) => big.find((line) => line.label === label)!;
    expect(find('Different titles shown')).toMatchObject({
      value: `70% (${(1500).toLocaleString()} of ${(2136).toLocaleString()})`,
      sample: `${(1500).toLocaleString()} titles shown out of ${(2136).toLocaleString()} candidates`,
    });
    expect(find('Fetched records inside their refresh age').sample).toBe(`${(2211).toLocaleString()} of ${(2333).toLocaleString()} records`);
    expect(find('Library titles with their details').sample).toBe(`${(1187).toLocaleString()} of ${(1187).toLocaleString()} titles`);
    expect(find('Picks you had already seen').sample).toBe(`${(1234).toLocaleString()} marked Seen it of ${(5678).toLocaleString()} picks shown`);
  });

  it('shows no number, and no verdict, where nothing was logged', () => {
    const empty = lines(
      review({
        coverage: coverage([], 0),
        genre: genreConcentration([]),
        hitRate: share(0, 0),
        exploratoryHitRate: share(0, 0),
        baseRate: share(0, 0),
        alreadySeen: share(0, 0),
        data: { complete: share(0, 0), fresh: share(0, 0) },
      }),
      names,
    );
    for (const line of empty.filter((candidate) => !candidate.label.startsWith('Picks against') && !candidate.label.startsWith('Liked titles'))) {
      expect(line).toMatchObject({ value: '–', standing: 'none' });
    }
  });
});

describe('every line of a review', () => {
  /** A review on the other side of each target from review(): short where it is on target, on target where it is short, or with nothing to say. */
  const other = () =>
    review({
      modes: [
        { ...modeCheck(backtest({ mode: 'A', neutral: null, tuned: null })), why: '' },
        modeCheck(backtest({ mode: 'US', neutral: { ...backtest().neutral!, measures: { ...backtest().neutral!.measures, model: { precision: 0.24, recall: 0.6, auc: 0.6 } } } })),
      ],
      coverage: coverage(Array.from({ length: 90 }, (_, i) => `k${i}`), 200),
      genre: { value: 0.3, impressions: 10, genre: null },
      hitRate: share(3, 4),
      exploratoryHitRate: share(2, 4),
      baseRate: share(0, 0),
      alreadySeen: share(20, 40),
      stale: share(9, 10),
      meanRating: { value: null, n: 0 },
      data: { complete: share(0, 0), fresh: share(99, 100) },
    });

  it('gives each number its target, its standing and its sample, on the other side of every target', () => {
    expect(lines(other(), names)).toEqual([
      { label: 'Picks against review scores alone, Alex', value: '–', target: 'at least +0.10', standing: 'none', sample: '60 rated titles, 12 hidden in each of 10 draws' },
      { label: 'Picks against review scores alone, Together', value: '+0.05 (0.24 against 0.19)', target: 'at least +0.10', standing: 'off', sample: '60 rated titles, 12 hidden in each of 10 draws', chance: '0.05' },
      { label: 'Liked titles found in the top 10, Together', value: '0.60', target: '0.40 or higher', standing: 'on', sample: '60 rated titles, 12 hidden in each of 10 draws', chance: '0.06' },
      { label: 'Different titles shown', value: '45% (90 of 200)', target: '15% to 40%', standing: 'off', sample: '90 titles shown out of 200 candidates' },
      { label: 'Most-shown genre', value: '30%', target: '40% or lower', standing: 'on', sample: '10 impressions' },
      { label: 'Picks watched that you liked', value: '75%', target: '15 points above the share of all ratings that are liked', standing: 'none', sample: '3 liked of 4 rated picks' },
      { label: 'Exploratory picks watched that you liked', value: '50%', target: 'at or above the share of all ratings that are liked', standing: 'none', sample: '2 liked of 4 rated exploratory picks' },
      { label: 'Picks you had already seen', value: '50%', target: '10% or lower', standing: 'off', sample: '20 marked Seen it of 40 picks shown' },
      { label: 'Picks shown that nobody opened or reacted to', value: '90%', target: '70% or lower', standing: 'off', sample: '9 of 10 picks shown' },
      { label: 'Library titles with their details', value: '–', target: '98% or higher', standing: 'none', sample: '0 of 0 titles' },
      { label: 'Fetched records inside their refresh age', value: '99%', target: '80% or higher', standing: 'on', sample: '99 of 100 records' },
      { label: 'Satisfaction score', value: '–', target: '80 or higher', standing: 'none', sample: 'no rated pick watched yet and no pulse answered yet' },
    ]);
  });

  it('says when too few titles were shown or the picks liked too few, and has nothing to say with no genre or no picks shown', () => {
    const sparse = lines(
      review({ coverage: coverage(['k1'], 200), genre: genreConcentration([]), hitRate: share(3, 10), exploratoryHitRate: share(3, 4), stale: share(0, 0) }),
      names,
    );
    const labels = ['Different titles shown', 'Most-shown genre', 'Picks watched that you liked', 'Exploratory picks watched that you liked', 'Picks shown that nobody opened or reacted to'];
    expect(sparse.filter((line) => labels.includes(line.label))).toEqual([
      { label: 'Different titles shown', value: '1% (1 of 200)', target: '15% to 40%', standing: 'off', sample: '1 title shown out of 200 candidates' },
      { label: 'Most-shown genre', value: '–', target: '40% or lower', standing: 'none', sample: '0 impressions' },
      { label: 'Picks watched that you liked', value: '30% against 29% of all ratings', target: '15 points above the share of all ratings that are liked', standing: 'off', sample: '3 liked of 10 rated picks' },
      { label: 'Exploratory picks watched that you liked', value: '75%', target: 'at or above the share of all ratings that are liked', standing: 'on', sample: '3 liked of 4 rated exploratory picks' },
      { label: 'Picks shown that nobody opened or reacted to', value: '–', target: '70% or lower', standing: 'none', sample: '0 of 0 picks shown' },
    ]);
  });
});

describe('the satisfaction score', () => {
  it('is 60 for the mean rating over 10 plus 40 for the mean pulse over 5, as the spec’s example gives', () => {
    // The spec: a mean rating of 8.17 with a pulse of 4 gives 81.
    expect(Math.round(satisfaction(8.17, 4)!)).toBe(81);
    expect(satisfaction(10, 5)).toBe(100);
    expect(satisfaction(5, 3)).toBeCloseTo(30 + 24);
    // Even the lowest ratings and answers leave 14: it is a blend, not a share.
    expect(satisfaction(1, 1)).toBeCloseTo(6 + 8);
  });

  it('is nothing until there is both a mean rating and a pulse, not a score made from half', () => {
    expect(satisfaction(null, 4)).toBeNull();
    expect(satisfaction(8, null)).toBeNull();
    expect(satisfaction(null, null)).toBeNull();
  });

  it('takes the mean of the answers there are, and counts who gave one', () => {
    expect(meanPulse({ A: 4, B: 5 })).toEqual({ value: 4.5, n: 2 });
    expect(meanPulse({ A: null, B: 2 })).toEqual({ value: 2, n: 1 });
    expect(meanPulse(NO_PULSES)).toEqual({ value: null, n: 0 });
  });

  it('is a line of the review with its target, standing and the answers behind it', () => {
    const line = (pulses = NO_PULSES, extra: Partial<Review> = {}) =>
      lines(review(extra), names, pulses).find((candidate) => candidate.label === 'Satisfaction score')!;
    // Mean rating 8.2 (82 of 100 from ratings alone is 49.2) with a pulse of 4.5 gives 49.2 + 36 = 85.2.
    expect(line({ A: 4, B: 5 })).toEqual({
      label: 'Satisfaction score',
      value: '85 out of 100',
      target: '80 or higher',
      standing: 'on',
      sample: 'a mean rating of 8.2 over 10 rated picks and a mean pulse of 4.5 (Alex 4, Sam 5)',
    });
    // The same ratings with a pulse of 2 are short of the target.
    expect(line({ A: 2, B: 2 })).toMatchObject({ value: '65 out of 100', standing: 'off' });
    // One answer is used as it stands, and says whose it is.
    expect(line({ A: null, B: 5 })).toMatchObject({ value: '89 out of 100', sample: 'a mean rating of 8.2 over 10 rated picks and a mean pulse of 5.0 (Sam 5)' });
    // Without an answer there is no score, and the line says what is missing.
    expect(line()).toEqual({
      label: 'Satisfaction score',
      value: '–',
      target: '80 or higher',
      standing: 'none',
      sample: 'a mean rating of 8.2 over 10 rated picks and no pulse answered yet',
    });
    // Without a rated pick watched there is none either.
    expect(line({ A: 4, B: 4 }, { meanRating: { value: null, n: 0 } })).toMatchObject({
      value: '–',
      standing: 'none',
      sample: 'no rated pick watched yet and a mean pulse of 4.0 (Alex 4, Sam 4)',
    });
  });

  it('judges the rounded score that is shown, so a shown 80 is never short of an 80 target', () => {
    // 60 × 7.95 ÷ 10 + 40 × 4 ÷ 5 = 79.7, shown as 80.
    const line = lines(review({ meanRating: { value: 7.95, n: 4 } }), names, { A: 4, B: 4 }).find((candidate) => candidate.label === 'Satisfaction score')!;
    expect(line).toMatchObject({ value: '80 out of 100', standing: 'on' });
  });

  it('counts how many of the numbers are on target, short of it, or too small to say', () => {
    const counts = standings(lines(review(), names));
    expect(counts.on + counts.off + counts.none).toBe(lines(review(), names).length);
    expect(counts.none).toBeGreaterThanOrEqual(2); // Sam's two lines and the satisfaction score
    expect(standings([])).toEqual({ on: 0, off: 0, none: 0 });
  });
});

describe('the check-in card', () => {
  it('asks about the latest review until it is marked done on this phone', () => {
    expect(cardMonth([], undefined)).toBeNull();
    expect(cardMonth(['2026-11'], undefined)).toBe('2026-11');
    expect(cardMonth(['2026-10', '2026-11'], '2026-10')).toBe('2026-11');
    expect(cardMonth(['2026-10', '2026-11'], '2026-11')).toBeNull();
    // A later review brings it back.
    expect(cardMonth(['2026-11', '2026-12'], '2026-11')).toBe('2026-12');
    // Reviews can be in any order.
    expect(cardMonth(['2026-12', '2026-10', '2026-11'], undefined)).toBe('2026-12');
  });

  it('names a month for a heading', () => {
    expect(monthName('2026-11')).toContain('2026');
    expect(monthName('2026-11')).not.toBe(monthName('2026-12'));
  });
});

describe('the backup reminder', () => {
  const now = new Date(2026, 11, 1, 12).getTime();
  const daysAgo = (days: number) => now - days * 86_400_000;

  it('says when the last backup was, in days', () => {
    expect(backupReminder(now - 3600_000, now)).toEqual({ text: 'Last backup: today.', overdue: false });
    expect(backupReminder(daysAgo(1), now)).toEqual({ text: 'Last backup: yesterday.', overdue: false });
    expect(backupReminder(daysAgo(12), now)).toEqual({ text: 'Last backup: 12 days ago.', overdue: false });
  });

  it('is overdue after 30 days, as the Library says, and when there has never been one', () => {
    expect(backupReminder(daysAgo(30), now).overdue).toBe(false);
    expect(backupReminder(daysAgo(31), now)).toEqual({ text: 'Last backup: 31 days ago.', overdue: true });
    expect(backupReminder(null, now)).toEqual({ text: 'This phone has no backup yet.', overdue: true });
    expect(backupReminder(0, now).overdue).toBe(true);
  });

  it('does not count a backup dated after now as days ahead', () => {
    expect(backupReminder(now + 5000, now).text).toBe('Last backup: today.');
  });
});

describe('the results to paste', () => {
  const text = resultsText(review(), names, { A: 4, B: 5 });
  const textLines = text.split('\n');

  it('starts with the month and when it was run, then has one line for each number', () => {
    expect(textLines[0]).toBe(`Monthly check-in, ${monthName('2026-11')}, run ${new Date(1_764_000_000_000).toISOString()}`);
    expect(textLines).toHaveLength(1 + lines(review(), names, { A: 4, B: 5 }).length + 1);
  });

  it('gives each number with its target, where it stands, its chance level where it has one, and its sample', () => {
    expect(textLines).toContain(
      'Picks against review scores alone, Alex: +0.12 (0.31 against 0.19) (target at least +0.10; on target; chance level 0.05; 60 rated titles, 12 hidden in each of 10 draws)',
    );
    expect(textLines).toContain(
      'Liked titles found in the top 10, Alex: 0.50 (target 0.40 or higher; on target; chance level 0.06; 60 rated titles, 12 hidden in each of 10 draws)',
    );
    expect(textLines).toContain('Most-shown genre: 60% Drama (target 40% or lower; short of target; 5 impressions)');
    expect(textLines.filter((line) => line.includes('chance level'))).toHaveLength(4);
  });

  it('carries the satisfaction score with the answers behind it, and the words for where a number stands', () => {
    expect(text).toContain('Satisfaction score: 85 out of 100 (target 80 or higher; on target; a mean rating of 8.2 over 10 rated picks and a mean pulse of 4.5 (Alex 4, Sam 5))');
    const on = { label: 'x', value: '1', target: 't', standing: 'on', sample: 's' } as const;
    expect([standingWords(on), standingWords({ ...on, standing: 'off' }), standingWords({ ...on, standing: 'none' })]).toEqual([
      'On target',
      'Short of target',
      'Not enough to say',
    ]);
  });
});

describe('trigger 5, the variety of the picks', () => {
  /** A month's variety numbers: the share of candidates shown and the most-shown genre's share. */
  const month = (shown: number | null, genre: number | null, key = '2027-03') => ({
    month: key,
    coverage: { value: shown, shown: shown == null ? 0 : Math.round(shown * 1000), pool: 1000 },
    genre: { value: genre, impressions: genre == null ? 0 : 100, genre: genre == null ? null : 'Drama' },
    data: { complete: share(100, 100), fresh: share(100, 100) },
    alreadySeen: share(0, 0),
    hitRate: share(0, 0),
    exploratoryHitRate: share(0, 0),
    baseRate: share(0, 0),
  });
  const fourth = { number: 4, baseline: false };
  /** The month before, saying the same as this one unless told otherwise. */
  const before = (shown: number | null, genre: number | null, decisions?: Decision[]): EarlierReview => ({ ...month(shown, genre, '2027-02'), decisions });
  /** Trigger 5 on a month's numbers: by default the fourth review, at the starting weight, after a month that said the same. */
  const decide = (
    shown: number | null,
    genre: number | null,
    { weight = RELEVANCE.start, place = fourth, earlier = before(shown, genre) }: { weight?: number; place?: typeof fourth; earlier?: EarlierReview | null } = {},
  ) => diversityDecision(month(shown, genre), weight, place, earlier);

  it('lowers the relevance weight a step when two months in a row showed too few titles or too much of one genre', () => {
    expect(decide(0.04, 0.3)).toMatchObject({ trigger: 5, setting: 'relevance', before: 0.7, after: 0.6, cause: 'coverage-low', proposed: 0.6, held: null, review: 4, earlier: 'same' });
    expect(decide(0.2, 0.55)).toMatchObject({ after: 0.6, cause: 'genre-high' });
    expect(decide(0.1, 0.55)).toMatchObject({ after: 0.6, cause: 'both' });
    expect(decide(0.04, null)).toMatchObject({ after: 0.6, cause: 'coverage-low' });
    // Either reason counts, so long as both months call for more variety.
    expect(decide(0.04, 0.3, { earlier: before(0.2, 0.55) })).toMatchObject({ after: 0.6, earlier: 'same' });
  });

  it('raises it a step when two months in a row showed more than 40% of the candidates', () => {
    expect(decide(0.45, 0.3)).toMatchObject({ before: 0.7, after: 0.8, cause: 'coverage-high', proposed: 0.8, held: null, earlier: 'same' });
  });

  it('waits for a second month when the month before said otherwise, has no check-in, or made a change itself', () => {
    const waiting = { after: 0.7, proposed: 0.6, held: 'waiting' };
    expect(decide(0.04, 0.3, { earlier: before(0.2, 0.3) })).toMatchObject({ ...waiting, earlier: 'different' });
    expect(decide(0.04, 0.3, { earlier: before(0.45, 0.3) })).toMatchObject({ ...waiting, earlier: 'different' });
    expect(decide(0.04, 0.3, { earlier: null })).toMatchObject({ ...waiting, earlier: 'missing' });
    // A month the phone skipped breaks the run.
    expect(decide(0.04, 0.3, { earlier: { ...before(0.04, 0.3), month: '2027-01' } })).toMatchObject({ ...waiting, earlier: 'missing' });
    const change = diversityDecision(month(0.04, 0.3, '2027-02'), 0.7, fourth, null);
    const madeOne = { ...change, after: 0.6, held: null };
    expect(decide(0.04, 0.3, { weight: 0.6, earlier: before(0.04, 0.3, [madeOne]) })).toMatchObject({ before: 0.6, after: 0.6, proposed: 0.5, held: 'waiting', earlier: 'changed' });
    // A month before that decided nothing, or was made before the app decided anything, still counts.
    expect(decide(0.04, 0.3, { earlier: before(0.04, 0.3, [change]) })).toMatchObject({ after: 0.6, earlier: 'same' });
    expect(decide(0.04, 0.3, { earlier: before(0.04, 0.3, undefined) })).toMatchObject({ after: 0.6, earlier: 'same' });
  });

  it('leaves it alone inside the targets, at the targets themselves, and with nothing shown', () => {
    for (const [shown, genre] of [
      [0.2, 0.3],
      [0.15, 0.4],
      [0.4, 0.4],
    ] as const) {
      expect(decide(shown, genre)).toMatchObject({ after: 0.7, cause: 'in-band', proposed: null, held: null, earlier: null });
    }
    expect(decide(null, null)).toMatchObject({ after: 0.7, cause: 'no-data', proposed: null, held: null, earlier: null });
  });

  it('changes nothing when the two numbers pull opposite ways', () => {
    expect(decide(0.5, 0.6)).toMatchObject({ after: 0.7, cause: 'opposed', proposed: null, held: null });
  });

  it('only says what it would do in a baseline month, which can be the first of the two', () => {
    expect(decide(0.04, 0.3, { place: { number: 2, baseline: true } })).toMatchObject({ after: 0.7, proposed: 0.6, held: 'baseline', review: 2 });
    const third = diversityDecision(month(0.04, 0.3, '2027-02'), 0.7, { number: 3, baseline: true }, null);
    expect(third).toMatchObject({ held: 'baseline' });
    expect(decide(0.04, 0.3, { earlier: before(0.04, 0.3, [third]) })).toMatchObject({ after: 0.6, earlier: 'same' });
  });

  it('keeps between 0.5 and 0.9, a step at a time, a month apart at least, without drifting from rounding', () => {
    expect(decide(0.04, 0.3, { weight: 0.5 })).toMatchObject({ after: 0.5, proposed: 0.5, held: 'floor' });
    expect(decide(0.45, 0.3, { weight: 0.9 })).toMatchObject({ after: 0.9, proposed: 0.9, held: 'ceiling' });
    /** Month after month with the same numbers, each review reading the one before. */
    const run = (shown: number, genre: number, start: number, months: number) => {
      let value = start;
      let earlier: EarlierReview | null = before(shown, genre);
      const path: number[] = [];
      for (let i = 0; i < months; i++) {
        const key = `2027-${String(i + 3).padStart(2, '0')}`;
        const decision = diversityDecision(month(shown, genre, key), value, fourth, earlier);
        earlier = { ...month(shown, genre, key), decisions: [decision] };
        path.push((value = decision.after));
      }
      return path;
    };
    expect(run(0.04, 0.3, 0.7, 6)).toEqual([0.6, 0.6, 0.5, 0.5, 0.5, 0.5]);
    expect(run(0.45, 0.3, 0.5, 9)).toEqual([0.6, 0.6, 0.7, 0.7, 0.8, 0.8, 0.9, 0.9, 0.9]);
  });

  it('says in plain words what changed and why', () => {
    const low = month(0.04, 0.3);
    expect(decisionText(decide(0.04, 0.3), low)).toBe(
      'Variety of the picks (trigger 5): the relevance weight went from 0.70 to 0.60, because only 4% of the candidates were shown (target 15% or more), and the month before called for more variety too. Lower means more variety.',
    );
    const high = month(0.45, 0.3);
    expect(decisionText(decide(0.45, 0.3), high)).toBe(
      'Variety of the picks (trigger 5): the relevance weight went from 0.70 to 0.80, because 45% of the candidates were shown (target 40% or fewer), and the month before called for less variety too. Higher means picks closer to your taste.',
    );
    const both = month(0.1, 0.55);
    expect(decisionText(decide(0.1, 0.55), both)).toContain(
      'because only 10% of the candidates were shown (target 15% or more), and 55% of what was shown was Drama (target 40% or lower), and the month before',
    );
    // A change saved before the two-months rule does not say what the month before called for.
    const { earlier: _, ...older } = decide(0.04, 0.3);
    expect(decisionText(older, low)).toBe(
      'Variety of the picks (trigger 5): the relevance weight went from 0.70 to 0.60, because only 4% of the candidates were shown (target 15% or more). Lower means more variety.',
    );
  });

  it('says why a first month of two changes nothing yet, and what the next month would do', () => {
    const low = month(0.04, 0.3);
    expect(decisionText(decide(0.04, 0.3, { earlier: before(0.2, 0.3) }), low)).toBe(
      "Variety of the picks (trigger 5): no change yet. Only 4% of the candidates were shown (target 15% or more), but a change needs two months in a row, and the month before did not call for the same change. If next month's numbers say the same, they take the relevance weight from 0.70 to 0.60.",
    );
    expect(decisionText(decide(0.04, 0.3, { earlier: null }), low)).toContain('and there is no check-in for the month before.');
    // A decision to wait that does not say why reads as one with no check-in before it.
    const { earlier: _, ...unsaid } = decide(0.04, 0.3, { earlier: before(0.2, 0.3) });
    expect(decisionText(unsaid, low)).toContain('and there is no check-in for the month before.');
    const change = { ...diversityDecision(month(0.04, 0.3, '2027-02'), 0.7, fourth, null), after: 0.6, held: null };
    expect(decisionText(decide(0.04, 0.3, { weight: 0.6, earlier: before(0.04, 0.3, [change]) }), low)).toContain(
      'and the month before already changed it, and a change has a month to show its effect. If next month\'s numbers say the same, they take the relevance weight from 0.60 to 0.50.',
    );
  });

  it('says what a baseline month, a bound, or numbers on target leave unchanged', () => {
    const low = month(0.04, 0.3);
    expect(decisionText(decide(0.04, 0.3, { place: { number: 1, baseline: true } }), low)).toBe(
      'Variety of the picks (trigger 5): no change, since this is baseline month 1 of 3. Only 4% of the candidates were shown (target 15% or more). From the fourth check-in on, two months in a row like this take the relevance weight from 0.70 to 0.60.',
    );
    // A baseline decision saved before the two-months rule keeps its words.
    const { earlier: _, ...older } = decide(0.04, 0.3, { place: { number: 1, baseline: true } });
    expect(decisionText(older, low)).toBe(
      'Variety of the picks (trigger 5): no change, since this is baseline month 1 of 3. Outside one, the relevance weight would go from 0.70 to 0.60, because only 4% of the candidates were shown (target 15% or more).',
    );
    expect(decisionText(decide(0.04, 0.3, { weight: 0.5 }), low)).toBe(
      'Variety of the picks (trigger 5): no change. Only 4% of the candidates were shown (target 15% or more), but the relevance weight is already at its lowest, 0.50.',
    );
    const high = month(0.45, 0.3);
    expect(decisionText(decide(0.45, 0.3, { weight: 0.9 }), high)).toContain('already at its highest, 0.90.');
    const fine = month(0.2, 0.3);
    expect(decisionText(decide(0.2, 0.3, { weight: 0.6 }), fine)).toBe(
      'Variety of the picks (trigger 5): no change, because different titles shown and the most-shown genre were within their targets. The relevance weight stays at 0.60.',
    );
    const opposed = month(0.5, 0.6);
    expect(decisionText(decide(0.5, 0.6), opposed)).toContain('one calls for less variety and the other for more');
    const none = month(null, null);
    expect(decisionText(decide(null, null), none)).toContain('because no picks were shown in the month.');
  });

  it('lists the changes made, and says when a check-in was made before the app could adjust itself', () => {
    const low = month(0.04, 0.3);
    const decision: Decision = decide(0.04, 0.3);
    expect(decisionLines({ ...low, decisions: [decision] })).toEqual([decisionText(decision, low)]);
    expect(decisionLines({ ...low, decisions: [] })).toEqual(['None.']);
    expect(decisionLines(low)[0]).toMatch(/^None recorded\. This check-in was made before the app could adjust itself/);
  });

  it('tells the card on For you about a change, and only a change', () => {
    const lower = decide(0.04, 0.3);
    const higher = decide(0.45, 0.3);
    const held = decide(0.04, 0.3, { place: { number: 3, baseline: true } });
    const waiting = decide(0.04, 0.3, { earlier: null });
    expect(changeSummary({ decisions: [lower] })).toBe('The picks will vary more: the relevance weight went from 0.70 to 0.60.');
    expect(changeSummary({ decisions: [higher] })).toBe('The picks will follow your taste more closely: the relevance weight went from 0.70 to 0.80.');
    expect(changeSummary({ decisions: [held] })).toBeNull();
    expect(changeSummary({ decisions: [waiting] })).toBeNull();
    expect(changeSummary({})).toBeNull();
    expect([changedSettings({ decisions: [lower] }), changedSettings({ decisions: [held] }), changedSettings({})]).toEqual([true, false, false]);
  });

  it('puts the changes made at the end of the results to paste', () => {
    const base = review();
    const decision = diversityDecision(base, 0.7, { number: 1, baseline: true }, null);
    const textLines = resultsText({ ...base, decisions: [decision] }, names).split('\n');
    expect(textLines.at(-1)).toBe(`Changes made: ${decisionText(decision, base)}`);
    expect(resultsText(base, names).split('\n').at(-1)).toMatch(/^Changes made: None recorded\./);
  });
});

describe('trigger 10, data health', () => {
  /** A month's data health: library titles with their details, and stored records inside their refresh age. */
  const month = (complete: [number, number], fresh: [number, number]) => review({ data: { complete: share(...complete), fresh: share(...fresh) } });
  const first = { number: 1 };

  it('has the refresh fetch details first when over 2% of the titles have none or over 20% of the records are old', () => {
    expect(dataHealthDecision(month([97, 100], [900, 1000]), 0, first)).toEqual({
      trigger: 10,
      setting: 'refresh_first',
      before: 0,
      after: 1,
      cause: 'unmatched',
      review: 1,
    });
    expect(dataHealthDecision(month([100, 100], [790, 1000]), 0, first)).toMatchObject({ after: 1, cause: 'expired' });
    expect(dataHealthDecision(month([97, 100], [790, 1000]), 1, first)).toMatchObject({ before: 1, after: 1, cause: 'both' });
  });

  it('keeps the usual order on the targets themselves, and goes back to it once both are met', () => {
    expect(dataHealthDecision(month([98, 100], [800, 1000]), 0, first)).toMatchObject({ after: 0, cause: 'healthy' });
    expect(dataHealthDecision(month([187, 187], [2211, 2333]), 1, first)).toMatchObject({ before: 1, after: 0, cause: 'healthy' });
  });

  it('leaves the setting as it was when there is nothing to measure', () => {
    expect(dataHealthDecision(month([0, 0], [0, 0]), 1, first)).toMatchObject({ before: 1, after: 1, cause: 'no-data' });
    expect(dataHealthDecision(month([0, 0], [0, 0]), 0, first)).toMatchObject({ after: 0, cause: 'no-data' });
  });

  it('says what it decided, with the numbers behind it', () => {
    const short = month([97, 100], [790, 1000]);
    expect(decisionText(dataHealthDecision(short, 0, first), short)).toBe(
      "Data health (trigger 10): the refresh now fetches missing and out-of-date details first, because 3% of the library's titles have no details (3 of 100; target 2% or fewer), and 21% of the stored records are past their refresh age (210 of 1,000; target 20% or fewer). Refresh now, on the check-in card or in Settings, starts it at once.",
    );
    const old = month([100, 100], [700, 1000]);
    expect(decisionText(dataHealthDecision(old, 1, first), old)).toBe(
      'Data health (trigger 10): the refresh still fetches missing and out-of-date details first, because 30% of the stored records are past their refresh age (300 of 1,000; target 20% or fewer). Refresh now, on the check-in card or in Settings, starts it at once.',
    );
    const fine = month([100, 100], [950, 1000]);
    expect(decisionText(dataHealthDecision(fine, 1, first), fine)).toBe(
      "Data health (trigger 10): the refresh is back to its usual order, because the library's details and the stored records are within their targets.",
    );
    expect(decisionText(dataHealthDecision(fine, 0, first), fine)).toBe(
      "Data health (trigger 10): no change, because the library's details and the stored records are within their targets.",
    );
    const empty = month([0, 0], [0, 0]);
    expect(decisionText(dataHealthDecision(empty, 0, first), empty)).toBe(
      'Data health (trigger 10): no change, because there are no library titles or stored records to measure yet.',
    );
  });

  it('asks for a refresh on the card for as long as it is needed, and says when it is not any more', () => {
    const short = dataHealthDecision(month([97, 100], [900, 1000]), 0, first);
    const still = dataHealthDecision(month([97, 100], [900, 1000]), 1, first);
    const recovered = dataHealthDecision(month([100, 100], [900, 1000]), 1, first);
    const fine = dataHealthDecision(month([100, 100], [900, 1000]), 0, first);
    expect(changeSummary({ decisions: [short] })).toBe("Some titles' details are missing or out of date, so the refresh fetches them first.");
    expect(changeSummary({ decisions: [still] })).toBe("Some titles' details are missing or out of date, so the refresh fetches them first.");
    expect(changeSummary({ decisions: [recovered] })).toBe("The titles' details are back within their targets, so the refresh keeps its usual order.");
    expect(changeSummary({ decisions: [fine] })).toBeNull();
    expect([short, still, recovered, fine].map((decision) => asksForRefresh({ decisions: [decision] }))).toEqual([true, true, false, false]);
  });

  it('does not rebuild the picks, which it does not change', () => {
    const short = dataHealthDecision(month([97, 100], [900, 1000]), 0, first);
    expect(changedSettings({ decisions: [short] })).toBe(false);
  });

  it('comes after trigger 5 in the changes made and the results to paste, each on its own line', () => {
    const base = review({ data: { complete: share(97, 100), fresh: share(900, 1000) } });
    const variety = diversityDecision(base, 0.7, { number: 1, baseline: true }, null);
    const health = dataHealthDecision(base, 0, { number: 1 });
    const withBoth = { ...base, decisions: [variety, health] };
    expect(decisionLines(withBoth)).toEqual([decisionText(variety, base), decisionText(health, base)]);
    expect(resultsText(withBoth, names).split('\n').slice(-2)).toEqual([
      `Changes made: ${decisionText(variety, base)}`,
      `Changes made: ${decisionText(health, base)}`,
    ]);
    expect(changeSummary(withBoth)).toBe("Some titles' details are missing or out of date, so the refresh fetches them first.");
  });
});

describe('trigger 11, the sweep of titles you had seen', () => {
  const month = (hits: number, n: number) => review({ alreadySeen: share(hits, n) });
  const first = { number: 1 };

  it('offers a sweep when over 20% of the picks shown were ones you had seen, in any month', () => {
    expect(sweepDecision(month(6, 25), first)).toEqual({ trigger: 11, setting: 'sweep', before: 0, after: 1, cause: 'seen-high', review: 1 });
    expect(sweepDecision(month(5, 25), { number: 5 })).toMatchObject({ after: 0, cause: 'fine' });
    expect(sweepDecision(month(0, 0), first)).toMatchObject({ after: 0, cause: 'no-data' });
  });

  it('says what it decided, with the numbers behind it', () => {
    const high = month(6, 25);
    expect(decisionText(sweepDecision(high, first), high)).toBe(
      "Titles you had seen (trigger 11): a sweep is offered, because 24% of the picks shown were ones you had already seen (6 of 25), over 20%. Mark what you've seen, on the check-in card, lists well-known titles from your top genres to mark as seen and rate, so the picks leave them out.",
    );
    const low = month(2, 40);
    expect(decisionText(sweepDecision(low, first), low)).toBe(
      'Titles you had seen (trigger 11): no sweep, because 5% of the picks shown were ones you had already seen (2 of 40); one is offered over 20%.',
    );
    const none = month(0, 0);
    expect(decisionText(sweepDecision(none, first), none)).toBe('Titles you had seen (trigger 11): no sweep, because no picks were shown in the month.');
  });

  it('tells the card about the offer, and rebuilds no picks for it', () => {
    const offered = sweepDecision(month(6, 25), first);
    const none = sweepDecision(month(2, 40), first);
    expect(changeSummary({ decisions: [offered] })).toBe("Many picks were titles you had already seen: mark what else you've seen, so the picks leave those out.");
    expect(changeSummary({ decisions: [none] })).toBeNull();
    expect([offersSweep({ decisions: [offered] }), offersSweep({ decisions: [none] }), offersSweep({})]).toEqual([true, false, false]);
    expect(changedSettings({ decisions: [offered] })).toBe(false);
  });

  it('comes last in the changes made', () => {
    const base = month(6, 25);
    const decisions = [diversityDecision(base, 0.7, { number: 1, baseline: true }, null), dataHealthDecision(base, 0, first), sweepDecision(base, first)];
    const textLines = resultsText({ ...base, decisions }, names).split('\n');
    expect(textLines.slice(-3).map((line) => line.split(':')[1].trim())).toEqual(['Variety of the picks (trigger 5)', 'Data health (trigger 10)', 'Titles you had seen (trigger 11)']);
  });
});

describe('trigger 8, picks going stale', () => {
  /** A month in which `stale` of `n` picks shown were neither opened nor reacted to. */
  const month = (stale: number, n: number, key = '2027-02') => review({ month: key, stale: share(stale, n) });
  const fourth = { number: 4, baseline: false };
  const january = (stale: number, n: number, decisions: Decision[] = []): EarlierReview => ({ ...month(stale, n, '2027-01'), decisions });

  it('rests a title after 3 days shown without a reaction when over 70% of the picks went stale two months in a row', () => {
    expect(stalenessDecision(month(80, 100), FATIGUE.start, fourth, january(75, 100))).toEqual({
      trigger: 8,
      setting: 'fatigue_days',
      before: 5,
      after: 3,
      cause: 'stale',
      held: null,
      earlier: 'same',
      review: 4,
    });
    // At 70% itself the picks are not stale.
    expect(stalenessDecision(month(70, 100), 5, fourth, january(80, 100))).toMatchObject({ after: 5, cause: 'fresh', earlier: null });
  });

  it('waits for a second month when the month before was not stale, has no check-in, or made the change itself', () => {
    expect(stalenessDecision(month(80, 100), 5, fourth, january(50, 100))).toMatchObject({ after: 5, held: 'waiting', earlier: 'different' });
    expect(stalenessDecision(month(80, 100), 5, fourth, null)).toMatchObject({ after: 5, held: 'waiting', earlier: 'missing' });
    expect(stalenessDecision(month(80, 100), 5, fourth, { ...january(80, 100), month: '2026-12' })).toMatchObject({ held: 'waiting', earlier: 'missing' });
    const reverted = stalenessDecision(month(50, 100, '2027-01'), 3, fourth);
    expect(stalenessDecision(month(80, 100), 5, fourth, january(50, 100, [reverted]))).toMatchObject({ held: 'waiting', earlier: 'changed' });
    // A review made before trigger 8 has no staleness: it is not a stale month.
    expect(stalenessDecision(month(80, 100), 5, fourth, { ...january(0, 0), stale: undefined })).toMatchObject({ held: 'waiting', earlier: 'different' });
  });

  it('changes nothing in a baseline month, and goes back to 5 the first month the picks are not stale', () => {
    expect(stalenessDecision(month(80, 100), 5, { number: 2, baseline: true }, january(80, 100))).toMatchObject({ after: 5, held: 'baseline' });
    expect(stalenessDecision(month(40, 100), 3, fourth, january(80, 100))).toMatchObject({ before: 3, after: 5, cause: 'fresh' });
    expect(stalenessDecision(month(80, 100), 3, fourth, january(80, 100))).toMatchObject({ before: 3, after: 3, cause: 'stale', held: null, earlier: null });
    expect(stalenessDecision(month(0, 0), 3, fourth)).toMatchObject({ before: 3, after: 3, cause: 'no-data' });
    expect(stalenessDecision(review(), 5, fourth)).toMatchObject({ after: 5, cause: 'no-data' });
  });

  it('says what it decided, with the numbers behind it', () => {
    const stale = month(80, 100);
    const text = (before: number, place: { number: number; baseline: boolean }, earlier: EarlierReview | null, shown = stale) =>
      decisionText(stalenessDecision(shown, before, place, earlier), shown);
    const numbers = '80% of the picks shown were not opened or reacted to (80 of 100; target 70% or lower)';
    expect(text(5, fourth, january(80, 100))).toBe(
      `Picks going stale (trigger 8): a title rests after 3 days shown without a reaction instead of 5, and the candidates are gathered again, because ${numbers}, and the month before too.`,
    );
    expect(text(5, fourth, january(50, 100))).toBe(
      `Picks going stale (trigger 8): no change yet. ${numbers.charAt(0).toUpperCase()}${numbers.slice(1)}, but a change needs two months in a row, and the picks were not stale the month before. If next month's numbers say the same, a title rests after 3 days shown without a reaction instead of 5, and the candidates are gathered again.`,
    );
    expect(text(5, { number: 2, baseline: true }, null)).toBe(
      `Picks going stale (trigger 8): no change, since this is baseline month 2 of 3. ${numbers.charAt(0).toUpperCase()}${numbers.slice(1)}. From the fourth check-in on, two months in a row like this mean a title rests after 3 days shown without a reaction instead of 5, and the candidates are gathered again.`,
    );
    expect(text(3, fourth, null)).toBe(`Picks going stale (trigger 8): a title still rests after 3 days shown without a reaction, because ${numbers}.`);
    const fresh = month(40, 100);
    expect(text(3, fourth, null, fresh)).toBe(
      'Picks going stale (trigger 8): a title rests after 5 days shown without a reaction again, because 40% of the picks shown were not opened or reacted to (40 of 100; target 70% or lower).',
    );
    expect(text(5, fourth, null, fresh)).toBe(
      'Picks going stale (trigger 8): no change, because 40% of the picks shown were not opened or reacted to (40 of 100; target 70% or lower).',
    );
    expect(text(5, fourth, null, month(0, 0))).toBe('Picks going stale (trigger 8): no change, because no picks were shown in the month.');
  });

  it('gathers the candidates again and rebuilds the picks when it lowers the days, and rebuilds them when it puts them back', () => {
    const lowered = stalenessDecision(month(80, 100), 5, fourth, january(80, 100));
    const raised = stalenessDecision(month(40, 100), 3, fourth);
    const held = stalenessDecision(month(80, 100), 5, fourth, null);
    expect([lowered, raised, held].map((decision) => asksForPool({ decisions: [decision] }))).toEqual([true, false, false]);
    expect([lowered, raised, held].map((decision) => changedSettings({ decisions: [decision] }))).toEqual([true, true, false]);
    expect(changeSummary({ decisions: [lowered] })).toBe('The picks were going stale: titles shown without a reaction now rest sooner, and new candidates are gathered.');
    expect(changeSummary({ decisions: [raised] })).toBe('The picks are being reacted to again: titles shown without a reaction rest after 5 days again.');
    expect(changeSummary({ decisions: [held] })).toBeNull();
  });

  it('is a line of the review with its target, from the reviews that measured it', () => {
    const row = lines(month(80, 100), names).find((line) => line.label === 'Picks shown that nobody opened or reacted to');
    expect(row).toMatchObject({ value: '80%', target: '70% or lower', standing: 'off', sample: '80 of 100 picks shown' });
    expect(lines(month(20, 100), names).find((line) => line.label.startsWith('Picks shown that nobody'))?.standing).toBe('on');
    expect(lines(review(), names).some((line) => line.label.startsWith('Picks shown that nobody'))).toBe(false);
  });

  it('comes after trigger 5 in the changes made', () => {
    const base = month(80, 100);
    const decisions = [
      diversityDecision(base, 0.7, fourth, null),
      stalenessDecision(base, 5, fourth, january(80, 100)),
      dataHealthDecision(base, 0, fourth),
      sweepDecision(base, fourth),
    ];
    const textLines = resultsText({ ...base, decisions }, names).split('\n');
    expect(textLines.slice(-4).map((line) => line.split(':')[1].trim())).toEqual([
      'Variety of the picks (trigger 5)',
      'Picks going stale (trigger 8)',
      'Data health (trigger 10)',
      'Titles you had seen (trigger 11)',
    ]);
  });
});

describe('trigger 6, the exploration budget', () => {
  /** A month's hit rates: exploratory picks liked, all picks liked, and all ratings liked. */
  const month = (explore: [number, number], slate: [number, number], base: [number, number] = [30, 100], key = '2027-02') =>
    review({ month: key, exploratoryHitRate: share(...explore), hitRate: share(...slate), baseRate: share(...base) });
  const fourth = { number: 4, baseline: false };
  const january = (explore: [number, number], slate: [number, number], base: [number, number] = [30, 100], decisions: Decision[] = []): EarlierReview => ({
    ...month(explore, slate, base, '2027-01'),
    decisions,
  });
  const close = month([5, 10], [11, 20]); // 50% against 55%
  const low = month([1, 10], [10, 20]); // 10% against 30% of all ratings

  it('adds an exploratory slot when exploratory picks were liked within 10 points as often as all picks, two months in a row', () => {
    expect(explorationDecision(close, EXPLORATION.start, fourth, january([4, 8], [9, 15]))).toEqual({
      trigger: 6,
      setting: 'exploratory_slots',
      before: 4,
      after: 5,
      cause: 'close',
      proposed: 5,
      held: null,
      earlier: 'same',
      review: 4,
    });
    // Better than all picks counts too; 10 points exactly is within.
    expect(explorationDecision(month([8, 10], [10, 20]), 5, fourth, january([3, 4], [5, 10]))).toMatchObject({ after: 6, cause: 'close' });
    expect(explorationDecision(month([4, 10], [10, 20]), 4, fourth, january([4, 10], [10, 20]))).toMatchObject({ after: 5, cause: 'close' });
    expect(explorationDecision(month([3, 10], [10, 20]), 4, fourth, january([4, 10], [10, 20]))).toMatchObject({ after: 4, cause: 'between', proposed: null });
  });

  it('takes one away when they were liked less than half as often as all ratings are, two months in a row', () => {
    expect(explorationDecision(low, 4, fourth, january([1, 10], [10, 20]))).toMatchObject({ before: 4, after: 3, cause: 'low', earlier: 'same' });
    expect(explorationDecision(low, 3, fourth, january([0, 5], [10, 20]))).toMatchObject({ after: 2 });
  });

  it('keeps between 2 and 6', () => {
    expect(explorationDecision(low, 2, fourth, january([1, 10], [10, 20]))).toMatchObject({ after: 2, proposed: 2, held: 'floor' });
    expect(explorationDecision(close, 6, fourth, january([4, 8], [9, 15]))).toMatchObject({ after: 6, proposed: 6, held: 'ceiling' });
  });

  it('waits for a second month, changes nothing in a baseline month, and does nothing with too little to go on', () => {
    expect(explorationDecision(close, 4, fourth, january([1, 10], [10, 20]))).toMatchObject({ after: 4, held: 'waiting', earlier: 'different' });
    expect(explorationDecision(close, 4, fourth, null)).toMatchObject({ held: 'waiting', earlier: 'missing' });
    const changed = explorationDecision(month([4, 8], [9, 15], [30, 100], '2027-01'), 4, fourth, null);
    expect(explorationDecision(close, 5, fourth, january([4, 8], [9, 15], [30, 100], [{ ...changed, after: 5 }]))).toMatchObject({ held: 'waiting', earlier: 'changed' });
    expect(explorationDecision(close, 4, { number: 3, baseline: true }, january([4, 8], [9, 15]))).toMatchObject({ after: 4, proposed: 5, held: 'baseline' });
    expect(explorationDecision(month([0, 0], [3, 5]), 4, fourth, january([0, 0], [3, 5]))).toMatchObject({ after: 4, cause: 'no-data', proposed: null, earlier: null });
    // Liked nearly as often as all picks, but under half as often as all ratings: they pull opposite ways.
    expect(explorationDecision(month([1, 10], [3, 20], [40, 100]), 4, fourth, january([1, 10], [3, 20], [40, 100]))).toMatchObject({ after: 4, cause: 'opposed', proposed: null });
  });

  it('says what it decided, with the numbers behind it', () => {
    const text = (shown: Review, before: number, place: { number: number; baseline: boolean }, earlier: EarlierReview | null) =>
      decisionText(explorationDecision(shown, before, place, earlier), shown);
    const liked = 'the exploratory picks watched were liked 50% of the time (5 of 10), within 10 points of the 55% for all picks watched';
    expect(text(close, 4, fourth, january([4, 8], [9, 15]))).toBe(`Exploratory picks (trigger 6): 5 of the 20 picks are exploratory now, instead of 4, because ${liked}, and the month before too.`);
    expect(text(close, 4, fourth, null)).toBe(
      `Exploratory picks (trigger 6): no change yet. T${liked.slice(1)}, but a change needs two months in a row, and there is no check-in for the month before. If next month's numbers say the same, they make 5 of the 20 picks exploratory instead of 4.`,
    );
    expect(text(close, 4, { number: 2, baseline: true }, null)).toBe(
      `Exploratory picks (trigger 6): no change, since this is baseline month 2 of 3. T${liked.slice(1)}. From the fourth check-in on, two months in a row like this make 5 of the 20 picks exploratory instead of 4.`,
    );
    expect(text(low, 3, fourth, january([1, 10], [10, 20]))).toBe(
      'Exploratory picks (trigger 6): 2 of the 20 picks are exploratory now, instead of 3, because the exploratory picks watched were liked 10% of the time (1 of 10), under half the 30% of all ratings that are liked, and the month before too.',
    );
    expect(text(low, 2, fourth, january([1, 10], [10, 20]))).toBe(
      'Exploratory picks (trigger 6): no change. The exploratory picks watched were liked 10% of the time (1 of 10), under half the 30% of all ratings that are liked, but 2 exploratory picks are already the fewest there can be.',
    );
    const between = month([3, 10], [10, 20]);
    expect(text(between, 4, fourth, null)).toBe(
      'Exploratory picks (trigger 6): no change, because the exploratory picks watched were liked 30% of the time (3 of 10), against 50% for all picks watched and 30% of all ratings that are liked. 4 of the 20 picks stay exploratory.',
    );
    expect(text(month([0, 0], [0, 0]), 4, fourth, null)).toBe(
      'Exploratory picks (trigger 6): no change, because no exploratory picks were watched and rated in the month. 4 of the 20 picks stay exploratory.',
    );
  });

  it('rebuilds the picks when it changes the count, and tells the card', () => {
    const more = explorationDecision(close, 4, fourth, january([4, 8], [9, 15]));
    const fewer = explorationDecision(low, 4, fourth, january([1, 10], [10, 20]));
    const none = explorationDecision(close, 4, fourth, null);
    expect([more, fewer, none].map((decision) => changedSettings({ decisions: [decision] }))).toEqual([true, true, false]);
    expect([more, fewer, none].map((decision) => asksForPool({ decisions: [decision] }))).toEqual([false, false, false]);
    expect(changeSummary({ decisions: [more] })).toBe('Exploratory picks were liked nearly as often as the rest: 5 of the 20 picks are exploratory now, instead of 4.');
    expect(changeSummary({ decisions: [fewer] })).toBe('Few exploratory picks were liked: 3 of the 20 picks are exploratory now, instead of 4.');
    expect(changeSummary({ decisions: [none] })).toBeNull();
  });
});

describe('trigger 1, the weight update', () => {
  const current = { content: 0.47, collaborative: 0.32, quality: 0.21 };
  const better = { content: 0.55, collaborative: 0.25, quality: 0.2 };
  const search = (gain: number) => ({
    modes: 3,
    current,
    best: better,
    train: { current: 0.3, best: 0.36 },
    fresh: { current: 0.3, best: 0.3 + gain },
  });
  /** A review whose picks tests have these lifts, with different titles shown at `shown` of the candidates. */
  const month = (lifts: number[], shown = 0.25) =>
    review({
      coverage: { value: shown, shown: Math.round(shown * 1000), pool: 1000 },
      modes: lifts.map((lift) => ({ ...modeCheck(backtest()), result: { ...modeCheck(backtest()).result!, lift } })),
    });
  const fourth = { number: 4, baseline: false };
  const context = (extra: Partial<WeightsContext> = {}): WeightsContext => ({
    newRatings: 3,
    last: month([0.12, 0.1]),
    satisfaction: [82, 80],
    search: search(0.04),
    ...extra,
  });

  it('works out the mean lift of the picks tests that ran', () => {
    expect(meanLift(month([0.1, 0.2]).modes)).toBeCloseTo(0.15, 9);
    expect(meanLift([{ ...modeCheck(backtest()), result: null }])).toBeNull();
  });

  it('searches after 25 new ratings, a low lift at two check-ins, or low satisfaction two months running, and adopts a balance 0.02 better', () => {
    expect(weightsDecision(month([0.1]), current, fourth, context({ newRatings: 25 }))).toMatchObject({
      trigger: 1,
      setting: 'weights',
      before: current,
      after: better,
      cause: 'ratings',
      held: null,
      lift: 0.1,
    });
    expect(weightsDecision(month([0.04, 0.02]), current, fourth, context({ last: month([0.03]) }))).toMatchObject({ cause: 'lift', after: better });
    expect(weightsDecision(month([0.1]), current, fourth, context({ satisfaction: [65, 69] }))).toMatchObject({ cause: 'satisfaction', after: better });
    // One low lift, one low month, or 24 ratings start nothing.
    expect(weightsDecision(month([0.04]), current, fourth, context({ newRatings: 24 }))).toMatchObject({ cause: 'none', after: current, search: null });
    expect(weightsDecision(month([0.1]), current, fourth, context({ satisfaction: [65, null] }))).toMatchObject({ cause: 'none' });
    expect(weightsDecision(month([0.1]), current, fourth, context({ satisfaction: [65, 75] }))).toMatchObject({ cause: 'none' });
  });

  it('keeps the weights when the best balance scores under 0.02 better, while variety is off target, with no test, or in a baseline month', () => {
    const go = { newRatings: 30 };
    expect(weightsDecision(month([0.1]), current, fourth, context({ ...go, search: search(0.019) }))).toMatchObject({ after: current, held: 'small-gain' });
    expect(weightsDecision(month([0.1]), current, fourth, context({ ...go, search: search(0.02) }))).toMatchObject({ after: better, held: null });
    expect(weightsDecision(month([0.1], 0.1), current, fourth, context(go))).toMatchObject({ after: current, held: 'coverage' });
    expect(weightsDecision(month([0.1], 0.45), current, fourth, context(go))).toMatchObject({ held: 'coverage' });
    expect(weightsDecision(month([0.1]), current, fourth, context({ ...go, search: null }))).toMatchObject({ after: current, held: 'no-search' });
    expect(weightsDecision(month([0.1]), current, { number: 2, baseline: true }, context(go))).toMatchObject({ after: current, held: 'baseline', cause: 'ratings' });
  });

  it('judges a change at the next check-in: undone if the lift fell below its value before, kept otherwise, with no search', () => {
    const change = weightsDecision(month([0.1]), current, fourth, context({ newRatings: 30 }));
    const last = { ...month([0.1]), decisions: [change] };
    expect(weightsDecision(month([0.08]), better, fourth, context({ newRatings: 40, last }))).toMatchObject({
      before: better,
      after: current,
      cause: 'rollback',
      lift: 0.08,
      earlierLift: 0.1,
      search: null,
    });
    expect(weightsDecision(month([0.1]), better, fourth, context({ newRatings: 40, last }))).toMatchObject({ after: better, cause: 'kept' });
    // An undo is not judged in its turn: the check-in after it searches as usual.
    const undo = weightsDecision(month([0.08]), better, fourth, context({ last }));
    expect(weightsDecision(month([0.05]), current, fourth, context({ newRatings: 30, last: { ...month([0.08]), decisions: [undo] } }))).toMatchObject({
      cause: 'ratings',
      after: better,
    });
  });

  it('gives the whole decision for every way through it', () => {
    const noTest = review({ modes: [{ ...modeCheck(backtest()), result: null }] });
    const at = (lift: number) => month([lift]);
    /** The decision with ratings enough to search, a lift of 0.10 now and 0.11 before, and the best balance adopted. */
    const whole = (extra: Partial<WeightsDecision> = {}): WeightsDecision => ({
      trigger: 1,
      setting: 'weights',
      before: current,
      after: better,
      cause: 'ratings',
      held: null,
      newRatings: 30,
      lift: 0.1,
      earlierLift: 0.11,
      satisfaction: [82, 80],
      search: search(0.04),
      review: 4,
      ...extra,
    });
    const decide = (now: Review, extra: Partial<WeightsContext> = {}, before: Balance = current, place = fourth) =>
      weightsDecision(now, before, place, context({ newRatings: 30, last: at(0.11), ...extra }));
    const nothing = { after: current, cause: 'none', search: null } as const;

    // What starts a search: 25 ratings, a lift under 0.05 twice, or satisfaction under 70 twice; each needs both of its numbers.
    expect(decide(at(0.1), { newRatings: 25 })).toEqual(whole({ newRatings: 25 }));
    expect(decide(at(0.1), { newRatings: 24 })).toEqual(whole({ newRatings: 24, ...nothing }));
    expect(decide(at(0.04), { newRatings: 3, last: at(0.03) })).toEqual(whole({ newRatings: 3, lift: 0.04, earlierLift: 0.03, cause: 'lift' }));
    expect(decide(at(0.04), { newRatings: 3, last: at(0.05) })).toEqual(whole({ newRatings: 3, lift: 0.04, earlierLift: 0.05, ...nothing }));
    expect(decide(at(0.05), { newRatings: 3, last: at(0.03) })).toEqual(whole({ newRatings: 3, lift: 0.05, earlierLift: 0.03, ...nothing }));
    expect(decide(noTest, { newRatings: 3, last: at(0.03) })).toEqual(whole({ newRatings: 3, lift: null, earlierLift: 0.03, ...nothing }));
    expect(decide(at(0.04), { newRatings: 3, last: null })).toEqual(whole({ newRatings: 3, lift: 0.04, earlierLift: null, ...nothing }));
    expect(decide(at(0.1), { newRatings: 3, satisfaction: [69, 65] })).toEqual(whole({ newRatings: 3, satisfaction: [69, 65], cause: 'satisfaction' }));
    for (const satisfaction of [[70, 65], [65, 70], [null, 60], [60, null]] as [number | null, number | null][]) {
      expect(decide(at(0.1), { newRatings: 3, satisfaction })).toEqual(whole({ newRatings: 3, satisfaction, ...nothing }));
    }

    // Why a search changes nothing, in turn: a baseline month, no test, too small a rise or the same balance, then variety off target.
    const baseline = { number: 2, baseline: true };
    expect(decide(month([0.1], 0.1), { search: null }, current, baseline)).toEqual(whole({ review: 2, after: current, held: 'baseline', search: null }));
    expect(decide(month([0.1], 0.1), { search: null })).toEqual(whole({ after: current, held: 'no-search', search: null }));
    expect(decide(month([0.1], 0.1), { search: search(0.019) })).toEqual(whole({ after: current, held: 'small-gain', search: search(0.019) }));
    const close = { ...search(0.04), best: { content: 0.474, collaborative: 0.317, quality: 0.209 } };
    expect(decide(at(0.1), { search: close })).toEqual(whole({ after: current, held: 'small-gain', search: close }));
    // 0.12 - 0.10 is a hair under 0.02 in floating point, and still counts as 0.02.
    const hair = { ...search(0.04), fresh: { current: 0.1, best: 0.12 } };
    expect(decide(at(0.1), { search: hair })).toEqual(whole({ search: hair }));
    const unknown = review({ coverage: { value: null, shown: 0, pool: 0 }, modes: at(0.1).modes });
    expect(decide(unknown)).toEqual(whole({ after: current, held: 'coverage' }));
    for (const [shown, held] of [[0.149, 'coverage'], [0.15, null], [0.4, null], [0.401, 'coverage']] as const) {
      expect(decide(month([0.1], shown))).toEqual(whole(held ? { after: current, held } : {}));
    }

    // The check-in after a change judges it, searching nothing: undone only when the lift fell below its value before the change.
    const changed = whole({ review: 3, lift: 0.1, earlierLift: 0.07 });
    const after = (decisions: Decision[] | undefined, now = at(0.08), extra: Partial<WeightsContext> = {}) =>
      decide(now, { last: { ...at(0.1), decisions }, ...extra }, better);
    const judged = (extra: Partial<WeightsDecision>) => whole({ before: better, after: better, cause: 'kept', search: null, lift: 0.08, earlierLift: 0.1, ...extra });
    expect(after([changed])).toEqual(judged({ after: current, cause: 'rollback' }));
    expect(after([changed], at(0.1))).toEqual(judged({ lift: 0.1 }));
    expect(after([changed], noTest)).toEqual(judged({ lift: null }));
    expect(after([{ ...changed, lift: null }])).toEqual(judged({}));
    const other: Decision = { trigger: 6, setting: 'exploratory_slots', before: 4, after: 5, cause: 'close', proposed: 5, held: null, earlier: 'same', review: 3 };
    expect(after([other, changed])).toEqual(judged({ after: current, cause: 'rollback' }));
    // An undo, a decision that changed nothing, another trigger's change, or no decisions at all: searched as usual.
    const back = { ...search(0.04), best: current };
    for (const decisions of [[{ ...changed, cause: 'rollback' }], [{ ...changed, after: current, before: current }], [other], undefined] as (Decision[] | undefined)[]) {
      expect(after(decisions, at(0.08), { search: back })).toEqual(whole({ before: better, after: current, lift: 0.08, earlierLift: 0.1, search: back }));
    }
  });

  it('says what it decided, with the numbers behind it', () => {
    const text = (decision: Decision) => decisionText(decision, review());
    expect(text(weightsDecision(month([0.1]), current, fourth, context({ newRatings: 30 })))).toBe(
      'Balance of the parts (trigger 1): the balance went from content 0.47, collaborative 0.32, quality 0.21 to content 0.55, collaborative 0.25, quality 0.20, because there are 30 new ratings since the check-ins began or the balance last changed (a search starts at 25), and the best balance within 0.10 of it, content 0.55, collaborative 0.25, quality 0.20, scored a precision of 0.34 on fresh draws, against 0.30 for the balance in force. The next check-in undoes it if the picks tests\' mean lift falls below +0.10.',
    );
    expect(text(weightsDecision(month([0.1]), current, fourth, context({ newRatings: 30, search: search(0.01) })))).toBe(
      'Balance of the parts (trigger 1): no change. There are 30 new ratings since the check-ins began or the balance last changed (a search starts at 25), so the balance was searched, and the best balance within 0.10 of it, content 0.55, collaborative 0.25, quality 0.20, scored a precision of 0.31 on fresh draws, against 0.30 for the balance in force; a change needs 0.02 higher.',
    );
    expect(text(weightsDecision(month([0.04]), current, fourth, context({ last: month([0.03]), search: null })))).toBe(
      "Balance of the parts (trigger 1): no change. The picks tests' mean lift was under 0.05 at two check-ins in a row (+0.03, then +0.04), but no picks test ran to search on.",
    );
    expect(text(weightsDecision(month([0.1]), current, { number: 1, baseline: true }, context({ satisfaction: [60, 65] })))).toBe(
      'Balance of the parts (trigger 1): no change, since this is baseline month 1 of 3. The satisfaction score was under 70 two months in a row (65, then 60), and the best balance within 0.10 of it, content 0.55, collaborative 0.25, quality 0.20, scored a precision of 0.34 on fresh draws, against 0.30 for the balance in force. From the fourth check-in on, a balance that scores 0.02 higher is adopted.',
    );
    expect(text(weightsDecision(month([0.1], 0.1), current, fourth, context({ newRatings: 30 })))).toContain(
      'but different titles shown were outside their targets, and a change waits until they are within them.',
    );
    expect(text(weightsDecision(month([0.1]), current, fourth, context({ satisfaction: [null, 80] })))).toBe(
      'Balance of the parts (trigger 1): no change, and no search: 3 new ratings (a search starts at 25), a mean lift of +0.10 (two check-ins in a row under 0.05 start one), and a satisfaction score not known for both of the two months before (two months under 70 start one). The balance stays at content 0.47, collaborative 0.32, quality 0.21.',
    );
    const change = weightsDecision(month([0.1]), current, fourth, context({ newRatings: 30 }));
    const last = { ...month([0.1]), decisions: [change] };
    expect(text(weightsDecision(month([0.08]), better, fourth, context({ last })))).toBe(
      "Balance of the parts (trigger 1): back to content 0.47, collaborative 0.32, quality 0.21, because the picks tests' mean lift fell to +0.08 after the last check-in's change, from +0.10 before it.",
    );
    expect(text(weightsDecision(month([0.12]), better, fourth, context({ last })))).toBe(
      "Balance of the parts (trigger 1): the last check-in's change to content 0.55, collaborative 0.25, quality 0.20 stays, because the picks tests' mean lift is +0.12, against +0.10 before the change.",
    );
  });

  it('rebuilds the picks when it changes the balance, and tells the card', () => {
    const change = weightsDecision(month([0.1]), current, fourth, context({ newRatings: 30 }));
    const undo = weightsDecision(month([0.08]), better, fourth, context({ last: { ...month([0.1]), decisions: [change] } }));
    const none = weightsDecision(month([0.1]), current, fourth, context());
    expect([change, undo, none].map((decision) => changedSettings({ decisions: [decision] }))).toEqual([true, true, false]);
    expect(changeSummary({ decisions: [change] })).toBe('The balance of the parts changed, to content 0.55, collaborative 0.25, quality 0.20: it scored higher on the picks tests.');
    expect(changeSummary({ decisions: [undo] })).toBe(
      'The last change to the balance of the parts made the picks tests worse, so it was undone: content 0.47, collaborative 0.32, quality 0.21.',
    );
    expect(changeSummary({ decisions: [none] })).toBeNull();
  });
});

describe('trigger 9, the score calibration', () => {
  const fit = (a: number, b: number, n = 120, liked = 0.3) => ({ a, b, n, liked });
  const first = { number: 1 };
  /** Predicts 0.8 for every pick, whatever its score. */
  const confident = () => 0.8;

  it('compares what the calibration in force predicted for the picks watched and rated with how many were liked', () => {
    const picks = [
      { mode: 'A' as const, profile: 0.7, liked: true },
      { mode: 'A' as const, profile: 0.6, liked: false },
      { mode: 'B' as const, profile: 0.5, liked: true }, // no calibration for B yet
      { mode: 'A' as const, profile: null, liked: true }, // no saved score
      { mode: 'A' as const, profile: 0.5, liked: null }, // not rated
    ];
    expect(calibrationDrift(picks, { A: { ...fit(0, 1), ratings: 40 } }, confident)).toEqual({ predicted: 0.8, actual: 0.5, n: 2 });
    expect(calibrationDrift(picks, {}, confident)).toEqual({ predicted: null, actual: null, n: 0 });
  });

  it('fits a rater the first time, and again after 10 new ratings of theirs', () => {
    const before = { A: { ...fit(-2, 4), ratings: 50 } };
    const none = { predicted: null, actual: null, n: 0 };
    const decision = calibrationDecision(before, first, { fits: { A: fit(-1, 3), B: fit(-2, 5), US: fit(-3, 6) }, ratings: { A: 59, B: 30, US: 80 }, drift: none });
    expect(decision).toMatchObject({ trigger: 9, setting: 'calibration', cause: 'refit', refit: ['B', 'US'], review: 1 });
    expect(decision.after).toEqual({ A: before.A, B: { ...fit(-2, 5), ratings: 30 }, US: { ...fit(-3, 6), ratings: 80 } });
    expect(calibrationDecision(before, first, { fits: { A: fit(-1, 3) }, ratings: { A: 60 }, drift: none })).toMatchObject({ refit: ['A'], cause: 'refit' });
    expect(calibrationDecision(before, first, { fits: { A: fit(-1, 3) }, ratings: { A: 59 }, drift: none })).toMatchObject({ refit: [], cause: 'none', after: before });
    expect(calibrationDecision(before, first, { fits: {}, ratings: { A: 90 }, drift: none })).toMatchObject({ refit: [], cause: 'no-data' });
  });

  it('refits everyone when the picks were liked more than 15 points more or less often than predicted', () => {
    const before = { A: { ...fit(-2, 4), ratings: 50 }, US: { ...fit(-2, 4), ratings: 70 } };
    const fits = { A: fit(-1, 3), US: fit(-3, 6) };
    const ratings = { A: 51, US: 71 };
    expect(calibrationDecision(before, first, { fits, ratings, drift: { predicted: 0.6, actual: 0.4, n: 5 } })).toMatchObject({ cause: 'drift', refit: ['A', 'US'] });
    expect(calibrationDecision(before, first, { fits, ratings, drift: { predicted: 0.6, actual: 0.45, n: 5 } })).toMatchObject({ cause: 'none', refit: [] });
  });

  it('says what it decided, with the numbers behind it, and changes nothing the picks or the card show', () => {
    const names = { A: 'Sam', B: 'Alex' };
    const text = (decision: Decision) => decisionText(decision, review(), names);
    const drift = calibrationDecision({ A: { ...fit(-2, 4), ratings: 50 } }, first, {
      fits: { A: fit(-1, 3, 140, 0.35), B: fit(-2, 5, 90, 0.25) },
      ratings: { A: 52, B: 30 },
      drift: { predicted: 0.62, actual: 0.4, n: 5 },
    });
    expect(text(drift)).toBe(
      'Score calibration (trigger 9): refitted for Sam and Alex, because the picks watched and rated were expected to be liked 62% of the time and 40% were (5 picks), more than 15 points apart. Fitted on the picks tests\' hidden titles: Sam 35% liked of 140, Alex 25% liked of 90.',
    );
    const refit = calibrationDecision({}, first, { fits: { US: fit(-3, 6, 200, 0.3) }, ratings: { US: 80 }, drift: { predicted: null, actual: null, n: 0 } });
    expect(text(refit)).toBe(
      "Score calibration (trigger 9): fitted for Together, a first fit or 10 or more new ratings since the last, on the picks tests' hidden titles: Together 30% liked of 200.",
    );
    const none = calibrationDecision({ A: { ...fit(-2, 4), ratings: 50 } }, first, { fits: { A: fit(-1, 3) }, ratings: { A: 52 }, drift: { predicted: 0.5, actual: 0.4, n: 3 } });
    expect(text(none)).toBe(
      'Score calibration (trigger 9): no refit. Nobody has 10 new ratings since their last fit, and the picks watched and rated were expected to be liked 50% of the time and 40% were (3 picks), within 15 points.',
    );
    expect(text(calibrationDecision({}, first, { fits: {}, ratings: {}, drift: { predicted: null, actual: null, n: 0 } }))).toBe(
      'Score calibration (trigger 9): no fit, because no picks test ran to fit it on.',
    );
    expect([drift, refit, none].map((decision) => isChange(decision))).toEqual([true, true, false]);
    expect(changedSettings({ decisions: [drift, refit] })).toBe(false);
    expect(changeSummary({ decisions: [drift, refit] })).toBeNull();
  });
});
