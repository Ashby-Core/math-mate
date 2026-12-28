import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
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

/**
 * Confirms that events sent under already-stored `seq`s are the same events: a
 * different one means two devices are writing this session's log. Returns the
 * error response, or null if they match.
 */
async function checkRepeats(supabase: SupabaseClient, sessionId: string, repeated: Entry[]) {
  const batches = await getWorkBatches(supabase, sessionId);
  if (!batches) return error(500, "Could not read Work");
  const held = new Map(
    batches.flatMap((b) => b.events).map((e) => [encodedSeq(e), JSON.stringify(e)]),
  );
  if (repeated.some((e) => held.get(e.seq) !== JSON.stringify(e.encoded))) {
    return error(409, "This Work was changed somewhere else", "conflict");
  }
  return null;
}

/**
 * Stores one row per contiguous run of entries. Returns the ranges added,
 * `"raced"` if another request stored some of them first, or null on failure.
 */
async function insertRuns(
  supabase: SupabaseClient,
  sessionId: string,
  studentId: string,
  entries: Entry[],
): Promise<SeqRange[] | "raced" | null> {
  const added: SeqRange[] = [];
  for (const run of contiguousRuns(entries)) {
    const range = { firstSeq: run[0].seq, lastSeq: run.at(-1)!.seq };
    const result = await insertWorkBatch(supabase, {
      sessionId,
      studentId,
      ...range,
      events: run.map((e) => e.encoded),
    });
    if (result === null) return null;
    if (result === "overlap") return "raced";
    added.push(range);
  }
  return added;
}

/**
 * One attempt at appending a batch: skips what is stored and inserts the rest.
 * `"raced"` means the stored ranges changed underneath it, so try again.
 */
async function appendOnce(
  supabase: SupabaseClient,
  session: NonNullable<Awaited<ReturnType<typeof getSessionById>>>,
  batch: Entry[],
): Promise<NextResponse | "raced"> {
  const ranges = await getWorkRanges(supabase, session.id);
  if (!ranges) return error(500, "Could not read Work");

  const isStored = ({ seq }: Entry) => ranges.some((r) => seq >= r.firstSeq && seq <= r.lastSeq);
  const repeated = batch.filter(isStored);
  const fresh = batch.filter((e) => !isStored(e));

  if (repeated.length) {
    const failure = await checkRepeats(supabase, session.id, repeated);
    if (failure) return failure;
  }
  if (fresh.length && session.status !== "active") {
    return error(409, "Session is not active", "inactive");
  }

  const added = await insertRuns(supabase, session.id, session.studentId, fresh);
  if (added === null) return error(500, "Could not save Work");
  if (added === "raced") return "raced";
  return NextResponse.json({ highestSeq: highestContiguousSeq([...ranges, ...added]) });
}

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

  // A second attempt only happens when a concurrent append stored part of this
  // range between the read and the insert.
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await appendOnce(supabase, session, batch);
    if (result !== "raced") return result;
  }
  return error(500, "Could not save Work");
}
