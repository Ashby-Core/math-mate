import { describe, expect, it } from "vitest";
import { WIDTH } from "./draw";
import { placeTypedMath } from "./typedMath";

const at = { x: 100, y: 300 };

describe("placeTypedMath", () => {
  it("makes a box the size of the expression, centred on the spot's height", () => {
    const line = placeTypedMath("x=7", at, WIDTH)!;
    expect(line).toMatchObject({ latex: "x=7", x: 100 });
    expect(line.y + line.h / 2).toBeCloseTo(at.y, 0);
    expect(line.w).toBeGreaterThan(40);
    expect(line.w).toBeLessThan(100);

    const fraction = placeTypedMath("x=\\frac{14}{2}", at, WIDTH)!;
    expect(fraction.h).toBeGreaterThan(line.h * 2);
  });

  it("keeps a flat symbol tall enough to see and erase", () => {
    expect(placeTypedMath("-", at, WIDTH)!.h).toBeGreaterThanOrEqual(18);
  });

  it("keeps the expression on the Canvas", () => {
    const nearEdge = placeTypedMath("x=7", { x: WIDTH - 5, y: 0 }, WIDTH)!;
    expect(nearEdge.x + nearEdge.w).toBeLessThanOrEqual(WIDTH);
    expect(nearEdge.y).toBe(0);

    const long = placeTypedMath(Array(80).fill("x").join("+"), at, WIDTH)!;
    expect(long.x).toBeGreaterThanOrEqual(0);
    expect(long.x + long.w).toBeLessThanOrEqual(WIDTH);
  });

  it.each([
    ["nothing", "  "],
    ["broken LaTeX", "\\frac{1"],
    ["more than the log accepts", "x".repeat(1001)],
  ])("refuses %s", (_name, latex) => {
    expect(placeTypedMath(latex, at, WIDTH)).toBeNull();
  });
});
