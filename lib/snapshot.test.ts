import { describe, expect, it } from "vitest";
import { CHECK_IMAGE_LIMITS } from "@/app/tutor/constants";
import { planSnapshot } from "./snapshot";
import type { Rect } from "./work";

const problem: Rect = { x: 24, y: 24, w: 600, h: 60 };
const plan = (ink: Rect[]) => planSnapshot(problem, ink, 880, CHECK_IMAGE_LIMITS);

/** Lines of ink 40 tall, one every 70 units. */
const lines = (count: number): Rect[] =>
  Array.from({ length: count }, (_, i) => ({ x: 100, y: 150 + i * 70, w: 300, h: 40 }));

describe("planSnapshot", () => {
  it("crops to the Problem and the ink, with a margin", () => {
    const [tile, ...rest] = plan([{ x: 100, y: 200, w: 700, h: 100 }]);
    expect(rest).toEqual([]);
    expect(tile.rect).toEqual({ x: 0, y: 0, w: 824, h: 324 });
  });

  it("renders at twice Canvas size", () => {
    expect(plan([])[0]).toMatchObject({ width: 1296, height: 216 });
  });

  it("stays on the Canvas when ink runs off its edges", () => {
    const [tile] = plan([{ x: -50, y: 200, w: 1000, h: 40 }]);
    expect(tile.rect).toMatchObject({ x: 0, w: 880 });
  });

  it("cuts very tall Work into tiles that each fit the model's image limits", () => {
    const tiles = plan(lines(100));
    expect(tiles.length).toBeGreaterThan(1);
    for (const { width, height } of tiles) {
      expect(Math.max(width, height)).toBeLessThanOrEqual(2576);
      expect(Math.ceil(width / 28) * Math.ceil(height / 28)).toBeLessThanOrEqual(4784);
    }
  });

  it("covers the whole crop with tiles that meet exactly", () => {
    const tiles = plan(lines(100));
    tiles.slice(1).forEach((t, i) => expect(t.rect.y).toBe(tiles[i].rect.y + tiles[i].rect.h));
    const last = tiles.at(-1)!.rect;
    expect(last.y + last.h).toBe(150 + 99 * 70 + 40 + 24);
  });

  it("cuts between Regions rather than through one", () => {
    const ink = lines(100);
    for (const { rect } of plan(ink).slice(1)) {
      expect(ink.filter((r) => r.y < rect.y && rect.y < r.y + r.h)).toEqual([]);
    }
  });

  it("does not shred staggered columns into slivers to avoid cutting ink", () => {
    const column = (x: number, offset: number) =>
      Array.from({ length: 30 }, (_, i) => ({ x, y: 150 + offset + i * 100, w: 300, h: 80 }));
    const tiles = plan([...column(50, 0), ...column(500, 50)]);
    for (const { rect } of tiles.slice(0, -1)) expect(rect.h).toBeGreaterThan(500);
  });

  it("cuts through ink that is taller than a whole tile", () => {
    const tiles = plan([{ x: 100, y: 150, w: 700, h: 3000 }]);
    expect(tiles.length).toBeGreaterThan(1);
    expect(tiles.at(-1)!.rect.y + tiles.at(-1)!.rect.h).toBe(3174);
  });
});
