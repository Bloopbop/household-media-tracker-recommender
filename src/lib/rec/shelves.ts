// For you's shelves: the slate in the recommender's order, cut into Tonight,
// Up next and More picks, and the short availability badge a pick's card
// carries. Pure, unit tested.
//
// The shelves never reorder the slate. Each pick keeps its rank, so the
// position logged when it is shown or reacted to is the same as on a single
// list, and the exploratory picks stay where the engine placed them
// (engine.ts, explorePositions).

/** A shelf of picks, and how many of the slate's picks it holds; the last takes the rest. */
export const PICK_SHELVES = [
  { id: 'tonight', name: 'Tonight', size: 5 },
  { id: 'next', name: 'Up next', size: 7 },
  { id: 'more', name: 'More picks', size: Infinity },
] as const;

export type ShelfId = (typeof PICK_SHELVES)[number]['id'];

export interface Shelf<T> {
  id: ShelfId;
  name: string;
  /** The shelf's picks, each with its position on the slate, counted from 1. */
  picks: { pick: T; position: number }[];
}

/** The slate's picks on their shelves, in order; a shelf with nothing on it is left out. */
export function shelvesOf<T>(picks: readonly T[]): Shelf<T>[] {
  const shelves: Shelf<T>[] = [];
  let start = 0;
  for (const { id, name, size } of PICK_SHELVES) {
    const end = Math.min(picks.length, start + size);
    if (end > start) shelves.push({ id, name, picks: picks.slice(start, end).map((pick, i) => ({ pick, position: start + i + 1 })) });
    start = end;
  }
  return shelves;
}

/**
 * The word on a pick's card when it is not on the household's services: Free,
 * Rent, Elsewhere (on another service), Unavailable (nowhere in the region), or
 * Unknown (no offers fetched for the region yet). A pick on one of the
 * household's services carries none. The labels are score.ts's (availability).
 */
export function availabilityBadge(availability: { factor: number; label: string }): string | null {
  const { factor, label } = availability;
  if (factor >= 1) return null;
  if (label.startsWith('Free')) return 'Free';
  if (label === 'To rent or buy') return 'Rent';
  if (label.endsWith("which you don't have")) return 'Elsewhere';
  if (label.startsWith('Not available')) return 'Unavailable';
  return 'Unknown';
}

/**
 * The To rate shelf's spines, after the Library app's: a colour and a size
 * from the title's id, so a spine looks the same each time and on both
 * phones. Each colour is a pair, the spine and the text on it, at 4.5:1 or
 * more.
 */
export const SPINE_TONES = [
  { tone: '#1f4e4a', ink: '#e9efe9' },
  { tone: '#5a2340', ink: '#f6e9ef' },
  { tone: '#d9a93f', ink: '#2a1a22' },
  { tone: '#33415c', ink: '#e8ecf4' },
  { tone: '#a8482a', ink: '#fff3ec' },
  { tone: '#9fb8a8', ink: '#1d2a26' },
  { tone: '#2a1a22', ink: '#f2f0e6' },
  { tone: '#e7b7c3', ink: '#3a1424' },
] as const;

/** FNV-1a: small, and the same on every device and in every release. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** A spine's colours and size in px: 36 to 45 wide (a finger's width or more), 168 to 192 tall. */
export function spineOf(id: string): { tone: string; ink: string; width: number; height: number } {
  const h = hash(id);
  return { ...SPINE_TONES[h % SPINE_TONES.length], width: 36 + ((h >>> 3) % 4) * 3, height: 168 + ((h >>> 5) % 5) * 6 };
}
