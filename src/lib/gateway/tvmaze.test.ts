// TVmaze tests use hand-written sample answers shaped like TVmaze's documented
// ones, for made-up shows. No live service data is stored in this repository.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DAY_MS, tvmazeDue, updatesWindow, type CachedShow } from './policy';
import { ServiceError } from './tmdb';
import { fetchShow, fetchUpdates, lookupByImdb, normalizeEpisodes, normalizeShow, tvmazeLimiter } from './tvmaze';

function sampleEpisode(season: number | null, number: number | null, extra: Record<string, unknown> = {}) {
  return {
    id: 5000 + (season ?? 0) * 100 + (number ?? 0),
    url: 'https://www.tvmaze.com/episodes/5000/sample-show',
    name: `Episode ${season}x${number}`,
    season,
    number,
    type: 'regular',
    airdate: '2024-01-07',
    airtime: '21:00',
    airstamp: '2024-01-08T02:00:00+00:00',
    runtime: 60,
    rating: { average: 8.1 },
    image: null,
    summary: '<p>A made-up episode.</p>',
    ...extra,
  };
}

const sampleShow = {
  id: 9001,
  url: 'https://www.tvmaze.com/shows/9001/sample-show',
  name: 'Sample Show',
  type: 'Scripted',
  language: 'English',
  genres: ['Crime'],
  status: 'Running',
  runtime: 60,
  premiered: '2024-01-07',
  ended: null,
  externals: { tvrage: null, thetvdb: 1, imdb: 'tt0000202' },
  updated: 1_700_000_000,
  _embedded: {
    episodes: [
      sampleEpisode(2, 1, { airdate: '2025-03-02' }),
      sampleEpisode(1, 2, { airdate: '2024-01-14' }),
      sampleEpisode(1, 1),
      sampleEpisode(1, null, { type: 'significant_special', name: 'A Special', airdate: '2024-02-01' }),
      sampleEpisode(1, 2, { name: 'Listed Twice' }),
      sampleEpisode(2, 2, { airdate: null }),
      sampleEpisode(2, 3, { airdate: 'soon', runtime: 0 }),
    ],
  },
};

describe('TVmaze normalizing', () => {
  it('keeps the regular, numbered episodes once each, in order', () => {
    const episodes = normalizeEpisodes(sampleShow._embedded.episodes);
    expect(episodes.map((episode) => `${episode.season}x${episode.number}`)).toEqual(['1x1', '1x2', '2x1', '2x2', '2x3']);
    expect(episodes[1].name).toBe('Episode 1x2');
    expect(episodes[0]).toEqual({ season: 1, number: 1, name: 'Episode 1x1', airdate: '2024-01-07', runtime: 60 });
  });

  it('keeps an air date only when it is a date, and a runtime only when it is positive', () => {
    const episodes = normalizeEpisodes(sampleShow._embedded.episodes);
    expect(episodes[3].airdate).toBeNull();
    expect(episodes[4]).toMatchObject({ airdate: null, runtime: null });
  });

  it('ignores anything that is not an episode list', () => {
    expect(normalizeEpisodes(undefined)).toEqual([]);
    expect(normalizeEpisodes('nope')).toEqual([]);
    expect(normalizeEpisodes([1, null, 'x', { season: 0, number: 1 }, { season: 1, number: 1.5 }, { season: '1', number: 1 }])).toEqual([]);
  });

  it('keeps the show fields the app uses', () => {
    const show = normalizeShow(sampleShow);
    expect(show).toMatchObject({
      id: 9001,
      name: 'Sample Show',
      status: 'Running',
      premiered: '2024-01-07',
      updated: 1_700_000_000,
      url: 'https://www.tvmaze.com/shows/9001/sample-show',
    });
    expect(show?.episodes).toHaveLength(5);
  });

  it('links only to tvmaze.com, whatever the answer says', () => {
    expect(normalizeShow({ ...sampleShow, url: 'https://example.com/elsewhere' })?.url).toBe('https://www.tvmaze.com/shows/9001');
    expect(normalizeShow({ ...sampleShow, url: 'javascript:alert(1)' })?.url).toBe('https://www.tvmaze.com/shows/9001');
    expect(normalizeShow({ id: 7 })).toMatchObject({ url: 'https://www.tvmaze.com/shows/7', episodes: [], status: '', updated: 0 });
  });

  it('says null for an answer that is not a show', () => {
    expect(normalizeShow(null)).toBeNull();
    expect(normalizeShow([])).toBeNull();
    expect(normalizeShow({ name: 'No id' })).toBeNull();
    expect(normalizeShow({ id: -3 })).toBeNull();
    expect(normalizeShow({ id: 'x' })).toBeNull();
  });
});

