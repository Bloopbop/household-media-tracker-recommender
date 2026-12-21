// Score calibration (spec, section 3, Scoring): each rater's profile score
// mapped to the probability of a liked rating, a two-parameter logistic
// P(liked) = 1 / (1 + e^-(a + b × score)), where liked means at or above that
// rater's liked point. Pure, unit tested.
//
// It is fitted on the monthly picks tests' hidden titles: each was scored by a
// profile built without it, among taste-neutral candidates, so the scores are
// the kind the picks get, and the fit is not flattered by titles scoring
// themselves. The check-in refits a rater after 10 new ratings, and everyone at
// once when trigger 9 finds the picks watched liked more or less often than
// the calibration predicted. Nothing ranks by it yet: the stage 2 veto, which
// waits for trigger 7, is what it is for.

export interface Fit {
  /** Intercept and slope of the logistic. */
  a: number;
  b: number;
  /** Scored titles it was fitted on, and the liked share among them. */
  n: number;
  liked: number;
}

export const CALIBRATION = {
  /** Scored titles a fit needs, with at least a few liked and a few not. */
  minPairs: 20,
  minEach: 3,
  /** New ratings by a rater that call for a refit (spec, section 4, Scheduled maintenance). */
  refitRatings: 10,
  /** Predicted and actual liked rates further apart than this refit everyone (trigger 9). */
  drift: 0.15,
} as const;

/** A light pull of both parameters toward 0, so a sample that one score separates cleanly still gives a finite fit. */
const RIDGE = 0.01;

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** The probability of a liked rating for a profile score, under a fit. */
export function calibrated(fit: Pick<Fit, 'a' | 'b'>, score: number): number {
  return sigmoid(fit.a + fit.b * score);
}

/**
 * Fits the logistic by Newton's method (iteratively reweighted least squares)
 * on scored titles and whether each was liked. Null with too few titles, or
 * too few liked or not liked to say anything.
 */
export function fitCalibration(pairs: readonly { score: number; liked: boolean }[]): Fit | null {
  const n = pairs.length;
  const liked = pairs.filter((pair) => pair.liked).length;
  if (n < CALIBRATION.minPairs || liked < CALIBRATION.minEach || n - liked < CALIBRATION.minEach) return null;
  let a = Math.log(liked / (n - liked));
  let b = 0;
  for (let step = 0; step < 50; step++) {
    // Gradient and Hessian of the penalised log-likelihood.
    let ga = -RIDGE * a;
    let gb = -RIDGE * b;
    let haa = RIDGE;
    let hab = 0;
    let hbb = RIDGE;
    for (const { score, liked: y } of pairs) {
      const p = sigmoid(a + b * score);
      const w = p * (1 - p);
      const r = (y ? 1 : 0) - p;
      ga += r;
      gb += r * score;
      haa += w;
      hab += w * score;
      hbb += w * score * score;
    }
    const det = haa * hbb - hab * hab;
    if (!(det > 1e-12)) break;
    const da = (hbb * ga - hab * gb) / det;
    const db = (haa * gb - hab * ga) / det;
    a += da;
    b += db;
    if (Math.abs(da) < 1e-9 && Math.abs(db) < 1e-9) break;
  }
  return Number.isFinite(a) && Number.isFinite(b) ? { a, b, n, liked: liked / n } : null;
}

/** The sum of a pick's saved contributions: its blended profile score, before availability. Null when there are none. */
export function profileScore(evidence: string | null): number | null {
  if (!evidence) return null;
  try {
    const contributions = (JSON.parse(evidence) as { contributions?: Record<string, number> }).contributions;
    const values = Object.values(contributions ?? {}).filter((value): value is number => typeof value === 'number');
    return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
  } catch {
    return null;
  }
}
