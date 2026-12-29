import { describe, expect, it } from "vitest";
import { cardSpot, pinSpots, PIN_SIZE } from "./noteLayout";

const box = (x: number, y: number, w = 100, h = 40) => ({ x, y, w, h });

describe("pinSpots", () => {
  it("puts a pin just off the top-left corner of its strokes", () => {
    expect(pinSpots([box(100, 200)])).toEqual([{ x: 100 - PIN_SIZE / 2, y: 200 - PIN_SIZE / 2 }]);
  });

  it("keeps a pin on the Canvas", () => {
    expect(pinSpots([box(0, 0)])).toEqual([{ x: PIN_SIZE / 2, y: PIN_SIZE / 2 }]);
  });

  it("sets pins for the same strokes side by side", () => {
    const [first, second, third] = pinSpots([box(100, 200), box(100, 200), box(104, 202)]);
    expect(second.x - first.x).toBeGreaterThanOrEqual(PIN_SIZE);
    expect(third.x - second.x).toBeGreaterThanOrEqual(PIN_SIZE);
  });
});

describe("cardSpot", () => {
  it("is beside the strokes when there is room", () => {
    const spot = cardSpot(box(100, 200), 260, 800);
    expect(spot.x).toBeGreaterThan(200);
    expect(spot.y).toBe(200);
  });

  it("is below them, within the Canvas, when there isn't", () => {
    const spot = cardSpot(box(600, 200), 260, 800);
    expect(spot).toEqual({ x: 540, y: expect.any(Number) });
    expect(spot.y).toBeGreaterThan(240);
  });
});
