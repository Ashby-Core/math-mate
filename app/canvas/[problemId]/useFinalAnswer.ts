import { useCallback, useEffect, useState } from "react";
import type { SessionStatus } from "@/app/tutor/stateMachine";
import { readFrames } from "@/lib/ndjson";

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
    readBack: string | null;
    wrapUp: string | null;
  } | null;
  saveAll: () => Promise<boolean>;
}) {
  const { session, saveAll } = args;
  const sessionId = session?.sessionId;
  const [readBack, setReadBack] = useState<string | null>(null);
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
    async (body: { confirm: true } | { value: string }) => {
      if (!sessionId) return;
      setAnswering(true);
      clear();
      try {
        // A correct answer closes the Session to further Work, so save it first.
        if (!(await saveAll())) return setFailure(UNSAVED);
        const res = await fetch(`/api/sessions/${sessionId}/final-answer`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!res.ok || !res.body) return setFailure((await res.json()).error ?? FAILED);

        let finished = false;
        for await (const frame of readFrames(res.body)) {
          if (frame.type === "meta") {
            setReadBack(frame.readBack as string | null);
            setCompleted(frame.status === "completed");
          } else if (frame.type === "token") {
            setResponse((soFar) => soFar + frame.text);
          } else if (frame.type === "done") finished = true;
        }
        if (!finished) {
          setResponse("");
          setFailure(FAILED);
        }
      } catch (err) {
        console.error("Error sending the Final Answer:", err);
        setFailure(FAILED);
      } finally {
        setAnswering(false);
      }
    },
    [sessionId, saveAll, clear],
  );

  return { readBack, setReadBack, response, failure, completed, answering, clear, answer };
}
