import { describe, expect, it } from 'vitest';
import { normalizeMovie, normalizeSeries } from '../gateway/tmdb';
import { backtestMode, balanceOf, measure, MIN_RATED, runBacktest, searchWeights, weightGrid, type ModeBacktest } from './backtest';
import { buildSlate, buildSlates, createContext, eligibility, explorePositions } from './engine';
import { featureRow } from './features';
import { buildProfile, explicitRating, implicitSignal, referencePoints, signedWeight } from './profile';
import { fit, phrase, REASON_MAX } from './reasons';
import { sample, seededRandom } from './random';
import { availability, blend, buildCfIndex, quality, toPercentiles } from './score';
import { featureFor, inputFor, NOW, seenTogether, twoTasteWorld } from './testkit';
import { START_WEIGHTS, type LibraryTitle } from './types';
import { dot, VectorSpace } from './vectors';

const RAW_MOVIE = {
  id: 11,
  title: 'Sample Film',
  original_title: 'Sample Film',
  release_date: '1994-05-01',
  runtime: 142,
  original_language: 'fr',
  vote_average: 8.1,
  vote_count: 900,
  popularity: 12.5,
  genres: [
    { id: 18, name: 'Drama' },
    { id: 80, name: 'Crime' },
  ],
  belongs_to_collection: { id: 77, name: 'Sample Collection' },
  credits: {
    cast: [
      { id: 4, name: 'Fourth', order: 3 },
      { id: 1, name: 'First', order: 0 },
      { id: 2, name: 'Second', order: 1 },
      { id: 3, name: 'Third', order: 2 },
    ],
    crew: [
      { id: 9, name: 'Dee Rector', job: 'Director' },
      { id: 9, name: 'Dee Rector', job: 'Director' },
      { id: 8, name: 'Wry Ter', job: 'Screenplay' },
    ],
  },
  keywords: { keywords: [{ id: 500, name: 'heist' }] },
  external_ids: { imdb_id: 'tt0000011' },
  recommendations: { results: [{ id: 12, media_type: 'movie' }, { id: 13 }] },
  similar: { results: [{ id: 14 }] },
  'watch/providers': { results: { CA: { flatrate: [{ provider_id: 8, provider_name: 'Stream Co' }], rent: [{ provider_id: 3, provider_name: 'Rent Co' }] } } },
};

describe('feature rows', () => {
  it('keep ids, top three cast and the families of tokens', () => {
    const row = featureRow(normalizeMovie(RAW_MOVIE, 'CA'))!;
    expect(row.key).toBe('movie:11');
    expect(row.tokens).toEqual(['d:9', 'g:18', 'g:80', 'k:500', 'c:1', 'c:2', 'c:3', 'w:8', 'y:1990', 'l:fr', 'r:m150', 'f:movie']);
    expect(row.labels[0]).toBe('Dee Rector');
    expect(row.labels[9]).toBe('French');
    expect(row.genres).toEqual(['g:18', 'g:80']);
    expect(row.collection).toBe(77);
    expect(row.recs).toEqual(['movie:12', 'movie:13']);
    expect(row.sims).toEqual(['movie:14']);
    expect(row.offers?.stream).toEqual([{ id: 8, name: 'Stream Co' }]);
  });

  it('use creators for series and mark one-season ended series as limited', () => {
    const series = normalizeSeries(
      {
        id: 21,
        name: 'Short Run',
        first_air_date: '2020-01-01',
        last_air_date: '2020-03-01',
        status: 'Ended',
        number_of_seasons: 1,
        episode_run_time: [28],
        created_by: [{ id: 5, name: 'Cree Ator' }],
        genres: [{ id: 35, name: 'Comedy' }],
      },
      'CA',
    );
    const row = featureRow(series)!;
    expect(row.tokens).toContain('d:5');
    expect(row.tokens).toContain('f:limited');
    expect(row.tokens).toContain('r:s30');
  });

  it('are not built from records saved before ids were kept', () => {
    const old = { ...normalizeMovie(RAW_MOVIE, 'CA') };
    delete old.version;
    expect(featureRow(old)).toBeNull();
  });
});

describe('vectors', () => {
  it('have unit length and weigh rare tokens more', () => {
    const space = new VectorSpace([
      featureFor('movie:1', ['g:18', 'k:1']),
      featureFor('movie:2', ['g:18', 'k:2']),
      featureFor('movie:3', ['g:18', 'k:3']),
    ]);
    const v = space.vector('movie:1')!;
    expect(dot(v, v)).toBeCloseTo(1);
    const genre = v.vals[v.cols.indexOf(space.index.get('g:18')!)];
    const keyword = v.vals[v.cols.indexOf(space.index.get('k:1')!)];
    expect(keyword).toBeGreaterThan(genre);
    expect(dot(v, space.vector('movie:2')!)).toBeGreaterThan(0);
  });
});

