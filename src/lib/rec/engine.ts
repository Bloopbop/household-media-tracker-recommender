// Builds a slate of picks for each mode (spec, section 3, steps 2 to 7):
// filter per mode, score the four components, adjust for availability,
// diversify, fill the exploratory slots and explain each pick. The ranked
// places alternate between the recommender and review scores alone (see
// interleave.ts). Pure, unit tested; the caller loads the data and saves the
// result.

import type { ProfileId } from '../types';
import type { FeatureRow } from './features';
import { arrange, daySeed, teamDraft, type DraftArm } from './interleave';
import { buildProfile, explicitRating, hasSeen, peopleIn, type Profile } from './profile';
import { seededRandom } from './random';
import { reasonFor } from './reasons';
import {
  availability,
  blend,
  buildCfIndex,
  externalScores,
  quality,
  toPercentiles,
  type CfEntry,
  type ExternalScores,
} from './score';
import {
  MODES,
  type Arm,
  type Components,
  type Eligibility,
  type LibraryTitle,
  type Mode,
  type RecInput,
  type SlatePick,
  type SlateResult,
  type Weights,
} from './types';
import { dot, dotDense, VectorSpace } from './vectors';

/** Changes whenever scoring changes, so saved slates are rebuilt. */
export const MODEL_VERSION = 'p2.3';
export const SLATE_SIZE = 20;
/**
 * Positions (1-based) held for a slate's exploratory picks, spread evenly with
 * the last at 20: 5, 10, 15 and 20 for the 4 a slate starts with (spec,
 * section 3), and as many as the monthly check-in sets (trigger 6).
 */
export function explorePositions(slots: number, size = SLATE_SIZE): number[] {
  const count = Math.max(0, Math.min(size, Math.round(slots)));
  return Array.from({ length: count }, (_, index) => Math.round((size * (index + 1)) / count));
}
export const RESERVE_SIZE = 20;
const MMR_TOP = 100;
const MAX_PER_FRANCHISE = 2;
const MAX_PER_GENRE = 8;
const MAX_REWATCH = 2;
/** A cold exploratory pick must be in the top quarter of candidates for content. */
const EXPLORE_MIN_CONTENT = 0.75;
const COLD_IMDB_VOTES = 1000;
export const COLD_PROFILE_RATINGS = 30;
export const TOP_CANDIDATES = 300;

export interface Context {
  input: RecInput;
  space: VectorSpace;
  /** Library titles by key. */
  library: Map<string, LibraryTitle>;
}

export function createContext(input: RecInput): Context {
  const library = new Map<string, LibraryTitle>();
  for (const title of input.library) if (title.key) library.set(title.key, title);
  return { input, space: new VectorSpace(input.features.values()), library };
}

/** The partner component waits for stage 2: 30 ratings of each person's own (spec, trigger 7). */
export const activeWeights = (weights: Weights): Weights => ({ ...weights, partner: 0 });

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** Whether, and how, a library title may be shown in a mode (spec: household aggregation). */
export function eligibility(title: LibraryTitle, mode: Mode): Eligibility {
  const people = peopleIn(mode);
  const statuses = people.map((person) => title.states[person]?.status);
  // Dropped or not interested is a veto; a series in progress belongs to the Continue row.
  if (statuses.some((status) => status === 'not_interested' || status === 'dropped' || status === 'watching')) {
    return { type: 'excluded' };
  }
  const seen = people.filter((person) => hasSeen(title, person));
  if (seen.length === 0) return { type: 'new' };
  if (!seen.every((person) => title.states[person]?.rewatch)) return { type: 'excluded' };
  const own = (person: ProfileId) => (title.ratings[person] ?? title.ratings.US)?.score;
  const score =
    mode !== 'US'
      ? explicitRating(title, mode)?.score
      : seen.length === 2
        ? (title.ratings.US?.score ?? own('A') ?? own('B'))
        : own(seen[0]);
  return { type: 'rewatch', score: score ?? 8, seenBy: seen };
}

export interface ComponentScores {
  components: Components;
  cf: CfEntry | undefined;
  external: ExternalScores;
}

/**
 * The raw parts for one title, before they become percentiles: content is
 * the cosine with the taste centroid, collaborative the signed sum from TMDB
 * recommendation lists (0 when no rated title lists it), quality 0 to 1.
 * qualityFrom 'tmdb' leaves out the OMDb scores: the backtest uses it,
 * because every library title has OMDb scores and most pool titles do not,
 * which would tilt both rankings toward the library titles.
 */
