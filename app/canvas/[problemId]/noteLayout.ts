import type { Rect } from "@/lib/work";

// Where the Tutor's pins and note cards go, in screen pixels.

export const PIN_SIZE = 26;
const GAP = 12;

export type Spot = { x: number; y: number };

/**
 * The centre of each note's pin: just off the top-left corner of its strokes,
 * moved right past any earlier pin it would cover.
 */
export function pinSpots(boxes: Rect[]): Spot[] {
  const half = PIN_SIZE / 2;
  const spots: Spot[] = [];
  for (const box of boxes) {
    const spot = { x: Math.max(half, box.x - half), y: Math.max(half, box.y - half) };
    const covers = (other: Spot) =>
      Math.abs(other.x - spot.x) < PIN_SIZE && Math.abs(other.y - spot.y) < PIN_SIZE;
    for (let hit = spots.find(covers); hit; hit = spots.find(covers)) spot.x = hit.x + PIN_SIZE;
    spots.push(spot);
  }
  return spots;
}

/** The top-left of an open note: right of its strokes if it fits, else below. */
export function cardSpot(box: Rect, cardWidth: number, canvasWidth: number): Spot {
  const right = box.x + box.w + GAP;
  if (right + cardWidth <= canvasWidth) return { x: right, y: box.y };
  return {
    x: Math.max(0, Math.min(box.x, canvasWidth - cardWidth)),
    y: box.y + box.h + GAP,
  };
}
