// For you's shelves: the slate cut into Tonight, Up next and More picks in its
// own order, and the availability badge on a pick's card.

import { describe, expect, it } from 'vitest';
import { availability } from './score';
import { availabilityBadge, shelvesOf } from './shelves';

const picks = (n: number) => Array.from({ length: n }, (_, i) => `p${i + 1}`);
const layout = (n: number) => shelvesOf(picks(n)).map((shelf) => [shelf.id, shelf.picks.map((p) => p.pick)]);

describe('the shelves', () => {
  it('puts a full slate of 20 on Tonight (1 to 5), Up next (6 to 12) and More picks (13 to 20), in order', () => {
    const shelves = shelvesOf(picks(20));
    expect(shelves.map((shelf) => [shelf.id, shelf.name, shelf.picks.length])).toEqual([
      ['tonight', 'Tonight', 5],
      ['next', 'Up next', 7],
      ['more', 'More picks', 8],
    ]);
    expect(shelves.flatMap((shelf) => shelf.picks.map((p) => p.pick))).toEqual(picks(20));
  });

  it('gives each pick its position on the slate, counted from 1, on every shelf', () => {
    expect(shelvesOf(picks(20)).flatMap((shelf) => shelf.picks.map((p) => p.position))).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(shelvesOf(picks(20))[1].picks[0]).toEqual({ pick: 'p6', position: 6 });
  });

  it('lets More picks take whatever is past the twelfth, however many', () => {
    expect(layout(25)[2]).toEqual(['more', picks(25).slice(12)]);
  });

  it('leaves out a shelf with nothing on it, and shows a short slate on the first shelves only', () => {
    expect(layout(0)).toEqual([]);
    expect(layout(3)).toEqual([['tonight', ['p1', 'p2', 'p3']]]);
    expect(layout(5)).toEqual([['tonight', picks(5)]]);
    expect(layout(6)).toEqual([['tonight', picks(5)], ['next', ['p6']]]);
    expect(layout(12).map(([id]) => id)).toEqual(['tonight', 'next']);
    expect(layout(13)[2]).toEqual(['more', ['p13']]);
  });
});

describe("a pick card's availability badge", () => {
  const offers = (extra: Partial<Record<'stream' | 'free' | 'ads' | 'rent' | 'buy', { id: number; name: string }[]>>) => ({
    region: 'GB',
    stream: [],
    free: [],
    ads: [],
    rent: [],
    buy: [],
    ...extra,
  });
  const badge = (o: ReturnType<typeof offers> | null, services: number[] | null = [1]) =>
    availabilityBadge(availability(o as never, 'GB', services ? new Set(services) : null));

  it("shows nothing for a pick on one of the household's services", () => {
    expect(badge(offers({ stream: [{ id: 1, name: 'Stream Co' }] }))).toBeNull();
    // Until services are chosen, any streaming service counts as theirs.
    expect(badge(offers({ stream: [{ id: 2, name: 'Other Co' }] }), null)).toBeNull();
  });

  it('says Free, Rent or Elsewhere for the other ways to watch', () => {
    expect(badge(offers({ free: [{ id: 3, name: 'Free Co' }] }))).toBe('Free');
    expect(badge(offers({ ads: [{ id: 4, name: 'Ads Co' }] }))).toBe('Free');
    expect(badge(offers({ rent: [{ id: 5, name: 'Rent Co' }] }))).toBe('Rent');
    expect(badge(offers({ buy: [{ id: 6, name: 'Buy Co' }] }))).toBe('Rent');
    expect(badge(offers({ stream: [{ id: 2, name: 'Other Co' }] }))).toBe('Elsewhere');
  });

  it('tells nowhere in the region from offers not fetched yet', () => {
    expect(badge(offers({}))).toBe('Unavailable');
    expect(badge(null)).toBe('Unknown');
    expect(badge({ ...offers({ stream: [{ id: 1, name: 'Stream Co' }] }), region: 'US' })).toBe('Unknown');
  });
});
