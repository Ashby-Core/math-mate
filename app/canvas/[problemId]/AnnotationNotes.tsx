import { useRef, useState } from "react";
import type { Annotation } from "@/app/queries/annotations";
import type { Rect } from "@/lib/work";
import { WIDTH } from "./draw";
import { cardSpot, pinSpots, PIN_SIZE } from "./noteLayout";

const NOTE_WIDTH = 260;
/** How far a press must travel, in screen pixels, to be a drag rather than a tap. */
const DRAG_SLOP = 5;
/** Where on a card's height the line from its pin ends. */
const LINE_END = 18;

type Offset = { x: number; y: number };

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

/**
 * A numbered pin beside the strokes of each note, and the one open note. An open
 * note can be dragged off anything it covers, and stays joined to its pin by a
 * line.
 */
export default function AnnotationNotes({
  notes,
  scale,
  openId,
  onOpen,
}: {
  notes: (Annotation & { number: number; bounds: Rect })[];
  scale: number;
  openId: string | null;
  onOpen: (id: string | null) => void;
}) {
  /** How far each note has been dragged, in Canvas units so it survives resizing. */
  const [offsets, setOffsets] = useState<Record<string, Offset>>({});
  const pressRef = useRef<{ x: number; y: number; from: Offset; dragged: boolean } | null>(null);

  const canvasWidth = WIDTH * scale;
  const boxes = notes.map(({ bounds }) => ({
    x: bounds.x * scale,
    y: bounds.y * scale,
    w: bounds.w * scale,
    h: bounds.h * scale,
  }));
  const pins = pinSpots(boxes);
  const index = notes.findIndex((note) => note.id === openId);
  const open = notes[index];

  let card = null;
  if (open) {
    const home = cardSpot(boxes[index], NOTE_WIDTH, canvasWidth);
    const offset = offsets[open.id];
    // Kept on the Canvas, so a note can't be dragged somewhere it can't be reached.
    const left = clamp(home.x + (offset?.x ?? 0) * scale, 0, canvasWidth - PIN_SIZE * 2);
    const top = Math.max(0, home.y + (offset?.y ?? 0) * scale);
    const pin = pins[index];

    card = (
      <>
        {offset && (
          <svg className="pointer-events-none absolute inset-0 z-[1] h-full w-full overflow-visible">
            <line
              x1={pin.x}
              y1={pin.y}
              x2={clamp(pin.x, left, left + NOTE_WIDTH)}
              y2={top + LINE_END}
              className="stroke-amber-500"
              strokeWidth={1.5}
            />
          </svg>
        )}
        <button
          key={open.id}
          type="button"
          aria-label={`Close note ${open.number}`}
          className="absolute z-[2] cursor-grab touch-none select-none rounded border border-amber-300 bg-amber-50 p-2 text-left text-sm text-gray-800 shadow active:cursor-grabbing"
          style={{ left, top, width: NOTE_WIDTH }}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            const from = { x: (left - home.x) / scale, y: (top - home.y) / scale };
            pressRef.current = { x: e.clientX, y: e.clientY, from, dragged: false };
          }}
          onPointerMove={(e) => {
            const press = pressRef.current;
            if (!press || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
            const moved = { x: e.clientX - press.x, y: e.clientY - press.y };
            press.dragged ||= Math.hypot(moved.x, moved.y) > DRAG_SLOP;
            if (!press.dragged) return;
            setOffsets((all) => ({
              ...all,
              [open.id]: { x: press.from.x + moved.x / scale, y: press.from.y + moved.y / scale },
            }));
          }}
          onClick={(e) => {
            // A drag ends in a click too; `detail` is 0 for one from the keyboard.
            if (e.detail !== 0 && pressRef.current?.dragged) return;
            onOpen(null);
          }}
        >
          {open.note || "…"}
        </button>
      </>
    );
  }

  return (
    <>
      {notes.map(({ id, number }, i) => (
        <button
          key={id}
          type="button"
          aria-label={`Tutor note ${number}`}
          aria-expanded={id === openId}
          className={`absolute z-[3] flex -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-amber-500 text-xs font-bold text-gray-900 shadow ${
            id === openId ? "bg-amber-400" : "bg-amber-100"
          }`}
          style={{ left: pins[i].x, top: pins[i].y, width: PIN_SIZE, height: PIN_SIZE }}
          onClick={() => onOpen(id === openId ? null : id)}
        >
          {number}
        </button>
      ))}
      {card}
    </>
  );
}
