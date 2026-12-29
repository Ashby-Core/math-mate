import { useState } from "react";
import type { Annotation } from "@/app/queries/annotations";
import type { Rect } from "@/lib/work";
import { WIDTH } from "./draw";

const NOTE_WIDTH = 260;
const GAP = 12;

/**
 * The notes anchored to the Work, each beside its strokes: to the right where
 * there is room, else below. Only the newest starts open, so older ones don't
 * cover the Canvas.
 */
export default function AnnotationNotes({
  notes,
  scale,
}: {
  notes: (Annotation & { bounds: Rect })[];
  scale: number;
}) {
  const [toggled, setToggled] = useState<Record<string, boolean>>({});

  return notes.map(({ id, note, bounds }, index) => {
    const open = toggled[id] ?? index === notes.length - 1;
    const right = bounds.x + bounds.w + GAP;
    const fits = right * scale + NOTE_WIDTH <= WIDTH * scale;
    const left = fits
      ? right * scale
      : Math.max(0, Math.min(bounds.x * scale, WIDTH * scale - NOTE_WIDTH));
    const top = (fits ? bounds.y : bounds.y + bounds.h + GAP) * scale;

    return (
      <button
        key={id}
        type="button"
        aria-expanded={open}
        className="absolute z-[1] cursor-pointer rounded border border-amber-300 bg-amber-50 p-2 text-left text-sm text-gray-800 shadow"
        style={{ left, top, width: open ? NOTE_WIDTH : undefined }}
        // Tapping a note must not draw on the Canvas underneath.
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        onClick={() => setToggled((all) => ({ ...all, [id]: !open }))}
      >
        {open ? note || "…" : "Tutor note"}
      </button>
    );
  });
}
