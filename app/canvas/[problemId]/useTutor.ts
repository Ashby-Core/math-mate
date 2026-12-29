import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { AnnotationWithThread, ThreadMessage } from "@/app/queries/threads";
import type { CheckIntent } from "@/app/tutor/check";
import type { StudentReply } from "@/app/tutor/thread";
import { readFrames } from "@/lib/ndjson";
import type { WorkEvent } from "@/lib/work";
import { renderSnapshot } from "./renderSnapshot";

const FAILED = "The Tutor couldn't look just now. Try again.";
const NO_ANSWER = "The Tutor couldn't answer just now. Try again.";
const UNSAVED = "Your Work couldn't be saved yet. Check your connection and try again.";

const post = (url: string, body?: unknown) =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

export type ReplyFailure = { annotationId: string; reason: string };

/**
 * What the Tutor says: the opening greeting, Annotations and their Threads, and
 * messages that aren't pinned to anything (a Check it couldn't read, or one
 * that failed).
 */
export function useTutor(args: {
  session: { sessionId: string; annotations: AnnotationWithThread[] } | null;
  problem: string;
  eventsRef: RefObject<WorkEvent[]>;
  saveAll: () => Promise<boolean>;
  /** Given what a `final_answer` Check read, for the Student to confirm. */
  onReadBack: (value: string | null) => void;
}) {
  const { session, problem, eventsRef, saveAll, onReadBack } = args;
  const sessionId = session?.sessionId;
  const stored = session?.annotations;
  const [greeting, setGreeting] = useState("");
  const [annotations, setAnnotations] = useState<AnnotationWithThread[]>([]);
  const [message, setMessage] = useState("");
  const [checking, setChecking] = useState(false);
  const [replyingTo, setReplyingTo] = useState<string | null>(null);
  const [replyFailure, setReplyFailure] = useState<ReplyFailure | null>(null);
  const greetedRef = useRef<string | null>(null);

  useEffect(() => setAnnotations(stored ?? []), [stored]);

  useEffect(() => {
    if (!sessionId || greetedRef.current === sessionId) return;
    greetedRef.current = sessionId;
    void (async () => {
      const res = await post(`/api/sessions/${sessionId}/greeting`);
      if (res.status !== 200 || !res.body) return;
      for await (const frame of readFrames(res.body)) {
        if (frame.type === "token") setGreeting((soFar) => soFar + frame.text);
        if (frame.type === "error") setGreeting("");
      }
    })().catch((err) => console.error("Error greeting:", err));
  }, [sessionId]);

  const check = useCallback(
    async (intent: CheckIntent) => {
      if (!sessionId) return;
      setChecking(true);
      setMessage("");
      let annotationId: string | null = null;
      // The read-back is asked beside its Quick Replies, not as a message too.
      let readingBack = false;
      // A note that didn't finish arriving isn't kept, so it isn't shown.
      const fail = (reason: string) => {
        setAnnotations((notes) => notes.filter((note) => note.id !== annotationId));
        setMessage(reason);
      };
      try {
        const uptoSeq = eventsRef.current.at(-1)?.seq ?? 0;
        const snapshot = renderSnapshot(eventsRef.current, uptoSeq, problem);
        if (!(await saveAll())) return fail(UNSAVED);
        const res = await post(`/api/sessions/${sessionId}/check`, {
          intent,
          uptoSeq,
          rendererVersion: snapshot.rendererVersion,
          tiles: snapshot.tiles.map(({ url }) => url.slice(url.indexOf(",") + 1)),
        });
        if (!res.ok || !res.body) return fail((await res.json()).error ?? FAILED);

        let finished = false;
        for await (const frame of readFrames(res.body)) {
          if (frame.type === "meta") {
            annotationId = frame.annotationId as string | null;
            const anchoredItemIds = frame.anchoredItemIds as number[];
            if (intent === "final_answer") {
              readingBack = frame.readBack !== null;
              onReadBack(frame.readBack as string | null);
            }
            if (annotationId) {
              const added = { id: annotationId, anchoredItemIds, note: "", thread: [] };
              setAnnotations((notes) => [...notes, added]);
            }
          } else if (frame.type === "token") {
            if (readingBack) continue;
            if (!annotationId) setMessage((soFar) => soFar + frame.text);
            else {
              setAnnotations((notes) =>
                notes.map((note) =>
                  note.id === annotationId ? { ...note, note: note.note + frame.text } : note,
                ),
              );
            }
          } else if (frame.type === "done") finished = true;
        }
        if (!finished) fail(FAILED);
      } catch (err) {
        console.error("Error checking:", err);
        fail(FAILED);
      } finally {
        setChecking(false);
      }
    },
    [sessionId, problem, eventsRef, saveAll, onReadBack],
  );

  /** Replies in a Thread. Resolves to whether the Student's reply was stored. */
  const reply = useCallback(
    async (annotationId: string, studentReply: StudentReply) => {
      if (!sessionId) return false;
      setReplyingTo(annotationId);
      setReplyFailure(null);
      const answer: ThreadMessage = { id: crypto.randomUUID(), author: "tutor", body: "" };
      const update = (change: (thread: ThreadMessage[]) => ThreadMessage[]) =>
        setAnnotations((notes) =>
          notes.map((note) =>
            note.id === annotationId ? { ...note, thread: change(note.thread) } : note,
          ),
        );
      // An answer that didn't finish arriving isn't kept, so it isn't shown.
      const fail = (reason: string) => {
        update((thread) => thread.filter((entry) => entry.id !== answer.id));
        setReplyFailure({ annotationId, reason });
      };
      let stored = false;
      try {
        const res = await post(`/api/sessions/${sessionId}/thread`, {
          annotationId,
          ...studentReply,
        });
        if (!res.ok || !res.body) {
          fail((await res.json()).error ?? NO_ANSWER);
          return false;
        }
        let finished = false;
        for await (const frame of readFrames(res.body)) {
          if (frame.type === "meta") {
            stored = true;
            update((thread) => [...thread, frame.message as ThreadMessage, answer]);
          } else if (frame.type === "token") {
            update((thread) =>
              thread.map((entry) =>
                entry.id === answer.id ? { ...entry, body: entry.body + frame.text } : entry,
              ),
            );
          } else if (frame.type === "done") finished = true;
        }
        if (!finished) fail(NO_ANSWER);
      } catch (err) {
        console.error("Error replying:", err);
        fail(NO_ANSWER);
      } finally {
        setReplyingTo(null);
      }
      return stored;
    },
    [sessionId],
  );

  return { greeting, annotations, message, checking, check, replyingTo, replyFailure, reply };
}
