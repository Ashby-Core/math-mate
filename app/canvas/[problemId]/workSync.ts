import {
  decodeEvents,
  encodedSeq,
  encodeEvents,
  rebaseUnsent,
  type EncodedEvent,
  type WorkEvent,
} from "@/lib/work";

// Gets Work events from the Canvas to the server. Every event is put in a
// device-side buffer first and only removed once the server has it, so a
// dropped connection or a closed tab loses nothing.

/** Unsent events, per session, in their encoded form so a resend is identical. */
export interface EventBuffer {
  put(sessionId: string, events: EncodedEvent[]): Promise<void>;
  /** In `seq` order. */
  all(sessionId: string): Promise<EncodedEvent[]>;
  remove(sessionId: string, seqs: number[]): Promise<void>;
  /** Removes `seqs` and puts `events` as one change. */
  replace(sessionId: string, seqs: number[], events: EncodedEvent[]): Promise<void>;
}

/**
 * `"retry"` is a passing failure; `"conflict"` (the session's log was written
 * elsewhere) and `"inactive"` (the session is over) won't succeed if repeated.
 */
export type SendResult = "saved" | "retry" | "conflict" | "inactive";

export type SyncStatus = "saved" | "saving" | "offline" | "conflict" | "inactive";

const BATCH_EVENTS = 50;
/** Keeps a batch small enough to send with `keepalive` as the page is hidden. */
const BATCH_CHARS = 60_000;

function nextBatch(events: EncodedEvent[]): EncodedEvent[] {
  const batch = events.slice(0, 1);
  let chars = JSON.stringify(batch).length;
  for (const e of events.slice(1, BATCH_EVENTS)) {
    chars += JSON.stringify(e).length + 1;
    if (chars > BATCH_CHARS || encodedSeq(e) !== encodedSeq(batch[batch.length - 1]) + 1) break;
    batch.push(e);
  }
  return batch;
}

export function createWorkSync(args: {
  sessionId: string;
  buffer: EventBuffer;
  send: (events: EncodedEvent[]) => Promise<SendResult>;
  onStatus?: (status: SyncStatus) => void;
}) {
  const { sessionId, buffer, send, onStatus } = args;
  let running: Promise<SyncStatus> | null = null;
  let stopped: "conflict" | "inactive" | null = null;
  let addedSincePass = 0;
  let buffering: Promise<unknown> = Promise.resolve();

  async function drain(): Promise<SyncStatus> {
    for (;;) {
      if (stopped) return stopped;
      addedSincePass = 0;
      const events = await buffer.all(sessionId);
      if (events.length === 0) return "saved";
      onStatus?.("saving");
      const batch = nextBatch(events);
      const result = await send(batch).catch((): SendResult => "retry");
      if (result === "retry") return "offline";
      if (result !== "saved") return (stopped = result);
      await buffer.remove(sessionId, batch.map(encodedSeq));
    }
  }

  async function report(): Promise<SyncStatus> {
    const status = await drain().catch((err): SyncStatus => {
      console.error("Error sending Work:", err);
      return "offline";
    });
    onStatus?.(status);
    return status;
  }

  /** Sends everything buffered, one request at a time. */
  function flush(): Promise<SyncStatus> {
    running ??= report().finally(() => {
      running = null;
    });
    return running;
  }

  return {
    flush,
    flushNow: report,
    /** Sends everything added so far, including what is still being buffered. */
    async flushAll(): Promise<SyncStatus> {
      await buffering;
      // A pass already running may have read the buffer before those events.
      await running;
      return flush();
    },
    async add(events: WorkEvent[]) {
      const put = buffer.put(sessionId, encodeEvents(events));
      buffering = Promise.allSettled([buffering, put]);
      await put;
      addedSincePass += events.length;
      if (addedSincePass >= BATCH_EVENTS) void flush();
    },
  };
}

/**
 * The log to show on open: what the server stored plus what this device never
 * got to it. Buffered events the server already has are dropped. If the server
 * holds different events under their numbers, the Work was also written
 * elsewhere, and this device's events are moved to follow it.
 */
