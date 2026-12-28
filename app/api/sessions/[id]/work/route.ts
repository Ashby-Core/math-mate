import { NextRequest, NextResponse } from "next/server";
import { requireUserApi } from "@/app/queries/auth";
import { getSessionById } from "@/app/queries/sessions";
import { getWorkBatches, getWorkRanges, insertWorkBatch } from "@/app/queries/workBatches";
import {
  decodeEvents,
  encodedSeq,
  encodeEvents,
  highestContiguousSeq,
  type EncodedEvent,
  type SeqRange,
} from "@/lib/work";

// POST /api/sessions/[id]/work: append a batch of Work events. Safe to retry:
// events already stored are skipped, and the response reports the highest
// `seq` up to which the server holds everything.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BATCH_EVENTS = 500;

type Entry = { seq: number; encoded: EncodedEvent };

/** The batch in `body`, in stored form, or null if it isn't one unbroken run of events. */
function parseBatch(body: unknown): Entry[] | null {
  try {
    const events = decodeEvents((body as { events?: unknown } | null)?.events);
    if (events.length === 0 || events.length > MAX_BATCH_EVENTS) return null;
    if (events.some((e, i) => e.seq !== events[0].seq + i)) return null;
    return encodeEvents(events).map((encoded, i) => ({ seq: events[i].seq, encoded }));
  } catch {
    return null;
  }
}

/** Splits entries into runs of consecutive seqs, one batch row each. */
function contiguousRuns(entries: Entry[]): Entry[][] {
  const out: Entry[][] = [];
  for (const entry of entries) {
    const run = out.at(-1);
    if (run && run.at(-1)!.seq + 1 === entry.seq) run.push(entry);
    else out.push([entry]);
  }
  return out;
}

const error = (status: number, message: string, code?: "conflict" | "inactive") =>
  NextResponse.json({ error: message, code }, { status });

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: sessionId } = await params;

  const auth = await requireUserApi();
  if (!auth) return error(401, "Unauthorized");
  const { supabase, user } = auth;

  const batch = parseBatch(await req.json().catch(() => null));
  if (!batch) return error(400, "Invalid Work batch");

  const session = await getSessionById(supabase, sessionId);
  if (!session) return error(404, "Session not found");
  if (session.studentId !== user.id) return error(403, "Forbidden");

  // A second pass only happens when a concurrent append stored part of this
  // range between the read and the insert.
  for (let attempt = 0; attempt < 2; attempt++) {
    const ranges = await getWorkRanges(supabase, sessionId);
    if (!ranges) return error(500, "Could not read Work");

    const isStored = ({ seq }: Entry) =>
      ranges.some((r) => seq >= r.firstSeq && seq <= r.lastSeq);
    const repeated = batch.filter(isStored);
    const fresh = batch.filter((e) => !isStored(e));

    // A repeat must be the same events: a different one under a taken `seq`
    // means two devices are writing this session's log.
    if (repeated.length) {
      const batches = await getWorkBatches(supabase, sessionId);
      if (!batches) return error(500, "Could not read Work");
      const held = new Map(batches.flatMap((b) => b.events).map((e) => [encodedSeq(e), JSON.stringify(e)]));
      if (repeated.some((e) => held.get(e.seq) !== JSON.stringify(e.encoded))) {
        return error(409, "This Work was changed somewhere else", "conflict");
      }
    }

    if (fresh.length && session.status !== "active") {
      return error(409, "Session is not active", "inactive");
    }

    const added: SeqRange[] = [];
    let raced = false;
    for (const run of contiguousRuns(fresh)) {
      const range = { firstSeq: run[0].seq, lastSeq: run.at(-1)!.seq };
      const result = await insertWorkBatch(supabase, {
        sessionId,
        studentId: user.id,
        ...range,
        events: run.map((e) => e.encoded),
      });
      if (result === null) return error(500, "Could not save Work");
      if (result === "overlap") {
        raced = true;
        break;
      }
      added.push(range);
    }

    if (!raced) {
      return NextResponse.json({ highestSeq: highestContiguousSeq([...ranges, ...added]) });
    }
  }

  return error(500, "Could not save Work");
}