export function componentScores(
  ctx: Context,
  profile: Profile,
  cfIndex: Map<string, CfEntry>,
  feature: FeatureRow,
  qualityFrom: 'all' | 'tmdb' = 'all',
): ComponentScores {
  const vector = ctx.space.vector(feature.key);
  const content = vector && profile.norm > 0 ? dotDense(vector, profile.centroid) / profile.norm : undefined;
  const cf = cfIndex.get(feature.key);
  const external = externalScores(feature, qualityFrom === 'all' ? ctx.input.omdb.get(feature.key) : undefined);
  return { components: { content, collaborative: cf?.sum ?? 0, quality: quality(external) }, cf, external };
}

interface Scored extends ComponentScores {
  feature: FeatureRow;
  /** Which ranking placed it; set when the slate is drawn. */
  arm?: Arm;
  titleId: string | null;
  score: number;
  contributions: Components;
  weights: Components;
  cold: boolean;
  rewatch: ProfileId[] | null;
  availability: { factor: number; label: string };
  /** The score used for ranking: blend (or exploratory score, or real rating) times availability. */
  final: number;
}

/** The genres the viewer watches most: the top `count` by how many of their titles carry each. */
function usualGenres(profile: Profile, features: Map<string, FeatureRow>, count: number): Set<string> {
  const seen = new Map<string, number>();
  for (const entry of profile.entries) {
    if (entry.titleId == null) continue; // known only from a reaction, not watched
    for (const genre of features.get(entry.key)?.genres ?? []) seen.set(genre, (seen.get(genre) ?? 0) + 1);
  }
  return new Set([...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, count).map(([genre]) => genre));
}

/** Genres whose titles the viewer rates, on average, at or below their disliked point. */
function dislikedGenres(profile: Profile, features: Map<string, FeatureRow>): Set<string> {
  const totals = new Map<string, { sum: number; n: number }>();
  for (const entry of profile.entries) {
    if (!entry.explicit) continue;
    for (const genre of features.get(entry.key)?.genres ?? []) {
      const total = totals.get(genre) ?? { sum: 0, n: 0 };
      total.sum += entry.value;
      total.n++;
      totals.set(genre, total);
    }
  }
  return new Set([...totals.entries()].filter(([, total]) => total.sum / total.n <= profile.points.disliked).map(([genre]) => genre));
}

class Caps {
  private franchise = new Map<number, number>();
  private genre = new Map<string, number>();
  private rewatches = 0;
  /** Set when too few titles fit: the genre cap gives way so the slate can still fill. */
  relaxGenre = false;

  fits(item: Scored): boolean {
    const collection = item.feature.collection;
    if (collection != null && (this.franchise.get(collection) ?? 0) >= MAX_PER_FRANCHISE) return false;
    const genre = item.feature.genres[0];
    if (!this.relaxGenre && genre && (this.genre.get(genre) ?? 0) >= MAX_PER_GENRE) return false;
    return !(item.rewatch && this.rewatches >= MAX_REWATCH);
  }

  add(item: Scored): void {
    const collection = item.feature.collection;
    if (collection != null) this.franchise.set(collection, (this.franchise.get(collection) ?? 0) + 1);
    const genre = item.feature.genres[0];
    if (genre) this.genre.set(genre, (this.genre.get(genre) ?? 0) + 1);
    if (item.rewatch) this.rewatches++;
  }
}

function scoreAll(ctx: Context, mode: Mode, profile: Profile): { ranked: Scored[]; cold: Scored[]; cfIndex: Map<string, CfEntry> } {
  const { input } = ctx;
  const cfIndex = buildCfIndex(profile, input.features, input.now);
  const weights = activeWeights(input.weights);
  const services = input.services ? new Set(input.services) : null;

  // First the raw parts of every candidate in this mode, then percentiles among them.
  const raw: { feature: FeatureRow; title: LibraryTitle | undefined; allowed: Eligibility; scores: ComponentScores; components: Components }[] = [];
  const hidden = input.feedback[mode].hidden;
  for (const key of new Set([...input.pool.keys(), ...ctx.library.keys()])) {
    if (hidden.has(key)) continue;
    const feature = input.features.get(key);
    if (!feature) continue;
    const title = ctx.library.get(key);
    const allowed: Eligibility = title ? eligibility(title, mode) : { type: 'new' };
    if (allowed.type === 'excluded') continue;
    const scores = componentScores(ctx, profile, cfIndex, feature);
    raw.push({ feature, title, allowed, scores, components: { ...scores.components } });
  }
  toPercentiles(raw);

  const ranked: Scored[] = [];
  const cold: Scored[] = [];
  for (const { feature, title, allowed, scores, components } of raw) {
    const mixed = blend(components, weights);
    if (!mixed) continue;
    const offer = availability(feature.offers, input.region, services);
    const isRewatch = allowed.type === 'rewatch';
    const omdb = input.omdb.get(feature.key);
    const isCold = !isRewatch && !scores.cf && (!omdb || (omdb.imdbVotes ?? 0) < COLD_IMDB_VOTES);
    const base =
      allowed.type === 'rewatch'
        ? clamp01((allowed.score - 1) / 9)
        : isCold
          ? 0.7 * (components.content ?? 0.5) + 0.3 * (components.quality ?? 0.5)
          : mixed.score;
    const item: Scored = {
      ...scores,
      components,
      feature,
      titleId: title?.id ?? null,
      score: base,
      contributions: mixed.contributions,
      weights: mixed.weights,
      cold: isCold,
      rewatch: allowed.type === 'rewatch' ? allowed.seenBy : null,
      availability: offer,
      final: base * offer.factor,
    };
    (isCold ? cold : ranked).push(item);
  }
  const order = (a: Scored, b: Scored) => b.final - a.final || a.feature.key.localeCompare(b.feature.key);
  ranked.sort(order);
  cold.sort(order);
  return { ranked, cold, cfIndex };
}