export async function loadWork(
  buffer: EventBuffer,
  sessionId: string,
  stored: EncodedEvent[],
): Promise<WorkEvent[]> {
  const held = new Map(stored.map((e) => [encodedSeq(e), JSON.stringify(e)]));
  const buffered = await buffer.all(sessionId);
  const saved = buffered.filter((e) => held.get(encodedSeq(e)) === JSON.stringify(e));
  const diverged = buffered.find((e) => held.has(encodedSeq(e)) && !saved.includes(e));

  const log = decodeEvents(stored);
  let unsent = decodeEvents(buffered.filter((e) => !saved.includes(e)));
  let stale = saved.map(encodedSeq);
  if (diverged) {
    stale = buffered.map(encodedSeq);
    unsent = rebaseUnsent(log, unsent);
  }
  await buffer.replace(sessionId, stale, diverged ? encodeEvents(unsent) : []);
  return [...log, ...unsent].sort((a, b) => a.seq - b.seq);
}

/** Keeps in memory whatever `primary` fails to write, so it is still sent. */
export function withFallback(primary: EventBuffer): EventBuffer {
  const spare = memoryBuffer();
  const keep = async (id: string, events: EncodedEvent[], err: unknown) => {
    console.error("Error buffering Work on this device:", err);
    await spare.put(id, events);
  };
  return {
    put: (id, events) => primary.put(id, events).catch((err) => keep(id, events, err)),
    async all(id) {
      const merged = new Map(
        [...(await primary.all(id)), ...(await spare.all(id))].map((e) => [encodedSeq(e), e]),
      );
      return [...merged.values()].sort((a, b) => encodedSeq(a) - encodedSeq(b));
    },
    async remove(id, seqs) {
      await spare.remove(id, seqs);
      await primary.remove(id, seqs);
    },
    async replace(id, seqs, events) {
      await spare.remove(id, seqs);
      await primary.replace(id, seqs, events).catch((err) => keep(id, events, err));
    },
  };
}

/** A buffer that lasts only as long as the page. */
export function memoryBuffer(): EventBuffer {
  const sessions = new Map<string, Map<number, EncodedEvent>>();
  const of = (id: string) => sessions.get(id) ?? sessions.set(id, new Map()).get(id)!;
  return {
    async put(id, events) {
      events.forEach((e) => of(id).set(encodedSeq(e), e));
    },
    async all(id) {
      return [...of(id).values()].sort((a, b) => encodedSeq(a) - encodedSeq(b));
    },
    async remove(id, seqs) {
      seqs.forEach((s) => of(id).delete(s));
    },
    async replace(id, seqs, events) {
      seqs.forEach((s) => of(id).delete(s));
      events.forEach((e) => of(id).set(encodedSeq(e), e));
    },
  };
}

/**
 * The buffer that survives reloads, backed by IndexedDB. Falls back to memory
 * where IndexedDB can't be opened (some private browsing modes).
 */
export async function openEventBuffer(): Promise<EventBuffer> {
  const STORE = "events";
  let db: IDBDatabase;
  try {
    db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("math-mate-work", 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } catch (err) {
    console.error("IndexedDB unavailable; unsent Work will not survive a reload:", err);
    return memoryBuffer();
  }

  /** Runs `work` in one transaction, resolving once it has committed. */
  function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void) {
    return new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request?.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }

  // Keys are [sessionId, seq], so a session's events are one ordered key range.
  return withFallback({
    async put(id, events) {
      await run("readwrite", (s) => events.forEach((e) => s.put(e, [id, encodedSeq(e)])));
    },
    async all(id) {
      const range = IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
      return ((await run("readonly", (s) => s.getAll(range))) ?? []) as EncodedEvent[];
    },
    async remove(id, seqs) {
      await run("readwrite", (s) => seqs.forEach((seq) => s.delete([id, seq])));
    },
    async replace(id, seqs, events) {
      await run("readwrite", (s) => {
        seqs.forEach((seq) => s.delete([id, seq]));
        events.forEach((e) => s.put(e, [id, encodedSeq(e)]));
      });
    },
  });
}
