import { useRef, type ReactElement } from "react";
import type { Spot } from "./noteLayout";

/** How far a press must travel, in screen pixels, to be a drag rather than a tap. */
const DRAG_SLOP = 5;

type NoteCardHeaderProps = {
  number: number;
  /** How far the card is from where it started, in Canvas units. */
  position: Spot;
  scale: number;
  onDrag: (offset: Spot) => void;
  onClose: () => void;
};

type NoteCardHeaderOutput = ReactElement;

/** A note's title bar, which drags the card, and its close button. */
export default function NoteCardHeader({
  number,
  position,
  scale,
  onDrag,
  onClose,
}: NoteCardHeaderProps): NoteCardHeaderOutput {
  const pressRef = useRef<{ x: number; y: number; from: Spot; dragged: boolean } | null>(null);

  return (
    <div className="flex items-center justify-between">
      <div
        className="flex-1 cursor-grab touch-none select-none text-xs font-semibold text-gray-600 active:cursor-grabbing"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          pressRef.current = { x: e.clientX, y: e.clientY, from: position, dragged: false };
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
  );
}