describe('reference points', () => {
  it("match the household's from the spec: liked 9, neutral 8, disliked 7.5", () => {
    // 146 ratings: 43 at 9 or more (29%), 38 at 7.5 or less (26%), the rest 8 or 8.5.
    const scores = [...Array(30).fill(9), ...Array(13).fill(9.5), ...Array(40).fill(8), ...Array(25).fill(8.5), ...Array(28).fill(7.5), ...Array(10).fill(7)];
    expect(scores).toHaveLength(146);
    expect(referencePoints(scores)).toEqual({ liked: 9, neutral: 8, disliked: 7.5 });
  });
});

describe('profiles', () => {
  const library: LibraryTitle[] = [
    seenTogether('t1', 'movie:1', 9, { ratings: { US: { score: 9, at: NOW }, A: { score: 6, at: NOW } } }),
    seenTogether('t2', 'movie:2', 7),
  ];

  it('use a person’s own rating, else the agreed one; Together uses only agreed ratings', () => {
    expect(explicitRating(library[0], 'A')?.score).toBe(6);
    expect(explicitRating(library[0], 'B')?.score).toBe(9);
    expect(explicitRating(library[0], 'US')?.score).toBe(9);
  });

  it('place implicit signals on the rater’s scale', () => {
    const points = { liked: 9, neutral: 8, disliked: 7.5 };
    const base: LibraryTitle = { id: 'u', key: 'movie:9', kind: 'movie', name: 'Unrated', ratings: {}, states: {}, events: [] };
    const state = (status: LibraryTitle['states']['A'] extends infer S ? S : never) => ({ ...base, states: { A: status } });
    expect(implicitSignal(state({ status: 'watched', rewatch: true, at: NOW }), 'A', points)?.value).toBe(9);
    expect(implicitSignal(state({ status: 'not_interested', rewatch: false, at: NOW }), 'A', points)?.value).toBe(6.5);
    expect(implicitSignal(state({ status: 'watched', rewatch: false, at: NOW }), 'A', points)?.value).toBe(8);
    expect(implicitSignal(state({ status: 'watchlist', rewatch: false, at: NOW }), 'A', points)).toEqual({ value: 8.5, weight: 0.25, at: NOW });
    const stopped = { ...base, events: [{ participants: 1, completion: 0.4, isRewatch: false, at: NOW }] };
    expect(implicitSignal(stopped, 'A', points)?.value).toBe(6.5);
    expect(implicitSignal(stopped, 'B', points)).toBeUndefined();
  });

  it('point the centroid toward liked titles and away from disliked ones', () => {
    const world = twoTasteWorld();
    const space = new VectorSpace(world.features);
    const profile = buildProfile(world.library, 'US', space, NOW);
    expect(profile.centroid[space.index.get('d:1')!]).toBeGreaterThan(0);
    expect(profile.centroid[space.index.get('d:2')!]).toBeLessThan(0);
    expect(profile.liked.every((entry) => entry.value >= profile.points.liked)).toBe(true);
    const held = buildProfile(world.library, 'US', space, NOW, new Set(['movie:100']));
    expect(held.entries.some((entry) => entry.key === 'movie:100')).toBe(false);
  });
});

