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
