// For you's shelves: the slate cut into Tonight, Up next and More picks in its
// own order, and the availability badge on a pick's card.

import { describe, expect, it } from 'vitest';
import { availability } from './score';
import { availabilityBadge, shelvesOf, SPINE_TONES, spineOf } from './shelves';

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

describe('the spines on To rate', () => {
  const ids = Array.from({ length: 200 }, (_, i) => `title-${i}`);

  it('gives a title the same spine every time', () => {
    expect(spineOf('title-7')).toEqual(spineOf('title-7'));
  });

  it('keeps every spine within its sizes, wide enough to tap', () => {
    for (const id of ids) {
      const { width, height } = spineOf(id);
      expect([36, 39, 42, 45]).toContain(width);
      expect([168, 174, 180, 186, 192]).toContain(height);
    }
  });

  it('uses every colour and every size across a shelf of titles', () => {
    const spines = ids.map(spineOf);
    expect(new Set(spines.map((spine) => spine.tone)).size).toBe(SPINE_TONES.length);
    expect(new Set(spines.map((spine) => spine.width)).size).toBe(4);
    expect(new Set(spines.map((spine) => spine.height)).size).toBe(5);
  });

  it('pairs each colour with text at 4.5:1 or more', () => {
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    for (const { tone, ink } of SPINE_TONES) {
      const [hi, lo] = [luminance(tone), luminance(ink)].sort((a, b) => b - a);
      expect((hi + 0.05) / (lo + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
