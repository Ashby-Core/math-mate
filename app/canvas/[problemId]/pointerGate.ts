// Decides which pointers write on the Canvas: palm rejection (touch is ignored
// while a pen is active) and two-finger scrolling.

export type PointerKind = "pen" | "touch" | "mouse";

/** How long after a pen was last down or hovering a touch still counts as a palm. */
const PEN_LINGER_MS = 1000;
/** Two fingers landing within this of each other mean scroll, not write. */
const PAN_WINDOW_MS = 200;

export function createPointerGate() {
  let writer: { id: number; kind: PointerKind; since: number } | null = null;
  const panning = new Set<number>();
  let penAt = -Infinity;

  return {
    /**
     * `"draw"` starts a stroke; `"replace"` does too, after discarding the one
     * in progress; `"pan"` discards it and scrolls; `"ignore"` does nothing.
     */
    down(id: number, kind: PointerKind, time: number): "draw" | "replace" | "pan" | "ignore" {
      if (kind === "pen") {
        penAt = time;
        if (writer?.kind === "pen") return "ignore";
        const replaced = writer !== null || panning.size > 0;
        panning.clear();
        writer = { id, kind, since: time };
        return replaced ? "replace" : "draw";
      }
      if (kind === "touch") {
        if (writer?.kind === "pen" || time - penAt < PEN_LINGER_MS) return "ignore";
        if (writer?.kind === "touch" && time - writer.since < PAN_WINDOW_MS) {
          panning.add(writer.id).add(id);
          writer = null;
          return "pan";
        }
      }
      if (writer || panning.size) return "ignore";
      writer = { id, kind, since: time };
      return "draw";
    },

    role(id: number): "draw" | "pan" | null {
      if (writer?.id === id) return "draw";
      return panning.has(id) ? "pan" : null;
    },

    /** A pen was noticed without going down (hovering). */
    penSeen(time: number) {
      penAt = time;
    },

    up(id: number, time: number) {
      if (writer?.id === id) {
        if (writer.kind === "pen") penAt = time;
        writer = null;
      }
      panning.delete(id);
    },
  };
}
