import { describe, expect, it } from "vitest";
import linearSample from "./fixtures/linearSample.json";
import {
  clusterRegions,
  decodeEvents,
  encodeEvents,
  highestContiguousSeq,
  itemsAt,
  nextItemId,
  rebaseUnsent,
  replay,
  undoActions,
  type Point,
  type Stroke,
  type TypedItem,
  type WorkAction,
  type WorkItem,
  type WorkEvent,
  isResolved,
} from "./work";

const point = (x: number, y: number, t: number, p = 0.5): Point => ({ x, y, t, p });

/** Distance from a point to the nearest segment of a polyline. */
function distanceToPath(p: Point, path: Point[]): number {
  return Math.min(
    ...path.slice(1).map((b, i) => {
      const a = path[i];
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const len = dx * dx + dy * dy;
      const u = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
      return Math.hypot(p.x - a.x - u * dx, p.y - a.y - u * dy);
    }),
  );
}

describe("encodeEvents / decodeEvents", () => {
  // A quarter circle sampled densely at fractional coordinates.
  const arc = Array.from({ length: 200 }, (_, i) => {
    const a = (i / 199) * (Math.PI / 2);
    return point(100.3 + 80 * Math.cos(a), 200.7 + 80 * Math.sin(a), 5000 + i * 4);
  });
  const events: WorkEvent[] = [
    { seq: 1, t: 5800, kind: "stroke_added", stroke: { id: 1, width: 2.5, tool: "pen", points: arc } },
    { seq: 2, t: 6000, kind: "stroke_erased", strokeIds: [1] },
    { seq: 3, t: 6500, kind: "cleared" },
    { seq: 4, t: 7000, kind: "stroke_erased", strokeIds: [], undoes: 3 },
  ];
  const decoded = decodeEvents(JSON.parse(JSON.stringify(encodeEvents(events))));

  it("round-trips non-stroke events exactly", () => {
    expect(decoded.slice(1)).toEqual(events.slice(1));
  });

  it("thins a stroke while staying within the simplification tolerance", () => {
    const e = decoded[0];
    if (e.kind !== "stroke_added") throw new Error("expected a stroke");
    expect(e.stroke).toMatchObject({ id: 1, width: 2.5, tool: "pen" });
    expect(e.stroke.points.length).toBeLessThan(arc.length / 4);
    for (const p of arc) expect(distanceToPath(p, e.stroke.points)).toBeLessThan(1.5);
    expect(e.stroke.points[0].t).toBe(5000);
    expect(e.stroke.points.at(-1)!.t).toBe(5796);
  });

  it("stores integers only, and re-encoding what was decoded changes nothing", () => {
    const [, , , , , , points] = encodeEvents(events)[0] as unknown[];
    expect((points as number[]).every(Number.isInteger)).toBe(true);
    expect(encodeEvents(decoded)).toEqual(encodeEvents(events));
  });

  it("keeps a single-point dot", () => {
    const dot: WorkEvent = {
      seq: 1,
      t: 10,
      kind: "stroke_added",
      stroke: { id: 1, width: 2.5, tool: "touch", points: [point(4, 5, 10, 1)] },
    };
    expect(decodeEvents(encodeEvents([dot]))).toEqual([dot]);
  });

  it("round-trips typed math exactly, with and without an undo", () => {
    const added: WorkEvent[] = [
      { seq: 1, t: 10, kind: "typed_added", item: typed(1) },
      { seq: 2, t: 20, kind: "typed_added", item: typed(1), undoes: 1 },
    ];
    expect(decodeEvents(JSON.parse(JSON.stringify(encodeEvents(added))))).toEqual(added);
  });

  it("stores a typed item's box as integers that still cover it", () => {
    const event: WorkEvent = {
      seq: 1,
      t: 10,
      kind: "typed_added",
      item: typed(1, 10.4, 20.6, 30.2, 40.7),
    };
    expect(decodeEvents(encodeEvents([event]))[0]).toMatchObject({
      item: { x: 10, y: 21, w: 31, h: 41 },
    });
  });

  it.each([
    ["not an array", {}],
    ["typed math with no LaTeX", [[1, 0, "t", 1, "", 0, 0, 10, 10]]],
    ["typed math with overlong LaTeX", [[1, 0, "t", 1, "x".repeat(1001), 0, 0, 10, 10]]],
    ["typed math with no size", [[1, 0, "t", 1, "x", 0, 0, 0, 10]]],
    ["an unknown kind", [[1, 0, "x"]]],
    ["a fractional coordinate", [[1, 0, "a", 1, 2.5, "pen", [1.5, 1, 0, 50]]]],
    ["a ragged point list", [[1, 0, "a", 1, 2.5, "pen", [1, 1, 0]]]],
    ["a non-positive seq", [[0, 0, "c"]]],
    ["non-numeric erased ids", [[1, 0, "e", ["a"]]]],
  ])("rejects %s", (_name, input) => {
    expect(() => decodeEvents(input)).toThrow();
  });
});