describe('components', () => {
  it('shrink audience scores with few votes toward the prior', () => {
    const few = quality({ imdb: 9.5, imdbVotes: 10, rt: null, mc: null, tmdb: null, tmdbVotes: 0 })!;
    const many = quality({ imdb: 9.5, imdbVotes: 500_000, rt: null, mc: null, tmdb: null, tmdbVotes: 0 })!;
    expect(few).toBeCloseTo(0.68, 1);
    expect(many).toBeCloseTo(0.95, 2);
    expect(quality({ imdb: null, imdbVotes: null, rt: null, mc: null, tmdb: null, tmdbVotes: 0 })).toBeUndefined();
  });

  it('score the collaborative signal from every rated title’s list, signed by its rating against the mean', () => {
    // Mean 7: the loved title lists 5 then 6; the disliked one lists 6 then 7.
    const rows = [
      featureFor('movie:1', ['g:1'], { recs: ['movie:5', 'movie:6'] }),
      featureFor('movie:2', ['g:1'], { recs: ['movie:6', 'movie:7'] }),
      featureFor('movie:3', ['g:1']),
    ];
    const library = [
      seenTogether('a', 'movie:1', 10, { name: 'Loved' }),
      seenTogether('b', 'movie:2', 4, { name: 'Disliked' }),
      seenTogether('c', 'movie:3', 7, { name: 'Middling' }),
    ];
    const profile = buildProfile(library, 'US', new VectorSpace(rows), NOW);
    const index = buildCfIndex(profile, new Map(rows.map((row) => [row.key, row])), NOW);
    const weight = 3 / Math.sqrt(6);
    expect(signedWeight(profile.entries[0], profile.mean, profile.sd, NOW)).toBeCloseTo(weight);
    expect(index.get('movie:5')!.sum).toBeCloseTo(weight);
    // Listed by both: higher on the disliked title's list, so it leans negative.
    expect(index.get('movie:6')!.sum).toBeCloseTo(0.5 * weight - weight);
    expect(index.get('movie:7')!.sum).toBeCloseTo(-0.5 * weight);
    // Reasons cite only liked titles.
    expect(index.get('movie:6')!.by.map((item) => item.name)).toEqual(['Loved']);
    expect(index.get('movie:7')!.by).toEqual([]);
  });

  it('turn each part into a percentile among the titles ranked together, ties sharing the middle', () => {
    const items = [
      { components: { content: 0.1, collaborative: 0, quality: 0.9 } },
      { components: { content: 0.3, collaborative: 0, quality: 0.5 } },
      { components: { content: 0.2, collaborative: 2 } },
      { components: { collaborative: -1, quality: 0.7 } },
    ];
    toPercentiles(items);
    expect(items.map((item) => item.components.content)).toEqual([0, 1, 0.5, undefined]);
    expect(items.map((item) => item.components.collaborative)).toEqual([0.5, 0.5, 1, 0]);
    expect(items.map((item) => (item.components as { quality?: number }).quality)).toEqual([1, 0, undefined, 0.5]);
    const single = [{ components: { content: -0.4 } }];
    toPercentiles(single);
    expect(single[0].components.content).toBe(0.5);
  });

  it('give a missing component’s weight to the others', () => {
    const mixed = blend({ content: 0.8, quality: 0.6 }, START_WEIGHTS)!;
    expect(mixed.weights.content! + mixed.weights.quality!).toBeCloseTo(1);
    expect(mixed.score).toBeCloseTo((0.45 * 0.8 + 0.2 * 0.6) / 0.65);
    expect(mixed.contributions.content! + mixed.contributions.quality!).toBeCloseTo(mixed.score);
  });

  it('demote titles that cost extra or cannot be watched', () => {
    const offers = { region: 'CA', stream: [{ id: 8, name: 'Stream Co' }], free: [], ads: [], rent: [{ id: 3, name: 'Rent Co' }], buy: [] };
    expect(availability(offers, 'CA', new Set([8])).factor).toBe(1);
    expect(availability(offers, 'CA', new Set([99]))).toEqual({ factor: 0.85, label: "On Stream Co, which you don't have" });
    expect(availability(offers, 'CA', null).factor).toBe(1);
    expect(availability({ ...offers, stream: [] }, 'CA', null).factor).toBe(0.85);
    expect(availability(offers, 'US', null).factor).toBe(0.7);
    expect(availability(null, 'CA', null).factor).toBe(0.7);
  });
});

describe('eligibility', () => {
  const title = (extra: Partial<LibraryTitle>): LibraryTitle => ({ id: 't', key: 'movie:1', kind: 'movie', name: 'T', ratings: {}, states: {}, events: [], ...extra });

  it('drops seen titles unless flagged would-rewatch, and vetoes not interested for Together', () => {
    expect(eligibility(title({}), 'A').type).toBe('new');
    const seen = seenTogether('s', 'movie:1', 9);
    expect(eligibility(seen, 'A').type).toBe('excluded');
    const rewatchA = { ...seen, states: { ...seen.states, A: { status: 'watched' as const, rewatch: true, at: NOW } } };
    expect(eligibility(rewatchA, 'A')).toEqual({ type: 'rewatch', score: 9, seenBy: ['A'] });
    expect(eligibility(rewatchA, 'US').type).toBe('excluded');
    const notForB = title({ states: { B: { status: 'not_interested', rewatch: false, at: NOW } } });
    expect(eligibility(notForB, 'A').type).toBe('new');
    expect(eligibility(notForB, 'US').type).toBe('excluded');
  });

  it('lets Together rewatch a title one person saw and flagged, at their rating', () => {
    const onlyA = title({ ratings: { A: { score: 8.5, at: NOW } }, states: { A: { status: 'watched', rewatch: true, at: NOW } } });
    expect(eligibility(onlyA, 'US')).toEqual({ type: 'rewatch', score: 8.5, seenBy: ['A'] });
    expect(eligibility(onlyA, 'B').type).toBe('new');
  });
});

