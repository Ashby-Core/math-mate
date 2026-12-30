import { useCallback, useEffect, useRef, useState } from "react";
import {
  decodeEvents,
  encodeEvents,
  type EncodedEvent,
  type WorkAction,
  type WorkEvent,
} from "@/lib/work";
import type { ReadBack } from "@/app/queries/finalAnswers";
import type { AnnotationWithThread } from "@/app/queries/threads";
import type { SessionStatus } from "@/app/tutor/stateMachine";
import {
  createWorkSync,
  loadWork,
  openEventBuffer,
  type SendResult,
  type SyncStatus,
} from "./workSync";

const SEND_EVERY_MS = 5000;
const KEEPALIVE_LIMIT = 64_000;

/** How long to wait for another holder of this Problem to let go. */
const LOCK_WAIT_MS = 500;

/**
 * Makes this tab the only one writing a Problem's Work on this device (tabs
 * share the buffer, and would overwrite each other's events). Resolves to the
 * release function, or null if another tab has it.
 */
function lockProblem(problemId: string): Promise<(() => void) | null> {
  if (!navigator.locks) return Promise.resolve(() => {});
  return new Promise((resolve) => {
    navigator.locks
      .request(
        `math-mate-work:${problemId}`,
        { signal: AbortSignal.timeout(LOCK_WAIT_MS) },
        () => new Promise<void>((release) => resolve(release)),
      )
      .catch(() => resolve(null));
  });
}

type Session = {
  sessionId: string;
  status: SessionStatus;
  problem: { id: string; questionContent: string };
  annotations: AnnotationWithThread[];
  readBack: ReadBack | null;
  wrapUp: string | null;
};

async function sendBatch(sessionId: string, events: EncodedEvent[]): Promise<SendResult> {
  const body = JSON.stringify({ events });
  const res = await fetch(`/api/sessions/${sessionId}/work`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    keepalive: body.length < KEEPALIVE_LIMIT,
  });
  if (res.ok) return "saved";
  if (res.status !== 409) return "retry";
  return (await res.json()).code === "conflict" ? "conflict" : "inactive";
}

/**
 * Opens the Session for a Problem and owns its Work log: replaying what was
 * saved, appending new events, and getting them to the server.
 * `beforeHidden` runs as the page is hidden, ahead of the last send.
 */
export function useWorkLog(problemId: string, beforeHidden: () => void) {
  const [session, setSession] = useState<Session | null>(null);
  const [events, setEvents] = useState<WorkEvent[]>([]);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("saved");
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const eventsRef = useRef<WorkEvent[]>([]);
  const syncRef = useRef<ReturnType<typeof createWorkSync> | null>(null);
  const hiddenRef = useRef(beforeHidden);
  hiddenRef.current = beforeHidden;

  useEffect(() => {
    let cancelled = false;
    const cleanups: (() => void)[] = [];

    async function open() {
      setError(null);
      const release = await lockProblem(problemId);
      if (!release) throw new Error("This Problem is already open in another tab.");
      if (cancelled) return release();
      cleanups.push(release);
      const res = await fetch("/api/canvas-sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ problemId }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      const { events: stored, ...opened } = body as Session & { events: EncodedEvent[] };
      const buffer = await openEventBuffer();
      const log = await loadWork(buffer, opened.sessionId, stored);
      if (cancelled) return;

      const sync = createWorkSync({
        sessionId: opened.sessionId,
        buffer,
        send: (batch) => sendBatch(opened.sessionId, batch),
        onStatus: (status) => {
          if (cancelled) return;
          setSyncStatus(status);
          // Reopening merges this device's Work with what was written elsewhere.
          if (status === "conflict") {
            hiddenRef.current();
            setAttempt((n) => n + 1);
          }
        },
      });
      syncRef.current = sync;
      eventsRef.current = log;
      setEvents(log);
      setSession(opened);
      void sync.flush();

      const flush = () => void sync.flush();
      const hide = () => {
        hiddenRef.current();
        void sync.flushNow();
      };
      const onVisibility = () => document.visibilityState === "hidden" && hide();
      const timer = window.setInterval(flush, SEND_EVERY_MS);
      window.addEventListener("online", flush);
      window.addEventListener("pagehide", hide);
      document.addEventListener("visibilitychange", onVisibility);
      // Ahead of the lock release, so the last send starts while it is held.
      cleanups.unshift(() => {
        syncRef.current = null;
        window.clearInterval(timer);
        window.removeEventListener("online", flush);
        window.removeEventListener("pagehide", hide);
        document.removeEventListener("visibilitychange", onVisibility);
        flush();
      });
    }

    open().catch((err) => {
      console.error("Error opening the Canvas:", err);
      if (!cancelled) setError(err instanceof Error ? err.message : "Could not open the Canvas");
    });

    return () => {
      cancelled = true;
      cleanups.splice(0).forEach((fn) => fn());
    };
  }, [problemId, attempt]);

  /** Appends actions to the log as new events. */
  const append = useCallback((actions: WorkAction[]) => {
    const sync = syncRef.current;
    if (!sync || actions.length === 0) return;
    const last = eventsRef.current.at(-1)?.seq ?? 0;
    const stamped = actions.map((a, i) => ({ ...a, seq: last + i + 1, t: Date.now() }));
    // Keep exactly what will be stored, so a reload shows the same Work.
    const added = decodeEvents(encodeEvents(stamped));
    eventsRef.current = [...eventsRef.current, ...added];
    setEvents(eventsRef.current);
    sync.add(added).catch((err) => console.error("Error buffering Work:", err));
  }, []);

  /** Resolves to whether the server now has every event written so far. */
  const saveAll = useCallback(
    async () => (await syncRef.current?.flushAll()) === "saved",
    [],
  );

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  return { session, events, eventsRef, append, saveAll, syncStatus, error, retry };
}