const stroke = (id: number, x = id * 100): Stroke => ({
  id,
  width: 2.5,
  tool: "pen",
  points: [point(x, 0, 1), point(x + 50, 0, 2)],
});

/** Stamps actions with consecutive seqs, as the client log does. */
const log = (...actions: WorkAction[]): WorkEvent[] =>
  actions.map((a, i) => ({ ...a, seq: i + 1, t: i }));

const add = (id: number): WorkAction => ({ kind: "stroke_added", stroke: stroke(id) });
const erase = (...strokeIds: number[]): WorkAction => ({ kind: "stroke_erased", strokeIds });
const clear: WorkAction = { kind: "cleared" };

const typed = (id: number, x = 100, y = 100, w = 80, h = 30): TypedItem => ({
  id,
  latex: "x=\\frac{1}{2}",
  x,
  y,
  w,
  h,
});

const type = (id: number): WorkAction => ({ kind: "typed_added", item: typed(id) });

const ids = (items: WorkItem[]) => items.map((item) => item.id).sort();

/** Appends one undo step to the log. */
function undo(events: WorkEvent[]): WorkEvent[] {
  const actions = undoActions(events);
  return [...events, ...actions.map((a, i) => ({ ...a, seq: events.length + i + 1, t: 99 }))];
}

describe("replay", () => {
  const events = log(add(1), add(2), erase(1), add(3), clear, add(4));

  it.each([
    [0, []],
    [2, [1, 2]],
    [3, [2]],
    [4, [2, 3]],
    [5, []],
    [6, [4]],
  ])("rebuilds the Canvas at seq %i", (seq, expected) => {
    expect(ids(replay(events, seq))).toEqual(expected);
  });

  it("applies events in seq order whatever order they arrive in", () => {
    expect(ids(replay([...events].reverse(), 4))).toEqual([2, 3]);
  });
});

describe("undoActions", () => {
  it("takes back strokes one at a time, without rewriting the log", () => {
    const once = undo(log(add(1), add(2)));
    expect(ids(replay(once))).toEqual([1]);
    expect(ids(replay(once, 2))).toEqual([1, 2]);
    expect(ids(replay(undo(once)))).toEqual([]);
    expect(undoActions(undo(undo(once)))).toEqual([]);
  });

  it("restores what an erase removed", () => {
    const events = undo(log(add(1), add(2), erase(1, 2)));
    expect(ids(replay(events))).toEqual([1, 2]);
    expect(ids(replay(undo(events)))).toEqual([1]);
  });

  it("restores everything a clear removed, in one step", () => {
    const events = undo(log(add(1), add(2), erase(1), add(3), clear));
    expect(ids(replay(events))).toEqual([2, 3]);
    expect(ids(replay(undo(events)))).toEqual([2]);
  });

  it("skips an action that changed nothing", () => {
    expect(ids(replay(undo(log(add(1), clear, clear))))).toEqual([1]);
  });
});

describe("typed math in the log", () => {
  const events = log(add(1), type(2), erase(2), type(3), clear, type(4));

  it.each([
    [2, [1, 2]],
    [3, [1]],
    [4, [1, 3]],
    [5, []],
    [6, [4]],
  ])("is replayed, erased and cleared like ink at seq %i", (seq, expected) => {
    expect(ids(replay(events, seq))).toEqual(expected);
  });

  it("is taken back by undo, and restored when undo reverses an erase or a clear", () => {
    expect(ids(replay(undo(log(add(1), type(2)))))).toEqual([1]);
    const restored = undo(log(add(1), type(2), erase(1, 2)));
    expect(replay(restored)).toEqual([stroke(1), typed(2)]);
    expect(replay(undo(log(type(2), clear)))).toEqual([typed(2)]);
  });

  it("shares ids with strokes", () => {
    expect(nextItemId(log(add(1), type(2), erase(2)))).toBe(3);
    expect(nextItemId([])).toBe(1);
  });

  it("gets a fresh id when another device used the same one", () => {
    const stored = log(add(1), type(2));
    const unsent: WorkEvent[] = [
      { ...type(2), seq: 2, t: 5 },
      { ...erase(2), seq: 3, t: 6 },
    ];
    const merged = [...stored, ...rebaseUnsent(stored, unsent)];
    expect(ids(replay(merged, 3))).toEqual([1, 2, 3]);
    expect(ids(replay(merged))).toEqual([1, 2]);
  });
});