describe('slates', () => {
  it('rank the liked taste first, hold exploratory slots, and explain each pick briefly', () => {
    const world = twoTasteWorld({ omdbForPool: true });
    const input = inputFor(world.library, world.features, world.pool, { omdb: world.omdb });
    const slate = buildSlate(createContext(input), 'US');
    expect(slate.picks).toHaveLength(20);
    const ranked = slate.picks.filter((pick) => !pick.exploratory);
    // The recommender's own picks put the liked taste first; review scores alone favour the comedies.
    const model = ranked.filter((pick) => pick.arm === 'model');
    expect(model[0].name).toMatch(/^New space/);
    expect(model.slice(0, 4).every((pick) => !pick.name.startsWith('New laugh'))).toBe(true);
    expect(ranked.filter((pick) => pick.arm === 'reviews')[0].name).toMatch(/^New laugh/);
    // The ranked places alternate between the two; exploratory picks belong to neither.
    expect(Math.abs(model.length - ranked.filter((pick) => pick.arm === 'reviews').length)).toBeLessThanOrEqual(1);
    expect(slate.picks.filter((pick) => pick.exploratory).every((pick) => pick.arm === 'explore')).toBe(true);
    expect(slate.picks.every((pick) => pick.reason.length <= REASON_MAX)).toBe(true);
    expect(slate.picks.some((pick) => /Space \d+/.test(pick.reason))).toBe(true);
    expect(slate.picks.every((pick) => !pick.titleId)).toBe(true);
    // At most 8 of 20 share a primary genre.
    const genres = new Map<string, number>();
    for (const pick of slate.picks) {
      const genre = input.features.get(pick.key)!.genres[0];
      genres.set(genre, (genres.get(genre) ?? 0) + 1);
    }
    expect(Math.max(...genres.values())).toBeLessThanOrEqual(8);
    expect(slate.stats.topCandidates.length).toBeGreaterThan(0);
  });

  it('put cold titles only in the exploratory positions', () => {
    const world = twoTasteWorld({ omdbForPool: true });
    // Six mysteries by the liked director that nobody recommends and with no review scores: cold.
    for (let i = 10; i < 16; i++) {
      const key = `movie:${400 + i}`;
      world.omdb.delete(key);
      Object.assign(world.features.find((row) => row.key === key)!, { tokens: ['g:9648', 'd:1', 'k:10', 'k:11'], genres: ['g:9648'] });
      world.features.find((row) => row.key === key)!.labels = ['Mystery', 'Dee Rector', 'space', 'ships'];
    }
    const slates = buildSlates(inputFor(world.library, world.features, world.pool, { omdb: world.omdb }));
    for (const slate of slates) {
      const positions = slate.picks.flatMap((pick, index) => (pick.exploratory ? [index + 1] : []));
      expect(positions).toEqual([5, 10, 15, 20]);
      expect(slate.stats.slots).toBe(4);
      const cold = slate.picks.filter((pick) => pick.exploratory);
      expect(cold.every((pick) => Number(pick.key.split(':')[1]) >= 410 && Number(pick.key.split(':')[1]) < 416)).toBe(true);
      expect(cold.every((pick) => pick.reason.startsWith('Exploratory: not widely rated yet; picked for'))).toBe(true);
    }
  });

  it('spread the exploratory places evenly, with the last at 20, for as many as the check-in sets (trigger 6)', () => {
    expect(explorePositions(4)).toEqual([5, 10, 15, 20]);
    expect(explorePositions(5)).toEqual([4, 8, 12, 16, 20]);
    expect(explorePositions(6)).toEqual([3, 7, 10, 13, 17, 20]);
    expect(explorePositions(3)).toEqual([7, 13, 20]);
    expect(explorePositions(2)).toEqual([10, 20]);
    expect(explorePositions(0)).toEqual([]);
  });

  it('hold as many exploratory places as the check-in sets, and fewer ranked ones', () => {
    const world = twoTasteWorld({ omdbForPool: true });
    for (let i = 10; i < 16; i++) {
      const key = `movie:${400 + i}`;
      world.omdb.delete(key);
      Object.assign(world.features.find((row) => row.key === key)!, { tokens: ['g:9648', 'd:1', 'k:10', 'k:11'], genres: ['g:9648'] });
      world.features.find((row) => row.key === key)!.labels = ['Mystery', 'Dee Rector', 'space', 'ships'];
    }
    for (const [slots, expected] of [
      [5, [4, 8, 12, 16, 20]],
      [3, [7, 13, 20]],
    ] as const) {
      const slate = buildSlates(inputFor(world.library, world.features, world.pool, { omdb: world.omdb, exploratorySlots: slots }))[0];
      expect(slate.picks.flatMap((pick, index) => (pick.exploratory ? [index + 1] : []))).toEqual(expected);
      expect(slate.picks).toHaveLength(20);
      expect(slate.stats.slots).toBe(slots);
    }
  });

  it('move exploratory picks up when there are too few ranked ones', () => {
    // No review scores for the pool: only the ten recommended sci-fi titles rank.
    const world = twoTasteWorld();
    for (let i = 10; i < 16; i++) {
      const row = world.features.find((candidate) => candidate.key === `movie:${400 + i}`)!;
      Object.assign(row, { tokens: ['g:9648', 'd:1', 'k:10', 'k:11'], labels: ['Mystery', 'Dee Rector', 'space', 'ships'], genres: ['g:9648'] });
    }
    const slate = buildSlates(inputFor(world.library, world.features, world.pool))[2];
    expect(slate.picks.filter((pick) => !pick.exploratory)).toHaveLength(10);
    expect(slate.picks.flatMap((pick, index) => (pick.exploratory ? [index + 1] : []))).toEqual([5, 10, 13, 14]);
  });

  it('fill exploratory places from genres the viewer rarely watches, never from ones they rate poorly', () => {
    // Documentaries: better reviewed than the dramas, not as well as the comedies the viewer rates poorly.
    const world = twoTasteWorld({ omdbForPool: true });
    for (let i = 0; i < 6; i++) {
      const key = `movie:${800 + i}`;
      world.features.push(featureFor(key, ['d:9', 'g:99', `k:${8000 + i}`], { tmdbVote: 7.4, name: `Documentary ${i}` }));
      world.pool.push(key);
      world.omdb.set(key, { imdbRating: 7.3, imdbVotes: 40_000, rottenTomatoes: null, metacritic: null });
    }
    const slate = buildSlates(inputFor(world.library, world.features, world.pool, { omdb: world.omdb }))[0];
    const exploratory = slate.picks.filter((pick) => pick.exploratory);
    expect(slate.picks.flatMap((pick, index) => (pick.exploratory ? [index + 1] : []))).toEqual([5, 10, 15, 20]);
    expect(exploratory.every((pick) => pick.name.startsWith('Documentary'))).toBe(true);
    expect(exploratory[0].reason).toBe('Exploratory: well reviewed, and outside your usual genres.');
  });

  it('vary more as the relevance weight comes down, and stay as they were at its starting value', () => {
    // The model's own picks are sci-fi first: a lower weight brings one unlike them up the list.
    const world = twoTasteWorld({ omdbForPool: true });
    const input = inputFor(world.library, world.features, world.pool, { omdb: world.omdb });
    const modelOrder = (relevance: number) =>
      buildSlates({ ...input, relevance })[0]
        .picks.filter((pick) => pick.arm === 'model')
        .map((pick) => pick.name);
    const firstOther = (names: string[]) => names.findIndex((name) => !name.startsWith('New space'));
    expect(input.relevance).toBe(0.7);
    expect(firstOther(modelOrder(0.7))).toBe(8);
    expect(firstOther(modelOrder(0.9))).toBe(8);
    expect(firstOther(modelOrder(0.6))).toBe(1);
    expect(modelOrder(0.7)).toEqual(buildSlates(input)[0].picks.filter((pick) => pick.arm === 'model').map((pick) => pick.name));
  });

  it('let the genre cap give way when nothing else can fill the slate', () => {
    // Every candidate is science fiction: the cap of 8 per genre would leave a short slate.
    const world = twoTasteWorld({ omdbForPool: true });
    const scifi = world.pool.filter((key) => Number(key.split(':')[1]) < 500);
    const slate = buildSlates(inputFor(world.library, world.features, scifi, { omdb: world.omdb }))[2];
    expect(slate.picks).toHaveLength(20);
  });

  it('give unfilled exploratory slots to ranked picks', () => {
    const world = twoTasteWorld({ omdbForPool: true });
    const slate = buildSlates(inputFor(world.library, world.features, world.pool, { omdb: world.omdb }))[0];
    expect(slate.picks).toHaveLength(20);
    expect(slate.picks.some((pick) => pick.exploratory)).toBe(false);
  });

  it('allow at most two rewatches and at most two titles of a franchise', () => {
    const world = twoTasteWorld({ omdbForPool: true });
    const library = world.library.map((title, index) =>
      index < 5 ? { ...title, states: { A: { status: 'watched' as const, rewatch: true, at: NOW }, B: title.states.B } } : title,
    );
    world.features.filter((row) => row.key.startsWith('movie:4')).forEach((row) => (row.collection = 9));
    const slate = buildSlate(createContext(inputFor(library, world.features, world.pool, { omdb: world.omdb })), 'A');
    expect(slate.picks.filter((pick) => pick.rewatch)).toHaveLength(2);
    expect(slate.picks.filter((pick) => pick.rewatch).every((pick) => pick.reason === "You've seen this and would watch it again.")).toBe(true);
    expect(slate.picks.filter((pick) => world.features.find((row) => row.key === pick.key)?.collection === 9).length).toBeLessThanOrEqual(2);
  });
});

