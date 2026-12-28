import { SupabaseClient } from "@supabase/supabase-js";
import type { EncodedEvent, SeqRange } from "@/lib/work";

// `work_event_batches` access: the append-only, per-session log of a Student's
// Work, one row per batch. Reads return null (not []) on error: treating a
// failed read as "no Work yet" would restart the log over what is stored.

export type WorkBatch = SeqRange & { events: EncodedEvent[] };

/** PostgREST's default response cap; a long session can have more batches. */
const PAGE_SIZE = 1000;

async function fetchRows<Columns extends string>(
  supabase: SupabaseClient,
  sessionId: string,
  columns: Columns,
) {
  const page = (from: number) =>
    supabase
      .from("work_event_batches")
      .select(columns)
      .eq("session_id", sessionId)
      .order("first_seq", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);

  const rows: NonNullable<Awaited<ReturnType<typeof page>>["data"]> = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from);
    if (error || !data) {
      console.error("Error fetching work batches:", error?.message);
      return null;
    }
    rows.push(...data);
    if (data.length < PAGE_SIZE) return rows;
  }
}

/** The `seq` ranges stored for a session, without their events. */
export async function getWorkRanges(
  supabase: SupabaseClient,
  sessionId: string,
): Promise<SeqRange[] | null> {
  const rows = await fetchRows(supabase, sessionId, "first_seq, last_seq");
  return rows && rows.map((r) => ({ firstSeq: r.first_seq, lastSeq: r.last_seq }));
}

/** Every stored batch for a session, in `seq` order. */
export async function getWorkBatches(
  supabase: SupabaseClient,
  sessionId: string,
): Promise<WorkBatch[] | null> {
  const rows = await fetchRows(supabase, sessionId, "first_seq, last_seq, events");
  return (
    rows &&
    rows.map((r) => ({
      firstSeq: r.first_seq,
      lastSeq: r.last_seq,
      events: r.events as EncodedEvent[],
    }))
  );
}

/**
 * Appends one batch. `"overlap"` means some of its range is already stored
 * (a concurrent or repeated append); nothing was written.
 */
export async function insertWorkBatch(
  supabase: SupabaseClient,
  batch: WorkBatch & { sessionId: string; studentId: string },
): Promise<"stored" | "overlap" | null> {
  const { error } = await supabase.from("work_event_batches").insert({
    session_id: batch.sessionId,
    student_id: batch.studentId,
    first_seq: batch.firstSeq,
    last_seq: batch.lastSeq,
    events: batch.events,
  });

  if (!error) return "stored";
  if (error.code === "23P01") return "overlap"; // exclusion violation
  console.error("Error inserting work batch:", error.message);
  return null;
}
