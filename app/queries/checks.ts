import { SupabaseClient } from "@supabase/supabase-js";
import type { CheckIntent, CheckJudgment } from "@/app/tutor/check";

// `checks` rows and their snapshot images in Storage.

export const SNAPSHOT_BUCKET = "check-snapshots";

export type NewCheck = {
  id: string;
  sessionId: string;
  studentId: string;
  seq: number;
  rendererVersion: number;
  intent: CheckIntent;
  judgment: CheckJudgment;
  model: string;
  usage: unknown;
  snapshotPath: string;
  snapshotExpiresAt: string;
};

export async function insertCheck(supabase: SupabaseClient, check: NewCheck): Promise<boolean> {
  const { error } = await supabase.from("checks").insert({
    id: check.id,
    session_id: check.sessionId,
    student_id: check.studentId,
    seq: check.seq,
    renderer_version: check.rendererVersion,
    intent: check.intent,
    judgment: check.judgment,
    model: check.model,
    usage: check.usage,
    snapshot_path: check.snapshotPath,
    snapshot_expires_at: check.snapshotExpiresAt,
  });

  if (error) {
    console.error("Error inserting check:", error.message);
    return false;
  }
  return true;
}

/**
 * Stores a Check's snapshot tiles (base64 PNGs) under `folder`, which starts
 * with the Student's id. False if any tile failed, though others may be stored.
 */
export async function uploadSnapshot(
  supabase: SupabaseClient,
  folder: string,
  tiles: string[],
): Promise<boolean> {
  const bucket = supabase.storage.from(SNAPSHOT_BUCKET);
  const results = await Promise.all(
    tiles.map((tile, index) =>
      bucket.upload(`${folder}/${index}.png`, Buffer.from(tile, "base64"), {
        contentType: "image/png",
      }),
    ),
  );
  const error = results.find((result) => result.error)?.error;
  if (error) {
    console.error("Error uploading snapshot:", error.message);
    return false;
  }
  return true;
}

/** The judgment in a one-row `checks` result, or null if there is none. */
function judgmentFrom(
  { data, error }: { data: { judgment: unknown } | null; error: { message: string } | null },
  failure: string,
): CheckJudgment | null {
  if (error) {
    console.error(failure, error.message);
    return null;
  }
  return (data?.judgment as CheckJudgment | undefined) ?? null;
}

/** What the Session's most recent Check found; null without one, or on error. */
export async function getLatestJudgment(
  supabase: SupabaseClient,
  sessionId: string,
): Promise<CheckJudgment | null> {
  const result = await supabase
    .from("checks")
    .select("judgment")
    .eq("session_id", sessionId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return judgmentFrom(result, "Error fetching the latest judgment:");
}

/** One Check's judgment, or null if it can't be read. */
export async function getJudgment(
  supabase: SupabaseClient,
  checkId: string,
): Promise<CheckJudgment | null> {
  const result = await supabase.from("checks").select("judgment").eq("id", checkId).maybeSingle();
  return judgmentFrom(result, "Error fetching the judgment:");
}

export type CheckSnapshot = { checkId: string; folder: string };

/**
 * Snapshots of Checks made at or before `cutoff`, oldest first. Needs a client
 * that can see every Student's Checks. Null on error.
 */
export async function getSnapshotsCreatedBy(
  supabase: SupabaseClient,
  cutoff: Date,
  { offset, limit }: { offset: number; limit: number },
): Promise<CheckSnapshot[] | null> {
  const { data, error } = await supabase
    .from("checks")
    .select("id, snapshot_path")
    .not("snapshot_path", "is", null)
    .lte("created_at", cutoff.toISOString())
    .order("created_at", { ascending: true })
    .range(offset, offset + limit - 1);

  if (error || !data) {
    console.error("Error fetching snapshots:", error?.message);
    return null;
  }
  return data.map((row) => ({ checkId: row.id, folder: row.snapshot_path }));
}

/** Deletes every image under a snapshot's folder; true if none are left. */
export async function removeSnapshot(supabase: SupabaseClient, folder: string): Promise<boolean> {
  const bucket = supabase.storage.from(SNAPSHOT_BUCKET);
  const { data: files, error: listError } = await bucket.list(folder);
  if (listError || !files) {
    console.error("Error listing snapshot:", listError?.message);
    return false;
  }
  if (!files.length) return true;

  const { error } = await bucket.remove(files.map((file) => `${folder}/${file.name}`));
  if (error) {
    console.error("Error removing snapshot:", error.message);
    return false;
  }
  return true;
}

export async function clearSnapshotPaths(
  supabase: SupabaseClient,
  checkIds: string[],
): Promise<boolean> {
  const { error } = await supabase
    .from("checks")
    .update({ snapshot_path: null })
    .in("id", checkIds);

  if (error) {
    console.error("Error clearing snapshot paths:", error.message);
    return false;
  }
  return true;
}
