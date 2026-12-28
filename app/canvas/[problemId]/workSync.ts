import { decodeEvents, encodeEvents, type EncodedEvent, type WorkEvent } from "@/lib/work";

// Gets Work events from the Canvas to the server. Every event is put in a
// device-side buffer first and only removed once the server has it, so a
// dropped connection or a closed tab loses nothing.

/** Unsent events, per session, in their encoded form so a resend is identical. */
export interface EventBuffer {
  put(sessionId: string, events: EncodedEvent[]): Promise<void>;
  /** In `seq` order. */
  all(sessionId: string): Promise<EncodedEvent[]>;
  remove(sessionId: string, seqs: number[]): Promise<void>;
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

const seqOf = (e: EncodedEvent) => e[0] as number;

function nextBatch(events: EncodedEvent[]): EncodedEvent[] {
  const batch = events.slice(0, 1);
  let chars = JSON.stringify(batch).length;
  for (const e of events.slice(1, BATCH_EVENTS)) {
    chars += JSON.stringify(e).length + 1;
    if (chars > BATCH_CHARS || seqOf(e) !== seqOf(batch[batch.length - 1]) + 1) break;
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
  let waiting = 0;

  async function drain(): Promise<SyncStatus> {
    for (;;) {
      waiting = 0;
      const events = await buffer.all(sessionId);
      if (events.length === 0) return "saved";
      onStatus?.("saving");
      const batch = nextBatch(events);
      const result = await send(batch).catch((): SendResult => "retry");
      if (result !== "saved") return result === "retry" ? "offline" : result;
      await buffer.remove(sessionId, batch.map(seqOf));
    }
  }

  /** Sends everything buffered; only one send is ever in flight. */
  function flush(): Promise<SyncStatus> {
    running ??= drain().then((status) => {
      running = null;
      onStatus?.(status);
      return status;
    });
    return running;
  }

  return {
    flush,
    async add(events: WorkEvent[]) {
      await buffer.put(sessionId, encodeEvents(events));
      waiting += events.length;
      if (waiting >= BATCH_EVENTS) void flush();
    },
  };
}

/**
 * The log to show on open: what the server stored plus what this device never
 * got to it. Where both hold a `seq`, the server's copy wins and the buffered
 * one is dropped.
 */
export async function loadWork(
  buffer: EventBuffer,
  sessionId: string,
  stored: EncodedEvent[],
): Promise<WorkEvent[]> {
  const storedSeqs = new Set(stored.map(seqOf));
  const buffered = await buffer.all(sessionId);
  await buffer.remove(sessionId, buffered.map(seqOf).filter((s) => storedSeqs.has(s)));
  const unsent = buffered.filter((e) => !storedSeqs.has(seqOf(e)));
  return decodeEvents([...stored, ...unsent]).sort((a, b) => a.seq - b.seq);
}

/** A buffer that lasts only as long as the page. */
export function memoryBuffer(): EventBuffer {
  const sessions = new Map<string, Map<number, EncodedEvent>>();
  const of = (id: string) => sessions.get(id) ?? sessions.set(id, new Map()).get(id)!;
  return {
    async put(id, events) {
      events.forEach((e) => of(id).set(seqOf(e), e));
    },
    async all(id) {
      return [...of(id).values()].sort((a, b) => seqOf(a) - seqOf(b));
    },
    async remove(id, seqs) {
      seqs.forEach((s) => of(id).delete(s));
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
  return {
    async put(id, events) {
      await run("readwrite", (s) => events.forEach((e) => s.put(e, [id, seqOf(e)])));
    },
    async all(id) {
      const range = IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
      return ((await run("readonly", (s) => s.getAll(range))) ?? []) as EncodedEvent[];
    },
    async remove(id, seqs) {
      await run("readwrite", (s) => seqs.forEach((seq) => s.delete([id, seq])));
    },
  };
}
