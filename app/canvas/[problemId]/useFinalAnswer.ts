import { useCallback, useEffect, useState } from "react";
import type { ReadBack } from "@/app/queries/finalAnswers";
import { WRAP_UP_FALLBACK } from "@/app/tutor/constants";
import type { SessionStatus } from "@/app/tutor/stateMachine";
import { streamPost } from "./streamPost";

const FAILED = "The Tutor couldn't check your answer just now. Try again.";
const UNSAVED = "Your Work couldn't be saved yet. Check your connection and try again.";

/**
 * Where the Session's Final Answer stands: the read-back awaiting confirmation,
 * the Tutor's response to the judged answer, and whether that completed the
 * Session.
 */
export function useFinalAnswer(args: {
  session: {
    sessionId: string;
    status: SessionStatus;
    readBack: ReadBack | null;
    wrapUp: string | null;
  } | null;
  saveAll: () => Promise<boolean>;
}) {
  const { session, saveAll } = args;
  const sessionId = session?.sessionId;
  const [readBack, setReadBack] = useState<ReadBack | null>(null);
  const [response, setResponse] = useState("");
  const [failure, setFailure] = useState("");
  const [completed, setCompleted] = useState(false);
  const [answering, setAnswering] = useState(false);

  useEffect(() => {
    setReadBack(session?.readBack ?? null);
    setResponse(session?.wrapUp ?? "");
    setCompleted(session?.status === "completed");
  }, [session]);

  const clear = useCallback(() => {
    setResponse("");
    setFailure("");
  }, []);

  /** Confirms the read-back, or sends the Student's own typing of the answer. */
  const answer = useCallback(
    async (body: { checkId: string } & ({ confirm: true } | { value: string })) => {
      if (!sessionId) return;
      setAnswering(true);
      clear();
      let closed = false;
      // A completed Session can't be tried again, so it shows the fallback instead.
      const fail = (reason: string) => {
        setResponse(closed ? WRAP_UP_FALLBACK : "");
        if (!closed) setFailure(reason);
      };
      try {
        // A correct answer closes the Session to further Work, so save it first.
        if (!(await saveAll())) return fail(UNSAVED);
        const url = `/api/sessions/${sessionId}/final-answer`;
        const outcome = await streamPost(url, body, (frame) => {
          if (frame.type === "meta") {
            closed = frame.status === "completed";
            setReadBack(frame.readBack as ReadBack | null);
            setCompleted(closed);
          } else if (frame.type === "token") {
            setResponse((soFar) => soFar + frame.text);
          }
        });
        if (!outcome.finished) fail(outcome.refusal ?? FAILED);
      } catch (err) {
        console.error("Error sending the Final Answer:", err);
        fail(FAILED);
      } finally {
        setAnswering(false);
      }
    },
    [sessionId, saveAll, clear],
  );

  return { readBack, setReadBack, response, failure, completed, answering, clear, answer };
}
