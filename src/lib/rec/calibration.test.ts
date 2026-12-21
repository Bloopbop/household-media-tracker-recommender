// The score calibration, on hand-made scores.

import { describe, expect, it } from 'vitest';
import { calibrated, CALIBRATION, fitCalibration, profileScore } from './calibration';
import { seededRandom } from './random';

/** Scores spread over 0 to 1, each liked with the probability a known logistic gives it. */
function sample(a: number, b: number, n: number, seed = 7) {
  const random = seededRandom(seed);
  return Array.from({ length: n }, (_, index) => {
    const score = (index + 0.5) / n;
    return { score, liked: random() < 1 / (1 + Math.exp(-(a + b * score))) };
  });
}

describe('the score calibration', () => {
  it('finds the logistic behind the ratings', () => {
    const fit = fitCalibration(sample(-3, 5, 4000))!;
    expect(fit.a).toBeCloseTo(-3, 0);
    expect(fit.b).toBeCloseTo(5, 0);
    expect(fit.n).toBe(4000);
    expect(calibrated(fit, 0.6)).toBeCloseTo(0.5, 1);
  });

  it('turns a higher score into a higher chance of a liked rating', () => {
    const fit = fitCalibration(sample(-2, 4, 300))!;
    expect(calibrated(fit, 0.2)).toBeLessThan(calibrated(fit, 0.5));
    expect(calibrated(fit, 0.5)).toBeLessThan(calibrated(fit, 0.9));
  });

  it('gives a finite fit when one score separates liked from not', () => {
    const pairs = Array.from({ length: 40 }, (_, index) => ({ score: index / 40, liked: index >= 30 }));
    const fit = fitCalibration(pairs)!;
    expect(Number.isFinite(fit.a) && Number.isFinite(fit.b)).toBe(true);
    expect(calibrated(fit, 0.9)).toBeGreaterThan(0.9);
    expect(calibrated(fit, 0.1)).toBeLessThan(0.1);
  });

  it('fits nothing with too few titles, or too few liked or not liked', () => {
    expect(fitCalibration(sample(-2, 4, CALIBRATION.minPairs - 1))).toBeNull();
    expect(fitCalibration(Array.from({ length: 50 }, (_, index) => ({ score: index / 50, liked: index < 2 })))).toBeNull();
    expect(fitCalibration(Array.from({ length: 50 }, (_, index) => ({ score: index / 50, liked: index > 1 })))).toBeNull();
  });

  it('reads a pick’s profile score from its saved contributions', () => {
    expect(profileScore(JSON.stringify({ contributions: { content: 0.3, collaborative: 0.2, quality: 0.1 } }))).toBeCloseTo(0.6, 9);
    expect(profileScore(JSON.stringify({ contributions: {} }))).toBeNull();
    expect(profileScore(null)).toBeNull();
    expect(profileScore('not json')).toBeNull();
  });
});
