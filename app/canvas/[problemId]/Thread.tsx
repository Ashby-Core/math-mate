import { useEffect, useRef, type ReactElement } from "react";
import type { ThreadMessage } from "@/app/queries/threads";
import type { StudentReply } from "@/app/tutor/thread";
import ReplyControls from "./ReplyControls";
import type { ReplyFailure } from "./useTutor";

/** What every Thread on the Canvas shares. */
export type ThreadControls = {
  canReply: boolean;
  /** A Check or a reply is still arriving. */
  busy: boolean;
  replyingTo: string | null;
  failure: ReplyFailure | null;
  onReply: (annotationId: string, reply: StudentReply) => Promise<boolean>;
};

type ThreadProps = {
  annotationId: string;
  messages: ThreadMessage[];
  controls: ThreadControls;
};

type ThreadOutput = ReactElement;

/** The back-and-forth under one note, with the ways to reply to it. */
export default function Thread({ annotationId, messages, controls }: ThreadProps): ThreadOutput {
  const { canReply, busy, replyingTo, failure, onReply } = controls;
  const listRef = useRef<HTMLUListElement>(null);
  const lastBody = messages.at(-1)?.body;

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages.length, lastBody]);

  return (
    <div className="space-y-2">
      {messages.length > 0 && (
        <ul ref={listRef} aria-live="polite" className="max-h-48 space-y-1 overflow-y-auto">
          {messages.map(({ id, author, body }) => (
            <li
              key={id}
              className={`rounded p-1.5 ${author === "student" ? "ml-6 bg-white" : "mr-6 bg-amber-100"}`}
            >
              <span className="sr-only">{author === "student" ? "You: " : "Tutor: "}</span>
              {body || "…"}
            </li>
          ))}
        </ul>
      )}
      {replyingTo === annotationId && (
        <p role="status" className="text-xs text-gray-500">
          The Tutor is replying…
        </p>
      )}
      {failure?.annotationId === annotationId && (
        <p role="alert" className="text-xs text-red-700">
          {failure.reason}
        </p>
      )}
      {canReply && (
        <ReplyControls disabled={busy} onReply={(reply) => onReply(annotationId, reply)} />
      )}
    </div>
  );
}
