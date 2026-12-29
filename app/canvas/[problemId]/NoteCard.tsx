import { useRef, type ReactElement } from "react";
import type { ThreadMessage } from "@/app/queries/threads";
import { PIN_SIZE } from "./noteLayout";
import Thread, { type ThreadControls } from "./Thread";

export const NOTE_WIDTH = 280;
/** How far a press must travel, in screen pixels, to be a drag rather than a tap. */
const DRAG_SLOP = 5;
/** Where on a card's height the line from its pin ends. */
const LINE_END = 18;

type Spot = { x: number; y: number };

type NoteCardProps = {
  annotationId: string;
  number: number;
  note: string;
  thread: ThreadMessage[];
  controls: ThreadControls;
  /** The centre of the note's pin, in screen pixels. */
  pin: Spot;
  /** Where the card sits until dragged, in screen pixels. */
  home: Spot;
  /** How far it has been dragged, in Canvas units so it survives resizing. */
  offset: Spot | undefined;
  scale: number;
  canvasWidth: number;
  onDrag: (offset: Spot) => void;
  onClose: () => void;
};

type NoteCardOutput = ReactElement;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

/** An open note. Dragged off its spot, it stays joined to its pin by a line. */
export default function NoteCard({
  annotationId,
  number,
  note,
  thread,
  controls,
  pin,
  home,
  offset,
  scale,
  canvasWidth,
  onDrag,
  onClose,
}: NoteCardProps): NoteCardOutput {
  const pressRef = useRef<{ x: number; y: number; from: Spot; dragged: boolean } | null>(null);
  // Kept on the Canvas, so a note can't be dragged somewhere it can't be reached.
  const left = clamp(home.x + (offset?.x ?? 0) * scale, 0, canvasWidth - PIN_SIZE * 2);
  const top = Math.max(0, home.y + (offset?.y ?? 0) * scale);

  return (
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
      <div
        role="group"
        aria-label={`Note ${number}`}
        className="absolute z-[2] space-y-2 rounded border border-amber-300 bg-amber-50 p-2 text-left text-sm text-gray-800 shadow"
        style={{ left, top, width: NOTE_WIDTH }}
      >
        <div className="flex items-center justify-between">
          <div
            className="flex-1 cursor-grab touch-none select-none text-xs font-semibold text-gray-600 active:cursor-grabbing"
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
              onDrag({ x: press.from.x + moved.x / scale, y: press.from.y + moved.y / scale });
            }}
          >
            Note {number}
          </div>
          <button
            type="button"
            aria-label={`Close note ${number}`}
            className="cursor-pointer px-1 text-base leading-none text-gray-500"
            onClick={onClose}
          >
            &times;
          </button>
        </div>
        <p>{note || "…"}</p>
        <Thread annotationId={annotationId} messages={thread} controls={controls} />
      </div>
    </>
  );
}
