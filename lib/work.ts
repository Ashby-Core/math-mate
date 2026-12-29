// The Work a Student writes on a Canvas, as an append-only log of events. Pure
// and shared by the client and server: nothing here touches the DOM, the
// network or the database. The log is never rewritten — erasing, clearing and
// undo are all further events.

export type Point = { x: number; y: number; t: number; p: number };
export type StrokeTool = "pen" | "touch" | "mouse";
export type Stroke = { id: number; points: Point[]; width: number; tool: StrokeTool };

/** What happened, before the log stamps it with a `seq` and a time. */
export type WorkAction = (
  | { kind: "stroke_added"; stroke: Stroke }
  | { kind: "stroke_erased"; strokeIds: number[] }
  | { kind: "cleared" }
) & {
  /** Set on events written by undo: the `seq` of the event being reversed. */
  undoes?: number;
};

export type WorkEvent = WorkAction & { seq: number; t: number };

/**
 * The compact stored and wire form of one event:
 * `[seq, t, "a", id, width, tool, points, start, undoes?]`
 * `[seq, t, "e", strokeIds, undoes?]`
 * `[seq, t, "c", undoes?]`
 * `points` is flat `[x, y, t, p, …]`: x and y are deltas from the previous
 * point, t is relative to the stroke's start, p is pressure in hundredths.
 * `start` is the stroke's first point time relative to the event's `t`.
 */
export type EncodedEvent = (number | string | number[])[];

/** The `seq` of an event in its encoded form. */
export const encodedSeq = (e: EncodedEvent) => e[0] as number;

/** How far (in Canvas units) simplification may move a stroke's path. */
const TOLERANCE = 0.75;

const TOOLS: StrokeTool[] = ["pen", "touch", "mouse"];

/** Distance from `p` to the segment `a`–`b`. */
export function distanceToSegment(
  p: { x: number; y: number },
  a: { x: number; y: number },
  b: { x: number; y: number },
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const u = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - a.x - u * dx, p.y - a.y - u * dy);
}

/** Ramer–Douglas–Peucker point thinning; iterative so long strokes can't overflow. */
function simplify(points: Point[]): Point[] {
  if (points.length < 3) return points;
  const keep = new Array<boolean>(points.length).fill(false);
  keep[0] = keep[points.length - 1] = true;
  const spans: [number, number][] = [[0, points.length - 1]];
  while (spans.length) {
    const [from, to] = spans.pop()!;
    let farthest = -1;
    let max = TOLERANCE;
    for (let i = from + 1; i < to; i++) {
      const d = distanceToSegment(points[i], points[from], points[to]);
      if (d > max) [farthest, max] = [i, d];
    }
    if (farthest === -1) continue;
    keep[farthest] = true;
    spans.push([from, farthest], [farthest, to]);
  }
  return points.filter((_, i) => keep[i]);
}

function encodeEvent(e: WorkEvent): EncodedEvent {
  const undoes = e.undoes === undefined ? [] : [e.undoes];
  const t = Math.round(e.t);
  if (e.kind === "cleared") return [e.seq, t, "c", ...undoes];
  if (e.kind === "stroke_erased") return [e.seq, t, "e", e.strokeIds, ...undoes];

  const points = simplify(
    e.stroke.points.map((p) => ({
      x: Math.round(p.x),
      y: Math.round(p.y),
      t: Math.round(p.t),
      p: Math.round(p.p * 100),
    })),
  );
  const start = points[0]?.t ?? t;
  const flat = points.flatMap((p, i) => {
    const prev = i ? points[i - 1] : { x: 0, y: 0 };
    return [p.x - prev.x, p.y - prev.y, p.t - start, p.p];
  });
  const { id, width, tool } = e.stroke;
  return [e.seq, t, "a", id, width, tool, flat, start - t, ...undoes];
}

export function encodeEvents(events: WorkEvent[]): EncodedEvent[] {
  return events.map(encodeEvent);
}

function check(ok: boolean): asserts ok {
  if (!ok) throw new Error("Malformed Work event");
}

const int = (v: unknown): number => {
  check(Number.isSafeInteger(v));
  return v as number;
};

/** A `seq` or stroke id: a positive integer that fits a Postgres `int`. */
const id = (v: unknown): number => {
  check(int(v) > 0 && int(v) <= 2_147_483_647);
  return v as number;
};

const list = (v: unknown): unknown[] => {
  check(Array.isArray(v));
  return v as unknown[];
};

function decodeEvent(input: unknown): WorkEvent {
  const [rawSeq, rawT, kind, ...rest] = list(input);
  const base = { seq: id(rawSeq), t: int(rawT) };
  const undone = (v: unknown) => (v === undefined ? {} : { undoes: id(v) });

  if (kind === "c") return { ...base, kind: "cleared", ...undone(rest[0]) };
  if (kind === "e") {
    return { ...base, kind: "stroke_erased", strokeIds: list(rest[0]).map(id), ...undone(rest[1]) };
  }

  check(kind === "a");
  const [strokeId, width, tool, rawFlat, rawStart, undoes] = rest;
  check(typeof width === "number" && width > 0);
  check(TOOLS.includes(tool as StrokeTool));
  const flat = list(rawFlat).map(int);
  check(flat.length > 0 && flat.length % 4 === 0);
  const start = base.t + int(rawStart);

  const points: Point[] = [];
  let x = 0;
  let y = 0;
  for (let i = 0; i < flat.length; i += 4) {
    x += flat[i];
    y += flat[i + 1];
    points.push({ x, y, t: start + flat[i + 2], p: flat[i + 3] / 100 });
  }
  const stroke = { id: id(strokeId), width: width as number, tool: tool as StrokeTool, points };
  return { ...base, kind: "stroke_added", stroke, ...undone(undoes) };
}

