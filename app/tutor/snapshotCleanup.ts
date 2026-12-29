import type { SupabaseClient } from "@supabase/supabase-js";
import { clearSnapshotPaths, getSnapshotsCreatedBy, removeSnapshot } from "@/app/queries/checks";
import type { RetentionPolicy } from "./constants";

const BATCH_SIZE = 100;

export type CleanupResult = { deleted: number; failed: number };

/**
 * Deletes the images of every snapshot the policy no longer keeps and clears its
 * path on the Check, leaving the `seq` and renderer version it can be rebuilt
 * from. A path is only cleared once its images are gone, so a failed or repeated
 * run is picked up by the next. Throws if Checks can't be read or updated.
 */
export async function deleteExpiredSnapshots(
  supabase: SupabaseClient,
  policy: RetentionPolicy,
  now = new Date(),
): Promise<CleanupResult> {
  const cutoff = new Date(now.getTime() - policy.snapshotDays * 24 * 60 * 60 * 1000);
  const result = { deleted: 0, failed: 0 };

  for (;;) {
    // Cleared Checks drop out of the query, so only the failed ones are skipped.
    const snapshots = await getSnapshotsCreatedBy(supabase, cutoff, {
      offset: result.failed,
      limit: BATCH_SIZE,
    });
    if (!snapshots) throw new Error("Could not read expired snapshots");

    const removed: string[] = [];
    for (const { checkId, folder } of snapshots) {
      if (await removeSnapshot(supabase, folder)) removed.push(checkId);
      else result.failed++;
    }
    if (removed.length && !(await clearSnapshotPaths(supabase, removed))) {
      throw new Error("Could not clear snapshot paths");
    }
    result.deleted += removed.length;

    if (snapshots.length < BATCH_SIZE) return result;
  }
}
