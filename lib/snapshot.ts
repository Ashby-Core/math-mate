// Which parts of the Canvas go into a Check's snapshot, and at what size. Pure;
// drawing them is up to the client. Changing these rules changes the image, so
// bump `RENDERER_VERSION` with them.

import { unionRects, type Rect } from "./work";

export type ImageLimits = { maxEdge: number; maxTokens: number; patch: number };

export type Tile = {
  /** The part of the Canvas this tile shows, in Canvas units. */
  rect: Rect;
  width: number;
  height: number;
};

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
  { maxEdge, maxTokens, patch }: ImageLimits,
): Tile[] {
  const content = unionRects([problem, ...regions]);
  const left = Math.max(0, Math.floor(content.x - MARGIN));
  const top = Math.max(0, Math.floor(content.y - MARGIN));
  const right = Math.min(canvasWidth, Math.ceil(content.x + content.w + MARGIN));
  const bottom = Math.ceil(content.y + content.h + MARGIN);
  const width = right - left;

  const scale = Math.min(SCALE, maxEdge / width);
  const patchesAcross = Math.ceil((width * scale) / patch);
  const patchesDown = Math.min(Math.floor(maxTokens / patchesAcross), Math.floor(maxEdge / patch));
  const tallest = Math.floor((patchesDown * patch) / scale);

  const blocks = [problem, ...regions].map((r) => ({
    top: Math.floor(r.y - TAG_ROOM),
    bottom: r.y + r.h,
  }));
  const tiles: Tile[] = [];
  for (let tileTop = top; tileTop < bottom; ) {
    let cut = Math.min(bottom, tileTop + tallest);
    if (cut < bottom) {
      // Cutting through ink beats a sliver of a tile.
      const lowest = tileTop + tallest / 2;
      const straddled = () => blocks.find((b) => b.top > lowest && b.top < cut && cut < b.bottom);
      for (let block = straddled(); block; block = straddled()) cut = block.top;
    }
    const height = cut - tileTop;
    tiles.push({
      rect: { x: left, y: tileTop, w: width, h: height },
      width: Math.floor(width * scale),
      height: Math.floor(height * scale),
    });
    tileTop = cut;
  }
  return tiles;
}