/** Decodes untrusted input (a request body or a stored row); throws if malformed. */
export function decodeEvents(input: unknown): WorkEvent[] {
  return list(input).map(decodeEvent);
}

/** The strokes visible after applying every event up to and including `uptoSeq`. */
export function replay(events: WorkEvent[], uptoSeq = Infinity): Stroke[] {
  const live = new Map<number, Stroke>();
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (e.seq > uptoSeq) break;
    if (e.kind === "stroke_added") live.set(e.stroke.id, e.stroke);
    else if (e.kind === "stroke_erased") e.strokeIds.forEach((id) => live.delete(id));
    else live.clear();
  }
  return [...live.values()];
}

/**
 * The new events that reverse the latest action not yet undone, or `[]` when
 * there is nothing to undo. Undoing an erase or a clear re-adds the strokes it
 * removed; all of the returned events belong to one undo step.
 */
export function undoActions(events: WorkEvent[]): WorkAction[] {
  const done = new Map<number, WorkEvent>();
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (e.undoes === undefined) done.set(e.seq, e);
    else done.delete(e.undoes);
  }

  for (const e of [...done.values()].reverse()) {
    const undoes = e.seq;
    if (e.kind === "stroke_added") {
      return [{ kind: "stroke_erased", strokeIds: [e.stroke.id], undoes }];
    }
    const removed = replay(events, e.seq - 1).filter(
      (s) => e.kind === "cleared" || e.strokeIds.includes(s.id),
    );
    if (removed.length) {
      return removed.map((stroke) => ({ kind: "stroke_added", stroke, undoes }));
    }
  }
  return [];
}

/** Whether everything a note was anchored to has been erased from the Canvas. */
export function isResolved(anchoredItemIds: number[], strokes: Stroke[]): boolean {
  if (anchoredItemIds.length === 0) return false;
  return !strokes.some((stroke) => anchoredItemIds.includes(stroke.id));
}

/** Ids of the strokes whose path passes within `radius` of a point (the eraser). */
export function strokesAt(
  strokes: Stroke[],
  at: { x: number; y: number },
  radius: number,
): number[] {
  return strokes
    .filter((s) =>
      s.points.some((p, i) => distanceToSegment(at, s.points[i - 1] ?? p, p) <= radius),
    )
    .map((s) => s.id);
}

/** An inclusive range of `seq` numbers, as covered by one stored batch. */
export type SeqRange = { firstSeq: number; lastSeq: number };

/** The highest `seq` such that every event from 1 up to it is covered. */
export function highestContiguousSeq(ranges: SeqRange[]): number {
  let highest = 0;
  for (const r of [...ranges].sort((a, b) => a.firstSeq - b.firstSeq)) {
    if (r.firstSeq > highest + 1) break;
    highest = Math.max(highest, r.lastSeq);
  }
  return highest;
}

/**
 * Renumbers events this device never got to the server so they follow a log
 * that has since been written elsewhere. A new stroke whose id the other
 * writer also used gets a fresh one, and later erases and undos follow it.
 */
export function rebaseUnsent(stored: WorkEvent[], unsent: WorkEvent[]): WorkEvent[] {
  const addedId = (e: WorkEvent) => (e.kind === "stroke_added" ? e.stroke.id : 0);
  const from = Math.min(...unsent.map((e) => e.seq));
  const theirs = new Set(stored.filter((e) => e.seq >= from).map(addedId));
  let nextId = Math.max(0, ...[...stored, ...unsent].map(addedId));
  const lastSeq = Math.max(0, ...stored.map((e) => e.seq));

  const ids = new Map<number, number>();
  const seqs = new Map<number, number>();
  const idOf = (id: number) => ids.get(id) ?? id;

  return [...unsent]
    .sort((a, b) => a.seq - b.seq)
    .map((e, i) => {
      seqs.set(e.seq, lastSeq + i + 1);
      if (e.kind === "stroke_added" && e.undoes === undefined && theirs.has(e.stroke.id)) {
        ids.set(e.stroke.id, ++nextId);
      }
      const moved = {
        ...e,
        seq: lastSeq + i + 1,
        ...(e.undoes === undefined ? {} : { undoes: seqs.get(e.undoes) ?? e.undoes }),
      };
      if (moved.kind === "stroke_added") {
        return { ...moved, stroke: { ...moved.stroke, id: idOf(moved.stroke.id) } };
      }
      if (moved.kind === "stroke_erased") {
        return { ...moved, strokeIds: moved.strokeIds.map(idOf) };
      }
      return moved;
    });
}

