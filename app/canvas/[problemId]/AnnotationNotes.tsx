import { useState, type ReactElement } from "react";
import type { AnnotationWithThread } from "@/app/queries/threads";
import type { Rect } from "@/lib/work";
import { WIDTH } from "./draw";
import NoteCard, { NOTE_WIDTH } from "./NoteCard";
import { cardSpot, pinSpots, PIN_SIZE } from "./noteLayout";
import type { ThreadControls } from "./Thread";

type AnnotationNotesProps = {
  notes: (AnnotationWithThread & { number: number; bounds: Rect })[];
  scale: number;
  openId: string | null;
  onOpen: (id: string | null) => void;
  controls: ThreadControls;
};

type AnnotationNotesOutput = ReactElement;

/** A numbered pin beside the strokes of each note, and the one open note. */
export default function AnnotationNotes({
  notes,
  scale,
  openId,
  onOpen,
  controls,
}: AnnotationNotesProps): AnnotationNotesOutput {
  /** How far each note has been dragged, in Canvas units. Kept while it is closed. */
  const [offsets, setOffsets] = useState<Record<string, { x: number; y: number }>>({});

  const canvasWidth = WIDTH * scale;
  const boxes = notes.map(({ bounds }) => ({
    x: bounds.x * scale,
    y: bounds.y * scale,
    w: bounds.w * scale,
    h: bounds.h * scale,
  }));
  const pins = pinSpots(boxes);
  const openIndex = notes.findIndex((note) => note.id === openId);
  const open = notes[openIndex];

  return (
    <>
      {notes.map(({ id, number }, index) => (
        <button
          key={id}
          type="button"
          aria-label={`Tutor note ${number}`}
          aria-expanded={id === openId}
          className={`absolute z-[3] flex -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-amber-500 text-xs font-bold text-gray-900 shadow ${
            id === openId ? "bg-amber-400" : "bg-amber-100"
          }`}
          style={{ left: pins[index].x, top: pins[index].y, width: PIN_SIZE, height: PIN_SIZE }}
          onClick={() => onOpen(id === openId ? null : id)}
        >
          {number}
        </button>
      ))}
      {open && (
        <NoteCard
          key={open.id}
          annotationId={open.id}
          number={open.number}
          note={open.note}
          thread={open.thread}
          controls={controls}
          pin={pins[openIndex]}
          home={cardSpot(boxes[openIndex], NOTE_WIDTH, canvasWidth)}
          offset={offsets[open.id]}
          scale={scale}
          canvasWidth={canvasWidth}
          onDrag={(offset) => setOffsets((all) => ({ ...all, [open.id]: offset }))}
          onClose={() => onOpen(null)}
        />
      )}
    </>
  );
}