describe('reasons', () => {
  it('vary the titles they cite across a slate when others are nearly as strong', () => {
    const world = twoTasteWorld({ omdbForPool: true });
    const slate = buildSlate(createContext(inputFor(world.library, world.features, world.pool, { omdb: world.omdb })), 'US');
    const personal = slate.picks.filter((pick) => /^(People who liked|Shares)/.test(pick.reason));
    expect(personal.length).toBeGreaterThan(3);
    expect(new Set(personal.map((pick) => pick.reason)).size).toBeGreaterThan(personal.length / 2);
  });

  it('say only what is true when nothing in the history applies', () => {
    const world = twoTasteWorld({ omdbForPool: true });
    const slate = buildSlate(createContext(inputFor(world.library, world.features, world.pool, { omdb: world.omdb })), 'US');
    expect(slate.picks.some((pick) => pick.reason.includes('close to what you watch'))).toBe(false);
  });

  it('shorten a long title to fit 140 characters', () => {
    const text = fit((title) => `Shares director Someone and ‘a theme’ with ${title}, which you rated 9.`, 'A'.repeat(200));
    expect(text.length).toBeLessThanOrEqual(REASON_MAX);
    expect(text).toContain('…');
  });

  it('phrase each kind of feature', () => {
    expect(phrase('d:1', 'Dee Rector', 'movie')).toBe('director Dee Rector');
    expect(phrase('d:1', 'Cree Ator', 'series')).toBe('creator Cree Ator');
    expect(phrase('k:1', 'heist', 'movie')).toBe('‘heist’');
    expect(phrase('g:18', 'Drama', 'movie')).toBe('drama');
  });
});

