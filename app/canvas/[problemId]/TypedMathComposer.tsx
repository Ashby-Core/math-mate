import { useEffect, useRef, useState, type ReactElement } from "react";
import { MathfieldElement } from "mathlive";
import "mathlive/fonts.css";
import { Button } from "@/app/components/ui/button";

type TypedMathComposerProps = {
  /** Where on the Canvas the expression will go, in screen pixels. */
  left: number;
  top: number;
  /** Returns false if the expression can't be placed. */
  onPlace: (latex: string) => boolean;
  onCancel: () => void;
};

type TypedMathComposerOutput = ReactElement;

/** The box a Student types an expression into before it goes on the Canvas. */
export default function TypedMathComposer({
  left,
  top,
  onPlace,
  onCancel,
}: TypedMathComposerProps): TypedMathComposerOutput {
  const hostRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<MathfieldElement | null>(null);
  const [rejected, setRejected] = useState(false);
  const keysRef = useRef({ place: () => {}, cancel: onCancel });

  function place() {
    const latex = fieldRef.current?.getValue("latex-expanded") ?? "";
    setRejected(!onPlace(latex));
  }
  keysRef.current = { place, cancel: onCancel };

  useEffect(() => {
    // The fonts come from the stylesheet above.
    MathfieldElement.fontsDirectory = null;
    MathfieldElement.soundsDirectory = null;
    const field = new MathfieldElement();
    field.setAttribute("aria-label", "Math expression");
    field.style.width = "100%";
    field.addEventListener("keydown", (event) => {
      // While a LaTeX command is being typed, these keys belong to MathLive.
      if (field.mode === "latex") return;
      if (event.key === "Enter") keysRef.current.place();
      else if (event.key === "Escape") keysRef.current.cancel();
      else return;
      event.preventDefault();
    });
    hostRef.current?.append(field);
    fieldRef.current = field;
    field.focus();
    return () => {
      fieldRef.current = null;
      field.remove();
      window.mathVirtualKeyboard?.hide();
    };
  }, []);

  return (
    <div
      className="absolute z-20 w-80 max-w-full space-y-2 rounded border bg-white p-2 shadow-lg"
      style={{ left: `max(0px, min(${left}px, 100% - 20rem))`, top }}
    >
      <div ref={hostRef} />
      {rejected && (
        <p role="alert" className="text-xs text-red-600">
          That can&apos;t be placed yet. Check for anything left unfinished.
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" onClick={place}>
          Place
        </Button>
      </div>
    </div>
  );
}