/**
 * The recommender's own order: maximal marginal relevance over the top 100, so
 * near-duplicates do not crowd the top; the rest follow by score. The relevance
 * weight (0.7 to start; the monthly check-in moves it, trigger 5) is how much a
 * title's score counts against its likeness to the titles placed above it.
 */
function mmrOrder(ranked: Scored[], similarity: (a: Scored, b: Scored) => number, relevance: number): Scored[] {
  const top = ranked.slice(0, MMR_TOP);
  const penalty = new Float64Array(top.length);
  const done = new Uint8Array(top.length);
  const order: Scored[] = [];
  for (let step = 0; step < top.length; step++) {
    let best = -1;
    let bestValue = -Infinity;
    for (let index = 0; index < top.length; index++) {
      if (done[index]) continue;
      const value = relevance * top[index].final - (1 - relevance) * penalty[index];
      if (value > bestValue) {
        bestValue = value;
        best = index;
      }
    }
    done[best] = 1;
    order.push(top[best]);
    for (let index = 0; index < top.length; index++) {
      if (!done[index]) penalty[index] = Math.max(penalty[index], similarity(top[index], top[best]));
    }
  }
  return [...order, ...ranked.slice(MMR_TOP)];
}

/** Review scores alone: the best-reviewed candidates first, with the same availability adjustment. */
function reviewsOrder(ranked: Scored[]): Scored[] {
  const value = (item: Scored) => (item.components.quality ?? 0) * item.availability.factor;
  return [...ranked].sort((a, b) => value(b) - value(a) || a.feature.key.localeCompare(b.feature.key));
}