describe('backtest', () => {
  /**
   * 100 rated titles: 30 liked sci-fi, 30 neutral dramas, 40 disliked comedies; TMDB scores favour the comedies.
   * The pool: 40 sci-fi look-alikes (recommended), and 60 popular titles of every kind (taste-neutral).
   */
  function ratedWorld() {
    const features = [];
    const library = [];
    for (let i = 0; i < 100; i++) {
      const [taste, rating, tokens, vote] =
        i < 30
          ? ['sci', 10, ['d:1', 'g:878', 'k:10', `k:${1000 + i}`], 6.4]
          : i < 60
            ? ['dra', 8, ['d:3', 'g:18', 'k:30', `k:${1000 + i}`], 7.2]
            : ['com', 6, ['d:2', 'g:35', 'k:20', `k:${1000 + i}`], 7.9];
      const key = `movie:${100 + i}`;
      features.push(featureFor(key, tokens as string[], { tmdbVote: vote as number, name: `${taste} ${i}` }));
      library.push(seenTogether(`t${i}`, key, rating as number, { name: `${taste} ${i}` }));
    }
    const input = inputFor(library, [], []);
    for (let i = 0; i < 40; i++) {
      const key = `movie:${400 + i}`;
      features.push(featureFor(key, ['d:1', 'g:878', 'k:10', `k:${4000 + i}`], { tmdbVote: 6.5 }));
      input.pool.set(key, ['recommended']);
    }
    for (let i = 0; i < 60; i++) {
      const key = `movie:${500 + i}`;
      const genre = ['g:35', 'g:18', 'g:28'][i % 3];
      features.push(featureFor(key, [`d:${50 + i}`, genre, `k:${5000 + i}`], { tmdbVote: 7.6 }));
      input.pool.set(key, i % 2 ? ['popular'] : ['trending', 'services']);
    }
    input.features = new Map(features.map((row) => [row.key, row]));
    return input;
  }

  it('measures precision at 10 and how often liked titles outrank the rest', () => {
    const items = Array.from({ length: 20 }, (_, i) => ({ key: `k${i}`, liked: i < 4, value: 20 - i }));
    expect(measure(items)).toEqual({ precision: 0.4, recall: 1, auc: 1 });
    expect(measure(items.map((item) => ({ ...item, value: -item.value })))).toEqual({ precision: 0, recall: 0, auc: 0 });
    expect(measure(items.map((item) => ({ ...item, value: 1 }))).auc).toBe(0.5);
  });

  it('searches 231 balances of the three parts', () => {
    const grid = weightGrid();
    expect(grid).toHaveLength(231);
    expect(grid.every((w) => Math.abs(w.content + w.collaborative + w.quality - 1) < 1e-9 && w.partner === 0)).toBe(true);
  });

  it('ranks hidden favourites above taste-neutral titles better than review scores do, when the scores point the wrong way', () => {
    const [result] = runBacktest(ratedWorld(), 202611, 5);
    expect(result.rated).toBe(100);
    expect(result.testSize).toBe(20);
    expect(result.likedPoint).toBe(8.5);
    expect(result.neutralAvailable).toBe(60);
    expect(result.neutral!.candidates).toBe(60);
    expect(result.neutral!.chance).toBeCloseTo(6 / 80, 1);
    // About 6 liked titles in a list of 80: a random top 10 finds 0.75 of them, out of the 6 recall counts, so 0.125.
    expect(result.neutral!.chanceRecall).toBeCloseTo(10 / 80, 1);
    expect(result.lift!).toBeGreaterThan(0.05);
    expect(result.tuned!.weights.quality).toBeLessThan(0.5);
    expect(result.tuned!.freshLift).toBeGreaterThan(0.05);
  });

  it('also reports ranking among rated titles, and the first version against the whole pool', () => {
    const [result] = runBacktest(ratedWorld(), 202611, 5);
    expect(result.within!.measures.model.auc).toBeGreaterThan(0.9);
    expect(result.within!.measures.baseline.auc).toBeLessThan(0.5);
    // Look-alikes counted as not relevant mark the recommender down.
    expect(result.pool!.measures.model.precision).toBeLessThan(result.neutral!.measures.model.precision);
    expect(result.groups!.pool.content!).toBeGreaterThan(result.groups!.neutral.content!);
  });

  it('counts a title from a taste-neutral source even when a taste-based list also has it', () => {
    const input = ratedWorld();
    for (const key of [...input.pool.keys()].slice(40, 70)) input.pool.set(key, ['similar', ...input.pool.get(key)!]);
    const [result] = runBacktest(input, 202611, 2);
    expect(result.neutralAvailable).toBe(60);
    expect(result.neutral).not.toBeNull();
  });

  it('gives a random order its expected precision, even in a list shorter than 10', () => {
    const input = ratedWorld();
    input.library = input.library.filter((_, i) => i % 4 === 0);
    const [result] = runBacktest(input, 202611, 3);
    expect(result.testSize).toBe(5);
    // 5 hidden titles, all in the top 10: a random order finds every liked one.
    expect(result.within!.chance).toBeCloseTo(result.relevant / 10, 5);
    // ...and its recall is 1 for a draw with any liked title and 0 for one with none, so it is at least the mean liked
    // titles per draw over the 5 hidden, and at most 1.
    expect(result.within!.chanceRecall).toBeGreaterThanOrEqual(result.relevant / 5 - 1e-9);
    expect(result.within!.chanceRecall).toBeLessThanOrEqual(1);
  });

  it('does not run the main test with too few taste-neutral titles, and says how many there are', () => {
    const input = ratedWorld();
    for (const key of [...input.pool.keys()]) if (Number(key.split(':')[1]) >= 520) input.pool.delete(key);
    const [result] = runBacktest(input, 202611, 3);
    expect(result.neutralAvailable).toBe(20);
    expect(result.neutral).toBeNull();
    expect(result.lift).toBeNull();
    expect(result.within).not.toBeNull();
  });

  it('repeats exactly for the same seed', () => {
    const input = ratedWorld();
    expect(runBacktest(input, 7, 3)).toEqual(runBacktest(input, 7, 3));
  });

  it('keeps every balance’s precision on both sets of draws, for the weight update across the modes', () => {
    const [result] = runBacktest(ratedWorld(), 202611, 3);
    expect(result.search!.train).toHaveLength(231);
    expect(result.search!.fresh).toHaveLength(231);
    expect(Math.max(...result.search!.train)).toBeCloseTo(result.tuned!.train, 9);
    expect(result.search!.fresh[weightGrid().findIndex((w) => w.content === result.tuned!.weights.content && w.collaborative === result.tuned!.weights.collaborative)]).toBeCloseTo(
      result.tuned!.fresh,
      9,
    );
    expect(result.search!.currentFresh).toBeGreaterThanOrEqual(0);
    const input = ratedWorld();
    for (const key of [...input.pool.keys()]) if (Number(key.split(':')[1]) >= 520) input.pool.delete(key);
    expect(runBacktest(input, 202611, 3)[0].search).toBeNull();
  });

  it('keeps each hidden title’s score among the taste-neutral titles, and whether it was liked, for the score calibration', () => {
    const [result] = runBacktest(ratedWorld(), 202611, 3);
    expect(result.calibration).toHaveLength(3 * result.testSize);
    expect(result.calibration.filter((pair) => pair.liked).length).toBe(Math.round(result.relevant * 3));
    // The liked titles score higher, as the test's lift says they rank higher.
    const mean = (liked: boolean) => {
      const scores = result.calibration.filter((pair) => pair.liked === liked).map((pair) => pair.score);
      return scores.reduce((sum, score) => sum + score, 0) / scores.length;
    };
    expect(mean(true)).toBeGreaterThan(mean(false));
  });

  it('declines to report with too few rated titles', () => {
    const input = ratedWorld();
    input.library = input.library.slice(0, MIN_RATED - 1);
    expect(backtestMode(createContext(input), 'A', 1).within).toBeNull();
  });
});

