// PROTOTYPE — throwaway. Geometry for the handwriting prototype: strokes, the
// in-memory event log, Region clustering (set-of-marks), the grid fallback, and
// the snapshot sizing Claude applies to images. Not production code.

export type Point = { x: number; y: number; t: number; p: number };

export type Stroke = { id: number; points: Point[]; width: number };

export type WorkEvent =
  | { seq: number; t: number; kind: "stroke_added"; stroke: Stroke }
  | { seq: number; t: number; kind: "stroke_erased"; strokeIds: number[] }
  | { seq: number; t: number; kind: "cleared" };

export type Rect = { x: number; y: number; w: number; h: number };

/** Replays the event log up to (and including) `uptoSeq` into the visible strokes. */
export function replay(events: WorkEvent[], uptoSeq = Infinity): Stroke[] {
  const live = new Map<number, Stroke>();
  for (const e of events) {
    if (e.seq > uptoSeq) break;
    if (e.kind === "stroke_added") live.set(e.stroke.id, e.stroke);
    else if (e.kind === "stroke_erased") e.strokeIds.forEach((id) => live.delete(id));
    else live.clear();
  }
  return [...live.values()];
}

export function strokeBounds(s: Stroke): Rect {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of s.points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const pad = s.width / 2;
  return { x: minX - pad, y: minY - pad, w: maxX - minX + 2 * pad, h: maxY - minY + 2 * pad };
}

export function unionRects(rects: Rect[]): Rect | null {
  if (rects.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function rectsWithin(a: Rect, b: Rect, gap: number): boolean {
  return (
    a.x - gap <= b.x + b.w &&
    b.x - gap <= a.x + a.w &&
    a.y - gap <= b.y + b.h &&
    b.y - gap <= a.y + a.h
  );
}

export type Region = { id: number; strokeIds: number[]; bounds: Rect };

/**
 * Groups strokes into Regions: strokes whose bounding boxes come within
 * `gap` px of each other (in any direction) end up in the same Region
 * (union-find over pairwise proximity). Regions are numbered in reading order:
 * top-to-bottom by row band, then left-to-right.
 */
export function clusterRegions(strokes: Stroke[], gap: number): Region[] {
  const n = strokes.length;
  const bounds = strokes.map(strokeBounds);
  const parent = strokes.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (rectsWithin(bounds[i], bounds[j], gap)) parent[find(i)] = find(j);
    }
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    groups.set(root, [...(groups.get(root) ?? []), i]);
  }
  const regions = [...groups.values()].map((idx) => ({
    strokeIds: idx.map((i) => strokes[i].id),
    bounds: unionRects(idx.map((i) => bounds[i]))!,
  }));
  // Reading order: band rows by vertical centre (40px bands), then by x.
  regions.sort((a, b) => {
    const rowA = Math.floor((a.bounds.y + a.bounds.h / 2) / 40);
    const rowB = Math.floor((b.bounds.y + b.bounds.h / 2) / 40);
    return rowA !== rowB ? rowA - rowB : a.bounds.x - b.bounds.x;
  });
  return regions.map((r, i) => ({ id: i + 1, ...r }));
}

/** Grid fallback: column letters A.., row numbers 1.., fixed cell size. */
export function gridCellLabel(col: number, row: number): string {
  return `${String.fromCharCode(65 + col)}${row + 1}`;
}

export function gridCellRect(label: string, cell: number): Rect | null {
  const m = /^([A-Z])(\d+)$/.exec(label.trim().toUpperCase());
  if (!m) return null;
  const col = m[1].charCodeAt(0) - 65;
  const row = Number(m[2]) - 1;
  return { x: col * cell, y: row * cell, w: cell, h: cell };
}

/**
 * The size Claude resizes an image to (port of the API's documented rule):
 * largest aspect-preserving size within both the long-edge and visual-token
 * limits. We render the snapshot at exactly this size so nothing is resized
 * server-side and we can report the effective handwriting scale.
 */
export function claudeResizedSize(
  width: number,
  height: number,
  maxEdge: number,
  maxTokens: number,
): { w: number; h: number } {
  const fits = (w: number, h: number) =>
    Math.ceil(w / 28) * 28 <= maxEdge &&
    Math.ceil(h / 28) * 28 <= maxEdge &&
    Math.ceil(w / 28) * Math.ceil(h / 28) <= maxTokens;
  if (fits(width, height)) return { w: width, h: height };
  if (height > width) {
    const r = claudeResizedSize(height, width, maxEdge, maxTokens);
    return { w: r.h, h: r.w };
  }
  const aspect = width / height;
  let lo = 1, hi = width;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(mid, Math.max(Math.round(mid / aspect), 1))) lo = mid;
    else hi = mid;
  }
  return { w: lo, h: Math.max(Math.round(lo / aspect), 1) };
}

/** Image limits by model tier (Claude 4.7+ is high-resolution). */
export function imageLimitsFor(model: string): { maxEdge: number; maxTokens: number } {
  const highRes = !/^claude-(sonnet|opus|haiku)-4-[0-6]/.test(model);
  return highRes ? { maxEdge: 2576, maxTokens: 4784 } : { maxEdge: 1568, maxTokens: 1568 };
}