describe('TVmaze requests', () => {
  const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

  beforeEach(() => {
    // The one-a-second pacing is the limiter's own test; here each request goes at once.
    vi.spyOn(tvmazeLimiter, 'run').mockImplementation((task) => task());
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('looks a show up by IMDb id, following TVmaze’s redirect to the show', async () => {
    const fetchMock = vi.fn(async () => answer(200, sampleShow));
    vi.stubGlobal('fetch', fetchMock);
    expect(await lookupByImdb('tt0000202')).toBe(9001);
    expect(fetchMock).toHaveBeenCalledWith('https://api.tvmaze.com/lookup/shows?imdb=tt0000202');
  });

  it('says null for a show TVmaze does not list', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => answer(404, { name: 'Not Found', code: 0, status: 404 })));
    expect(await lookupByImdb('tt0000000')).toBeNull();
    expect(await fetchShow(1)).toBeNull();
  });

  it('fetches a show with its episodes, and sends nothing about the household', async () => {
    const fetchMock = vi.fn(async () => answer(200, sampleShow));
    vi.stubGlobal('fetch', fetchMock);
    const show = await fetchShow(9001);
    expect(show?.episodes).toHaveLength(5);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]).toEqual(['https://api.tvmaze.com/shows/9001?embed[]=episodes']);
  });

  it('tries again after a slow-down answer, and gives up when told to wait long', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(answer(429, {}, { 'retry-after': '1' }))
      .mockResolvedValueOnce(answer(200, sampleShow));
    vi.stubGlobal('fetch', fetchMock);
    expect((await fetchShow(9001))?.id).toBe(9001);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    vi.stubGlobal('fetch', vi.fn(async () => answer(429, {}, { 'retry-after': '3600' })));
    await expect(fetchShow(9001)).rejects.toMatchObject({ service: 'TVmaze', status: 429 });
  });

  it('reports any other failure with its status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => answer(503, {})));
    const error = await fetchShow(9001).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ServiceError);
    expect(error).toMatchObject({ service: 'TVmaze', status: 503 });
  });

  it('keeps only the wanted shows from the list of changes', async () => {
    const fetchMock = vi.fn(async () => answer(200, { '9001': 1_700_000_500, '9002': 1_700_000_600, '123': 5, junk: 1, '9003': 'x' }));
    vi.stubGlobal('fetch', fetchMock);
    const changed = await fetchUpdates('week', new Set([9001, 9003, 77]));
    expect([...changed]).toEqual([[9001, 1_700_000_500]]);
    expect(fetchMock).toHaveBeenCalledWith('https://api.tvmaze.com/updates/shows?since=week');
    vi.stubGlobal('fetch', vi.fn(async () => answer(200, ['not', 'an', 'object'])));
    expect((await fetchUpdates('day', new Set([1]))).size).toBe(0);
  });
});

describe('when an episode list is due', () => {
  const NOW = 1_800_000_000_000;
  const cached = (status: string, ageDays: number, updated = 1_700_000_000): CachedShow => ({
    id: 9001,
    status,
    updated,
    fetchedAt: NOW - ageDays * DAY_MS,
  });

  it('is due for a series with nothing cached', () => {
    expect(tvmazeDue(null, null, NOW)).toBe(true);
  });

  it('checks an ended show every 90 days, whatever TVmaze lists', () => {
    expect(tvmazeDue(cached('Ended', 89), null, NOW)).toBe(false);
    expect(tvmazeDue(cached('Ended', 90), null, NOW)).toBe(true);
    expect(tvmazeDue(cached('Ended', 5), new Map([[9001, 1_900_000_000]]), NOW)).toBe(false);
  });

  it('refetches an airing show when TVmaze lists it as changed since the fetch', () => {
    expect(tvmazeDue(cached('Running', 1), new Map([[9001, 1_700_000_001]]), NOW)).toBe(true);
    expect(tvmazeDue(cached('Running', 1), new Map([[9001, 1_700_000_000]]), NOW)).toBe(false);
    expect(tvmazeDue(cached('Running', 1), new Map([[7, 1_900_000_000]]), NOW)).toBe(false);
    expect(tvmazeDue(cached('To Be Determined', 1), new Map([[9001, 1_800_000_000]]), NOW)).toBe(true);
  });

  it('judges an airing show by its age without the list: 7 days, or 30 with it', () => {
    expect(tvmazeDue(cached('Running', 6), null, NOW)).toBe(false);
    expect(tvmazeDue(cached('Running', 7), null, NOW)).toBe(true);
    expect(tvmazeDue(cached('Running', 29), new Map(), NOW)).toBe(false);
    expect(tvmazeDue(cached('Running', 30), new Map(), NOW)).toBe(true);
  });

  it('reads the shortest list of changes that reaches back to the oldest fetch', () => {
    const hours = (count: number) => NOW - count * 3_600_000;
    expect(updatesWindow(hours(2), NOW)).toBe('day');
    expect(updatesWindow(hours(23), NOW)).toBe('day');
    expect(updatesWindow(hours(24), NOW)).toBe('week');
    expect(updatesWindow(NOW - 6 * DAY_MS, NOW)).toBe('week');
    expect(updatesWindow(NOW - 10 * DAY_MS, NOW)).toBe('month');
    expect(updatesWindow(NOW - 27 * DAY_MS, NOW)).toBe('month');
    expect(updatesWindow(NOW - 28 * DAY_MS, NOW)).toBeNull();
  });
});