describe('seeded sampling', () => {
  it('draws without repeats and repeats for a seed', () => {
    const items = Array.from({ length: 50 }, (_, index) => index);
    const first = sample(items, 10, seededRandom(3));
    expect(new Set(first).size).toBe(10);
    expect(sample(items, 10, seededRandom(3))).toEqual(first);
  });
});

describe('the weight update’s search (trigger 1)', () => {
  const grid = weightGrid();
  const at = (content: number, collaborative: number) => grid.findIndex((w) => Math.abs(w.content - content) < 1e-9 && Math.abs(w.collaborative - collaborative) < 1e-9);
  /** A mode's backtest whose search scores one balance highest on the first draws, at `train`, and the rest lower. */
  function tested(best: number, train: number, fresh: number, currentFresh: number, precision = 0.3): ModeBacktest {
    const trains = grid.map((_, index) => (index === best ? train : 0.1));
    const freshes = grid.map((_, index) => (index === best ? fresh : 0.1));
    return {
      neutral: { candidates: 200, chance: 0.05, chanceRecall: 0.05, measures: { model: { precision, recall: 0, auc: 0.5 } } },
      search: { train: trains, fresh: freshes, currentFresh },
    } as unknown as ModeBacktest;
  }
  const start = { content: 0.45, collaborative: 0.3, quality: 0.2, partner: 0.05 };

  it('reads the weights in use as shares of 1, the partner part off', () => {
    const balance = balanceOf({ ...start, partner: 0 });
    expect(balance.content).toBeCloseTo(0.4737, 4);
    expect(balance.collaborative).toBeCloseTo(0.3158, 4);
    expect(balance.quality).toBeCloseTo(0.2105, 4);
  });

  it('takes the balance with the best mean precision across the modes, within 0.10 of the weights in force', () => {
    const best = at(0.55, 0.25);
    const search = searchWeights([tested(best, 0.5, 0.4, 0.3), tested(best, 0.4, 0.36, 0.3, 0.2)], start)!;
    expect(search.modes).toBe(2);
    expect(search.best).toEqual({ content: 0.55, collaborative: 0.25, quality: 0.2 });
    expect(search.train.best).toBeCloseTo(0.45, 9);
    expect(search.train.current).toBeCloseTo(0.25, 9);
    expect(search.fresh).toEqual({ current: 0.3, best: expect.closeTo(0.38, 9) });
  });

  it('never looks further than 0.10 from a weight in force, and leaves out modes whose test did not run', () => {
    // Content 0.80 would be best, but is more than 0.10 from 0.47: a balance near the weights wins instead.
    const far = at(0.8, 0.1);
    const search = searchWeights([tested(far, 0.9, 0.9, 0.3), { neutral: null, search: null } as unknown as ModeBacktest], start)!;
    expect(search.modes).toBe(1);
    for (const part of ['content', 'collaborative', 'quality'] as const) expect(Math.abs(search.best[part] - search.current[part])).toBeLessThanOrEqual(0.1 + 1e-9);
    // With every nearby balance tied, the closest to the weights in force.
    expect(search.best).toEqual({ content: 0.5, collaborative: 0.3, quality: 0.2 });
    expect(searchWeights([{ neutral: null, search: null } as unknown as ModeBacktest], start)).toBeNull();
  });
});
