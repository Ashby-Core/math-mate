import { describe, expect, it } from "vitest";
import { createPointerGate } from "./pointerGate";

describe("createPointerGate", () => {
  it("lets a finger or the mouse write when no pen is around", () => {
    expect(createPointerGate().down(1, "touch", 0)).toBe("draw");
    expect(createPointerGate().down(1, "mouse", 0)).toBe("draw");
  });

  it("ignores a palm while the pen is down, hovering or just lifted", () => {
    const gate = createPointerGate();
    gate.down(1, "pen", 0);
    expect(gate.down(2, "touch", 5000)).toBe("ignore");
    gate.up(1, 6000);
    expect(gate.down(3, "touch", 6500)).toBe("ignore");
    gate.penSeen(9000);
    expect(gate.down(4, "touch", 9500)).toBe("ignore");
    expect(gate.down(5, "touch", 12000)).toBe("draw");
  });

  it("discards a palm that landed before the pen", () => {
    const gate = createPointerGate();
    gate.down(1, "touch", 0);
    expect(gate.down(2, "pen", 50)).toBe("replace");
    expect(gate.role(1)).toBeNull();
    expect(gate.role(2)).toBe("draw");
  });

  it("scrolls with two fingers put down together, and neither writes", () => {
    const gate = createPointerGate();
    gate.down(1, "touch", 0);
    expect(gate.down(2, "touch", 80)).toBe("pan");
    expect([gate.role(1), gate.role(2)]).toEqual(["pan", "pan"]);
    gate.up(1, 500);
    expect(gate.role(2)).toBe("pan");
    gate.up(2, 600);
    expect(gate.down(3, "touch", 700)).toBe("draw");
  });

  it("keeps a finger's stroke when another touch lands mid-stroke", () => {
    const gate = createPointerGate();
    gate.down(1, "touch", 0);
    expect(gate.down(2, "touch", 900)).toBe("ignore");
    expect(gate.role(1)).toBe("draw");
  });
});
