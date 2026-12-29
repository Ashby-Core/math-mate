import type { ReactElement } from "react";
import type { ThreadMessage } from "@/app/queries/threads";
import NoteCardHeader from "./NoteCardHeader";
import { PIN_SIZE, type Spot } from "./noteLayout";
import Thread, { type ThreadControls } from "./Thread";

export const NOTE_WIDTH = 280;
/** Where on a card's height the line from its pin ends. */
const LINE_END = 18;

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
        <NoteCardHeader
          number={number}
          position={{ x: (left - home.x) / scale, y: (top - home.y) / scale }}
          scale={scale}
          onDrag={onDrag}
          onClose={onClose}
        />
        <p>{note || "…"}</p>
        <Thread annotationId={annotationId} messages={thread} controls={controls} />
      </div>
    </>
  );
}