describe("itemsAt", () => {
  it("hits a stroke anywhere along its path, not only at its points", () => {
    expect(itemsAt([stroke(1), stroke(2)], { x: 125, y: 8 }, 10)).toEqual([1]);
    expect(itemsAt([stroke(1)], { x: 125, y: 20 }, 10)).toEqual([]);
  });

  it("hits typed math anywhere in or near its box", () => {
    expect(itemsAt([typed(1)], { x: 140, y: 115 }, 10)).toEqual([1]);
    expect(itemsAt([typed(1)], { x: 186, y: 115 }, 10)).toEqual([1]);
    expect(itemsAt([typed(1)], { x: 195, y: 115 }, 10)).toEqual([]);
  });
});

describe("highestContiguousSeq", () => {
  const range = (firstSeq: number, lastSeq: number) => ({ firstSeq, lastSeq });

  it("is 0 with nothing stored or when the log doesn't start at 1", () => {
    expect(highestContiguousSeq([])).toBe(0);
    expect(highestContiguousSeq([range(3, 4)])).toBe(0);
  });

  it("stops at the first hole, whatever order the ranges are in", () => {
    expect(highestContiguousSeq([range(8, 9), range(1, 3), range(4, 6)])).toBe(6);
  });
});

describe("rebaseUnsent", () => {
  // Both devices share stroke 1, then each writes on without seeing the other.
  const stored = log(add(1), add(2), add(3));
  const mine = log(add(1), add(2), erase(1, 2))
    .slice(1)
    .map((e) => (e.kind === "stroke_added" ? { ...e, stroke: stroke(2, 900) } : e));
  const undone: WorkEvent = { ...erase(2), seq: 4, t: 9, undoes: 2 };
  const rebased = rebaseUnsent(stored, [...mine, undone]);
  const merged = [...stored, ...rebased];

  it("numbers this device's events after the stored ones", () => {
    expect(rebased.map((e) => e.seq)).toEqual([4, 5, 6]);
  });

  it("keeps both devices' strokes apart, and erases and undo still point at the same ones", () => {
    const seen = replay(merged, 4);
    expect((seen as Stroke[]).map((s) => [s.id, s.points[0].x])).toEqual([
      [1, 100],
      [2, 200],
      [3, 300],
      [4, 900],
    ]);
    // The erase took the shared stroke and this device's own, not the other's.
    expect(ids(replay(merged, 5))).toEqual([2, 3]);
    expect(rebased[2]).toMatchObject({ strokeIds: [4], undoes: 4 });
  });
});

/** A stroke filling the box from (x, y), as one diagonal. */
const mark = (id: number, x: number, y: number, w: number, h: number): Stroke => ({
  id,
  width: 2,
  tool: "pen",
  points: [point(x, y, 0), point(x + w, y + h, 0)],
});

/** A row of glyphs `size` tall, from (x, y), with ids counting up from `id`. */
const row = (id: number, x: number, y: number, glyphs: number, size = 30): Stroke[] =>
  Array.from({ length: glyphs }, (_, i) => mark(id + i, x + i * size, y, size * 0.6, size));

const grouped = (strokes: Stroke[]) =>
  clusterRegions(strokes).map((r) => [...r.itemIds].sort((a, b) => a - b));