/**
 * Version of everything that decides what a Check's snapshot looks like. Bump it
 * with any change to clustering, drawing (Problem, strokes, tags), the crop and
 * tile rules or the image limits, so a stored (Session, seq, version) still
 * names one exact image.
 */
export const RENDERER_VERSION = 1;

export type Rect = { x: number; y: number; w: number; h: number };

/** A group of nearby items in the Work that the Tutor can point to. */
export type Region = { number: number; itemIds: number[]; bounds: Rect };

// All in character heights, so clustering follows the size of the writing.
/** How far apart two rows must be to stay separate. */
const ROW_GAP = 0.3;
/** Wider than `ROW_GAP`, so the spaced-out terms of one line stay together. */
const TERM_GAP = 1;
/** A Region taller than this (about two lines) is split into its rows. */
const TALL = 2.5;

/** Strokes flatter than this (dashes, dots) say nothing about writing size. */
const FLAT = 6;
const DEFAULT_CHARACTER_HEIGHT = 30;

export function strokeBounds(s: Stroke): Rect {
  const xs = s.points.map((p) => p.x);
  const ys = s.points.map((p) => p.y);
  const pad = s.width / 2;
  const x = Math.min(...xs) - pad;
  const y = Math.min(...ys) - pad;
  return { x, y, w: Math.max(...xs) + pad - x, h: Math.max(...ys) + pad - y };
}

export function unionRects(rects: Rect[]): Rect {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return {
    x,
    y,
    w: Math.max(...rects.map((r) => r.x + r.w)) - x,
    h: Math.max(...rects.map((r) => r.y + r.h)) - y,
  };
}

type Item = { id: number; bounds: Rect; inkHeight: number; flat: boolean };

function characterHeight(items: Item[]): number {
  const heights = items
    .filter((i) => !i.flat)
    .map((i) => i.inkHeight)
    .sort((a, b) => a - b);
  return heights[Math.floor(heights.length / 2)] ?? DEFAULT_CHARACTER_HEIGHT;
}

/** Groups items whose bounds come within the gaps of each other (union-find). */
function merge(items: Item[], height: number): Item[][] {
  const parent = items.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const near = (a: Rect, b: Rect) =>
    Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w) <= TERM_GAP * height &&
    Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h) <= ROW_GAP * height;

  items.forEach((a, i) => {
    for (let j = i + 1; j < items.length; j++) {
      if (near(a.bounds, items[j].bounds)) parent[find(i)] = find(j);
    }
  });
  const groups = new Map<number, Item[]>();
  items.forEach((item, i) => {
    const root = find(i);
    groups.set(root, [...(groups.get(root) ?? []), item]);
  });
  return [...groups.values()];
}

/** Cuts a group at every horizontal band that has no ink in it. */
function rows(group: Item[]): Item[][] {
  const out: Item[][] = [];
  let bottom = -Infinity;
  for (const item of [...group].sort((a, b) => a.bounds.y - b.bounds.y)) {
    if (item.bounds.y > bottom) out.push([]);
    out[out.length - 1].push(item);
    bottom = Math.max(bottom, item.bounds.y + item.bounds.h);
  }
  // A rule drawn on its own belongs to the row above it.
  return out.reduce<Item[][]>((kept, row) => {
    if (kept.length && row.every((i) => i.flat)) kept[kept.length - 1].push(...row);
    else kept.push(row);
    return kept;
  }, []);
}

/** Top to bottom, then left to right among Regions that sit side by side. */
function readingOrder(regions: Omit<Region, "number">[]): Omit<Region, "number">[] {
  const middle = (r: Rect) => r.y + r.h / 2;
  const lines: Omit<Region, "number">[][] = [];
  let bottom = -Infinity;
  for (const region of [...regions].sort((a, b) => middle(a.bounds) - middle(b.bounds))) {
    const end = region.bounds.y + region.bounds.h;
    if (middle(region.bounds) > bottom) {
      lines.push([]);
      bottom = end;
    }
    // The shortest Region ends the line, so a tall sketch can't swallow the lines beside it.
    bottom = Math.min(bottom, end);
    lines[lines.length - 1].push(region);
  }
  return lines.flatMap((line) => line.sort((a, b) => a.bounds.x - b.bounds.x));
}

export function clusterRegions(strokes: Stroke[]): Region[] {
  const items = strokes.map((s) => {
    const bounds = strokeBounds(s);
    const inkHeight = bounds.h - s.width;
    return { id: s.id, bounds, inkHeight, flat: inkHeight < FLAT };
  });
  const height = characterHeight(items);
  const groups = merge(items, height).flatMap((group) => {
    if (unionRects(group.map((i) => i.bounds)).h <= TALL * height) return [group];
    // A row can hold side-by-side columns that only connected through other rows.
    return rows(group).flatMap((row) => merge(row, height));
  });
  const regions = groups.map((group) => ({
    itemIds: group.map((i) => i.id).sort((a, b) => a - b),
    bounds: unionRects(group.map((i) => i.bounds)),
  }));
  return readingOrder(regions).map((region, i) => ({ number: i + 1, ...region }));
}
