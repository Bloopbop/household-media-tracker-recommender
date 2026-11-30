// The monthly check-in's numbers, on hand-written values.

import { describe, expect, it } from 'vitest';
import type { ModeBacktest } from './backtest';
import {
  baselineOf,
  baseRate,
  coverage,
  genreConcentration,
  lines,
  modeCheck,
  monthBounds,
  monthKey,
  pickRates,
  previousMonth,
  REVIEW_VERSION,
  reviewDue,
  seedFor,
  share,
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
      measures: { model: measure(0.31, 0.5), baseline: measure(0.19, 0.3), content: measure(0.2, 0.3), collaborative: measure(0.1, 0.2) },
    },
    lift: 0.12,
    tuned: { weights: { content: 0.5, collaborative: 0.25, quality: 0.2, partner: 0.05 }, train: 0.3, fresh: 0.32, freshBaseline: 0.2, freshLift: 0.12 },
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