describe("clusterRegions", () => {
  it("makes separate lines separate Regions", () => {
    const strokes = [...row(1, 100, 100, 3), ...row(4, 100, 170, 3)];
    expect(grouped(strokes)).toEqual([
      [1, 2, 3],
      [4, 5, 6],
    ]);
  });

  it("numbers each Region and bounds its ink, pen width included", () => {
    expect(clusterRegions(row(1, 100, 100, 2))).toEqual([
      { number: 1, itemIds: [1, 2], bounds: { x: 99, y: 99, w: 50, h: 32 } },
    ]);
  });

  it("scales the gap with the size of the writing", () => {
    const pair = (size: number) => [
      mark(1, 100, 100, size, size),
      mark(2, 100, 100 + size + 14, size, size),
    ];
    expect(grouped(pair(80))).toEqual([[1, 2]]);
    expect(grouped(pair(20))).toEqual([[1], [2]]);
  });

  it("does not let flat strokes such as minus signs shrink the gap", () => {
    const minuses = [2, 3, 4, 5].map((id) => mark(id, 300 + id * 20, 115, 12, 0));
    const strokes = [mark(1, 100, 100, 20, 40), ...minuses, mark(6, 100, 148, 20, 40)];
    expect(grouped(strokes)).toContainEqual([1, 6]);
  });

  it("splits a cramped long multiplication into one Region per row", () => {
    const strokes = [
      ...row(1, 200, 100, 2), //   47
      ...row(3, 170, 134, 3), // × 36
      mark(6, 165, 167, 100, 0), // rule
      ...row(7, 170, 170, 3), //  282
      ...row(10, 140, 204, 4), // 1410
      mark(14, 135, 237, 130, 0), // rule
      ...row(15, 140, 240, 4), // 1692
    ];
    expect(grouped(strokes)).toEqual([
      [1, 2],
      [3, 4, 5, 6],
      [7, 8, 9],
      [10, 11, 12, 13, 14],
      [15, 16, 17, 18],
    ]);
  });

  it("keeps a stacked fraction together", () => {
    const strokes = [
      mark(1, 110, 100, 18, 30),
      mark(2, 100, 135, 40, 0),
      mark(3, 110, 140, 18, 30),
    ];
    expect(grouped(strokes)).toEqual([[1, 2, 3]]);
  });

  it("keeps side-by-side columns apart", () => {
    const strokes = [...row(1, 100, 100, 3), ...row(4, 400, 100, 3)];
    expect(grouped(strokes)).toEqual([
      [1, 2, 3],
      [4, 5, 6],
    ]);
  });

  it("numbers in reading order, however the strokes were written", () => {
    const strokes = [
      ...row(1, 100, 300, 2), // bottom
      ...row(3, 500, 110, 2), // top right, slightly lower than its neighbour
      ...row(5, 100, 100, 2), // top left
    ];
    const expected = [
      [5, 6],
      [3, 4],
      [1, 2],
    ];
    expect(grouped(strokes)).toEqual(expected);
    expect(grouped([...strokes].reverse())).toEqual(expected);
  });

  it("reads lines top to bottom beside a tall sketch", () => {
    const strokes = [
      mark(1, 100, 100, 20, 30),
      mark(2, 150, 260, 20, 30),
      mark(3, 100, 330, 20, 30),
      mark(4, 600, 90, 100, 300),
    ];
    expect(grouped(strokes)).toEqual([[1], [2], [4], [3]]);
  });

  it("finds the four lines of a prototype handwriting sample", () => {
    const strokes: Stroke[] = (linearSample as [number, number[]][]).map(([id, flat]) => ({
      id,
      width: 2.5,
      tool: "mouse",
      points: Array.from({ length: flat.length / 2 }, (_, i) =>
        point(flat[2 * i], flat[2 * i + 1], 0),
      ),
    }));
    const range = (from: number, to: number) =>
      strokes.map((s) => s.id).filter((id) => id >= from && id <= to);
    expect(grouped(strokes)).toEqual([range(1, 16), range(17, 31), range(32, 39), range(40, 46)]);
  });

  it("has no Regions on a blank Canvas", () => {
    expect(clusterRegions([])).toEqual([]);
  });
});

describe("clusterRegions with typed math", () => {
  const itemIds = (items: WorkItem[]) => clusterRegions(items).map((r) => r.itemIds);

  it("bounds a typed item by its box", () => {
    expect(clusterRegions([typed(1, 100, 200, 80, 30)])).toEqual([
      { number: 1, itemIds: [1], bounds: { x: 100, y: 200, w: 80, h: 30 } },
    ]);
  });

  it("keeps typed lines apart and numbers them top to bottom", () => {
    expect(itemIds([typed(1, 100, 150), typed(2, 100, 100)])).toEqual([[2], [1]]);
  });

  it("groups typed items placed side by side", () => {
    expect(itemIds([typed(1, 100, 100), typed(2, 190, 100)])).toEqual([[1, 2]]);
  });

  it("does not let a tall typed fraction widen the gap between lines", () => {
    const fraction = typed(1, 100, 100, 40, 90);
    expect(itemIds([fraction, typed(2, 100, 204)])).toEqual([[1], [2]]);
  });

  it("groups typed math with ink written right beside it", () => {
    expect(itemIds([typed(1, 100, 100), mark(2, 190, 100, 18, 30)])).toEqual([[1, 2]]);
  });
});

describe("isResolved", () => {
  const added = (seq: number): WorkEvent => ({
    seq,
    t: 0,
    kind: "stroke_added",
    stroke: { id: seq, width: 2, tool: "pen", points: [{ x: seq * 20, y: 10, t: 0, p: 0.5 }] },
  });
  const erased = (seq: number, strokeIds: number[]): WorkEvent => ({
    seq,
    t: 0,
    kind: "stroke_erased",
    strokeIds,
  });
  const reloaded = (events: WorkEvent[]) => replay(decodeEvents(encodeEvents(events)));

  it("is true once every anchored stroke has been erased, also after a reload", () => {
    const events = [added(1), added(2), added(3), erased(4, [1, 2])];
    expect(isResolved([1, 2], reloaded(events))).toBe(true);
  });

  it("is false while any anchored stroke is left", () => {
    expect(isResolved([1, 2], reloaded([added(1), added(2), erased(3, [1])]))).toBe(false);
  });

  it("is false for a note anchored to nothing", () => {
    expect(isResolved([], [])).toBe(false);
  });
});
