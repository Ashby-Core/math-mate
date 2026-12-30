import type { ReactElement } from "react";
import type { AnnotationWithThread } from "@/app/queries/threads";
import Thread, { type ThreadControls } from "./Thread";

type ListedNotesProps = {
  notes: (AnnotationWithThread & { title: string })[];
  /** The note shown expanded, if any. */
  expandedId: string | null;
  controls: ThreadControls;
};

type ListedNotesOutput = ReactElement;

/** Notes that have no pin on the Canvas, each collapsible with its Thread. */
export default function ListedNotes({
  notes,
  expandedId,
  controls,
}: ListedNotesProps): ListedNotesOutput {
  return (
    <>
      {notes.map(({ id, title, note, thread }) => (
        <details
          key={id}
          open={id === expandedId}
          className="rounded border border-amber-300 bg-amber-50 p-2"
        >
          <summary className="cursor-pointer text-xs font-semibold text-gray-600">{title}</summary>
          <div className="mt-1 space-y-2">
            <p>{note || "…"}</p>
            <Thread annotationId={id} messages={thread} controls={controls} />
          </div>
        </details>
      ))}
    </>
  );
}
