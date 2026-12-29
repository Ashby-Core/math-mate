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

/** What the Session's most recent Check found; null without one, or on error. */
export async function getLatestJudgment(
  supabase: SupabaseClient,
  sessionId: string,
): Promise<CheckJudgment | null> {
  const { data, error } = await supabase
    .from("checks")
    .select("judgment")
    .eq("session_id", sessionId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    console.error("Error fetching the latest judgment:", error.message);
    return null;
  }
  return (data?.judgment as CheckJudgment | undefined) ?? null;
}
