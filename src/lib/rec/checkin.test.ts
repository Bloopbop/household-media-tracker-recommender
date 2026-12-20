// The monthly check-in's numbers, on hand-written values.

import { describe, expect, it } from 'vitest';
import type { ModeBacktest } from './backtest';
import {
  backupReminder,
  baselineOf,
  baseRate,
  cardMonth,
  changedSettings,
  changeSummary,
  coverage,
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
  type Decision,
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
  const month = (shown: number | null, genre: number | null) => ({
    coverage: { value: shown, shown: shown == null ? 0 : Math.round(shown * 1000), pool: 1000 },
    genre: { value: genre, impressions: genre == null ? 0 : 100, genre: genre == null ? null : 'Drama' },
  });
  const fourth = { number: 4, baseline: false };
  const decide = (shown: number | null, genre: number | null, before: number = RELEVANCE.start, place = fourth) =>
    diversityDecision(month(shown, genre), before, place);

  it('lowers the relevance weight a step when few different titles were shown, or one genre took most of them', () => {
    expect(decide(0.04, 0.3)).toMatchObject({ trigger: 5, setting: 'relevance', before: 0.7, after: 0.6, cause: 'coverage-low', proposed: 0.6, held: null, review: 4 });
    expect(decide(0.2, 0.55)).toMatchObject({ after: 0.6, cause: 'genre-high' });
    expect(decide(0.1, 0.55)).toMatchObject({ after: 0.6, cause: 'both' });
    expect(decide(0.04, null)).toMatchObject({ after: 0.6, cause: 'coverage-low' });
  });

  it('raises it a step when more than 40% of the candidates were shown', () => {
    expect(decide(0.45, 0.3)).toMatchObject({ before: 0.7, after: 0.8, cause: 'coverage-high', proposed: 0.8, held: null });
  });

  it('leaves it alone inside the targets, at the targets themselves, and with nothing shown', () => {
    for (const [shown, genre] of [
      [0.2, 0.3],
      [0.15, 0.4],
      [0.4, 0.4],
    ] as const) {
      expect(decide(shown, genre)).toMatchObject({ after: 0.7, cause: 'in-band', proposed: null, held: null });
    }
    expect(decide(null, null)).toMatchObject({ after: 0.7, cause: 'no-data', proposed: null, held: null });
  });

  it('changes nothing when the two numbers pull opposite ways', () => {
    expect(decide(0.5, 0.6)).toMatchObject({ after: 0.7, cause: 'opposed', proposed: null, held: null });
  });

  it('only says what it would do in a baseline month', () => {
    expect(decide(0.04, 0.3, 0.7, { number: 2, baseline: true })).toMatchObject({ after: 0.7, proposed: 0.6, held: 'baseline', review: 2 });
  });

  it('keeps between 0.5 and 0.9, a step at a time, without drifting from rounding', () => {
    expect(decide(0.04, 0.3, 0.5)).toMatchObject({ after: 0.5, proposed: 0.5, held: 'floor' });
    expect(decide(0.45, 0.3, 0.9)).toMatchObject({ after: 0.9, proposed: 0.9, held: 'ceiling' });
    let value: number = RELEVANCE.start;
    const path: number[] = [];
    for (let i = 0; i < 4; i++) path.push((value = decide(0.04, 0.3, value).after));
    expect(path).toEqual([0.6, 0.5, 0.5, 0.5]);
    for (let i = 0; i < 5; i++) path.push((value = decide(0.45, 0.3, value).after));
    expect(path.slice(4)).toEqual([0.6, 0.7, 0.8, 0.9, 0.9]);
  });

  it('says in plain words what changed and why', () => {
    const low = month(0.04, 0.3);
    expect(decisionText(diversityDecision(low, 0.7, fourth), low)).toBe(
      'Variety of the picks (trigger 5): the relevance weight went from 0.70 to 0.60, because only 4% of the candidates were shown (target 15% or more). Lower means more variety.',
    );
    const high = month(0.45, 0.3);
    expect(decisionText(diversityDecision(high, 0.7, fourth), high)).toBe(
      'Variety of the picks (trigger 5): the relevance weight went from 0.70 to 0.80, because 45% of the candidates were shown (target 40% or fewer). Higher means picks closer to your taste.',
    );
    const both = month(0.1, 0.55);
    expect(decisionText(diversityDecision(both, 0.7, fourth), both)).toContain(
      'because only 10% of the candidates were shown (target 15% or more), and 55% of what was shown was Drama (target 40% or lower).',
    );
  });

  it('says what a baseline month, a bound, or numbers on target leave unchanged', () => {
    const low = month(0.04, 0.3);
    expect(decisionText(diversityDecision(low, 0.7, { number: 1, baseline: true }), low)).toBe(
      'Variety of the picks (trigger 5): no change, since this is baseline month 1 of 3. Outside one, the relevance weight would go from 0.70 to 0.60, because only 4% of the candidates were shown (target 15% or more).',
    );
    expect(decisionText(diversityDecision(low, 0.5, fourth), low)).toBe(
      'Variety of the picks (trigger 5): no change. Only 4% of the candidates were shown (target 15% or more), but the relevance weight is already at its lowest, 0.50.',
    );
    const high = month(0.45, 0.3);
    expect(decisionText(diversityDecision(high, 0.9, fourth), high)).toContain('already at its highest, 0.90.');
    const fine = month(0.2, 0.3);
    expect(decisionText(diversityDecision(fine, 0.6, fourth), fine)).toBe(
      'Variety of the picks (trigger 5): no change, because different titles shown and the most-shown genre were within their targets. The relevance weight stays at 0.60.',
    );
    const opposed = month(0.5, 0.6);
    expect(decisionText(diversityDecision(opposed, 0.7, fourth), opposed)).toContain('one calls for less variety and the other for more');
    const none = month(null, null);
    expect(decisionText(diversityDecision(none, 0.7, fourth), none)).toContain('because no picks were shown in the month.');
  });

  it('lists the changes made, and says when a check-in was made before the app could adjust itself', () => {
    const low = month(0.04, 0.3);
    const decision: Decision = diversityDecision(low, 0.7, fourth);
    expect(decisionLines({ ...low, decisions: [decision] })).toEqual([decisionText(decision, low)]);
    expect(decisionLines({ ...low, decisions: [] })).toEqual(['None.']);
    expect(decisionLines(low)[0]).toMatch(/^None recorded\. This check-in was made before the app could adjust itself/);
  });

  it('tells the card on For you about a change, and only a change', () => {
    const lower = diversityDecision(month(0.04, 0.3), 0.7, fourth);
    const higher = diversityDecision(month(0.45, 0.3), 0.7, fourth);
    const held = diversityDecision(month(0.04, 0.3), 0.7, { number: 3, baseline: true });
    expect(changeSummary({ decisions: [lower] })).toBe('The picks will vary more: the relevance weight went from 0.70 to 0.60.');
    expect(changeSummary({ decisions: [higher] })).toBe('The picks will follow your taste more closely: the relevance weight went from 0.70 to 0.80.');
    expect(changeSummary({ decisions: [held] })).toBeNull();
    expect(changeSummary({})).toBeNull();
    expect([changedSettings({ decisions: [lower] }), changedSettings({ decisions: [held] }), changedSettings({})]).toEqual([true, false, false]);
  });

  it('puts the changes made at the end of the results to paste', () => {
    const base = review();
    const decision = diversityDecision(base, 0.7, { number: 1, baseline: true });
    const textLines = resultsText({ ...base, decisions: [decision] }, names).split('\n');
    expect(textLines.at(-1)).toBe(`Changes made: ${decisionText(decision, base)}`);
    expect(resultsText(base, names).split('\n').at(-1)).toMatch(/^Changes made: None recorded\./);
  });
});