export function buildSlate(ctx: Context, mode: Mode): SlateResult {
  const { input, space } = ctx;
  const feedback = input.feedback[mode];
  const profile = buildProfile(input.library, mode, space, input.now, new Set(), feedback);
  const { ranked, cold, cfIndex } = scoreAll(ctx, mode, profile);
  const similarity = (a: Scored, b: Scored) => {
    const va = space.vector(a.feature.key);
    const vb = space.vector(b.feature.key);
    return va && vb ? dot(va, vb) : 0;
  };

  // Ranked places: the recommender and review scores alone take turns, within the caps.
  const caps = new Caps();
  const taken = new Set<string>();
  const draft = teamDraft<Scored>(
    { model: mmrOrder(ranked, similarity, input.relevance), reviews: reviewsOrder(ranked) },
    {
      key: (item) => item.feature.key,
      fits: (item) => caps.fits(item),
      add: (item) => caps.add(item),
      random: seededRandom(daySeed(input.now, mode)),
      taken,
    },
  );
  const chosen: Scored[] = [];
  const pickRanked = (count: number) => {
    for (const { item, arm } of draft.take(count)) {
      item.arm = arm satisfies DraftArm;
      chosen.push(item);
    }
  };
  const positions = explorePositions(input.exploratorySlots);
  pickRanked(SLATE_SIZE - positions.length);

  // Exploratory picks: cold titles that match the taste; then well-reviewed
  // titles from genres outside the viewer's top five.
  const usual = usualGenres(profile, input.features, 5);
  const disliked = dislikedGenres(profile, input.features);
  const exploratory: { item: Scored; kind: 'cold' | 'outside' }[] = [];
  const pickExploratory = (limit: number) => {
    const before = exploratory.length;
    const room = () => exploratory.length - before < limit;
    for (const item of cold) {
      if (!room()) return;
      if (taken.has(item.feature.key)) continue;
      if ((item.components.content ?? 0) >= EXPLORE_MIN_CONTENT && caps.fits(item)) {
        exploratory.push({ item, kind: 'cold' });
        taken.add(item.feature.key);
        caps.add(item);
      }
    }
    // Outside the five genres the viewer watches most, and not one they rate poorly.
    const outside = [...ranked, ...cold]
      .filter((item) => !taken.has(item.feature.key) && !item.rewatch && item.components.quality != null)
      .filter((item) => item.feature.genres.length > 0 && !usual.has(item.feature.genres[0]) && !disliked.has(item.feature.genres[0]))
      .sort((a, b) => (b.components.quality ?? 0) * b.availability.factor - (a.components.quality ?? 0) * a.availability.factor);
    for (const item of outside) {
      if (!room()) return;
      if (caps.fits(item)) {
        exploratory.push({ item, kind: 'outside' });
        taken.add(item.feature.key);
        caps.add(item);
      }
    }
  };
  pickExploratory(positions.length);

  // Exploratory slots nobody could fill go to ranked picks.
  pickRanked(positions.length - exploratory.length);

  // Still short: let the genre cap give way rather than show fewer picks.
  if (chosen.length + exploratory.length < SLATE_SIZE) {
    caps.relaxGenre = true;
    pickExploratory(positions.length - exploratory.length);
    pickRanked(SLATE_SIZE - chosen.length - exploratory.length);
  }

  // Reserves refill places as picks leave: ranked ones continue the same
  // alternation, exploratory ones refill exploratory places.
  const visibleExploratory = exploratory.length;
  pickRanked(RESERVE_SIZE);
  if (visibleExploratory === positions.length) pickExploratory(positions.length);
  for (const entry of exploratory) entry.item.arm = 'explore';

  const kinds = new Map(exploratory.map((entry) => [entry.item.feature.key, entry.kind]));
  const all = [
    ...chosen.map((item) => ({ key: item.feature.key, exploratory: false, item })),
    ...exploratory.map((entry) => ({ key: entry.item.feature.key, exploratory: true, item: entry.item })),
  ];
  const visible = arrange(
    [...all.filter((entry) => !entry.exploratory), ...all.filter((entry) => entry.exploratory).slice(0, visibleExploratory)],
    new Set(),
    SLATE_SIZE,
    positions,
  );
  const shown = new Set(visible.map((entry) => entry.key));
  const reserve = all.filter((entry) => !shown.has(entry.key));

  const cited = new Map<string, number>();
  const toPick = (item: Scored, kind: 'cold' | 'outside' | null): SlatePick => {
    const reason = reasonFor({
      cited,
      mode,
      names: input.names,
      key: item.feature.key,
      feature: item.feature,
      space,
      profile,
      contributions: item.contributions,
      cf: cfIndex.get(item.feature.key),
      external: item.external,
      exploratory: kind,
      rewatch: item.rewatch,
    });
    return {
      key: item.feature.key,
      arm: item.arm ?? 'model',
      titleId: item.titleId,
      kind: item.feature.kind,
      name: item.feature.name,
      year: item.feature.year,
      posterPath: item.feature.posterPath,
      score: item.final,
      components: item.components,
      availability: item.availability.factor,
      exploratory: kind !== null,
      rewatch: item.rewatch !== null,
      reason: reason.text,
      evidence: {
        seeds: reason.seeds,
        recommendedBy: reason.recommendedBy,
        external: item.external,
        availability: item.availability,
        contributions: item.contributions,
        weights: item.weights,
        template: reason.template,
        ...(item.rewatch ? { seenBy: item.rewatch } : {}),
      },
    };
  };

  const topCandidates = [...ranked, ...cold]
    .filter((item) => !item.titleId)
    .sort((a, b) => b.final - a.final)
    .slice(0, TOP_CANDIDATES)
    .map((item) => item.feature.key);

  return {
    mode,
    picks: visible.map((entry) => toPick(entry.item, entry.exploratory ? (kinds.get(entry.key) ?? 'cold') : null)),
    reserve: reserve.map((entry) => toPick(entry.item, entry.exploratory ? (kinds.get(entry.key) ?? 'cold') : null)),
    stats: {
      candidates: ranked.length + cold.length,
      ratings: profile.ratings,
      coldProfile: profile.ratings < COLD_PROFILE_RATINGS,
      slots: positions.length,
      topCandidates,
    },
  };
}

export function buildSlates(input: RecInput): SlateResult[] {
  const ctx = createContext(input);
  return MODES.map((mode) => buildSlate(ctx, mode));
}
