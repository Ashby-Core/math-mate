// Which parts of the Canvas go into a Check's snapshot, and at what size. Pure;
// drawing them is up to the client. Changing these rules changes the image, so
// bump `RENDERER_VERSION` with them.

import { unionRects, type Rect } from "./work";

export type ImageLimits = { maxEdge: number; maxTokens: number };

export type Tile = {
  /** The part of the Canvas this tile shows, in Canvas units. */
  rect: Rect;
  /** The size of its image in pixels. */
  width: number;
  height: number;
};

/** Claude reads images in square patches this many pixels wide, one token each. */
const PATCH = 28;
/** Image pixels per Canvas unit, unless the limits force fewer. */
const SCALE = 2;
/** Blank space kept around the content. */
const MARGIN = 24;
/** Room above a Region for its tag, so a cut never separates the two. */
const TAG_ROOM = 14;

/**
 * Crops to the Problem and the ink and, when that is too tall for one image,
 * cuts it into tiles, between Regions where possible.
 */
export function planSnapshot(
  problem: Rect,
  regions: Rect[],
  canvasWidth: number,
  { maxEdge, maxTokens }: ImageLimits,
): Tile[] {
  const content = unionRects([problem, ...regions]);
  const x = Math.max(0, Math.floor(content.x - MARGIN));
  const top = Math.max(0, Math.floor(content.y - MARGIN));
  const right = Math.min(canvasWidth, Math.ceil(content.x + content.w + MARGIN));
  const bottom = Math.ceil(content.y + content.h + MARGIN);
  const w = right - x;

  const scale = Math.min(SCALE, maxEdge / w);
  const patchesAcross = Math.ceil((w * scale) / PATCH);
  const patchesDown = Math.min(Math.floor(maxTokens / patchesAcross), Math.floor(maxEdge / PATCH));
  const tallest = Math.floor((patchesDown * PATCH) / scale);

  const blocks = [problem, ...regions].map((r) => ({
    top: Math.floor(r.y - TAG_ROOM),
    bottom: r.y + r.h,
  }));
  const tiles: Tile[] = [];
  for (let y = top; y < bottom; ) {
    let cut = Math.min(bottom, y + tallest);
    if (cut < bottom) {
      const straddled = () => blocks.find((b) => b.top > y && b.top < cut && cut < b.bottom);
      for (let block = straddled(); block; block = straddled()) cut = block.top;
    }
    const h = cut - y;
    tiles.push({
      rect: { x, y, w, h },
      width: Math.floor(w * scale),
      height: Math.floor(h * scale),
    });
    y = cut;
  }
  return tiles;
}
