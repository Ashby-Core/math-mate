import { describe, expect, it } from "vitest";
import {
  decodeEvents,
  encodeEvents,
  highestContiguousSeq,
  rebaseUnsent,
  replay,
  strokesAt,
  undoActions,
  type Point,
  type Stroke,
  type WorkAction,
  type WorkEvent,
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

  it.each([
    ["not an array", {}],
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

const ids = (strokes: Stroke[]) => strokes.map((s) => s.id).sort();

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

describe("strokesAt", () => {
  it("hits a stroke anywhere along its path, not only at its points", () => {
    expect(strokesAt([stroke(1), stroke(2)], { x: 125, y: 8 }, 10)).toEqual([1]);
    expect(strokesAt([stroke(1)], { x: 125, y: 20 }, 10)).toEqual([]);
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
    expect(seen.map((s) => [s.id, s.points[0].x])).toEqual([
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
