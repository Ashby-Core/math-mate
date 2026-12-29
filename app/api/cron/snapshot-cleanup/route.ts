import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { RETENTION_POLICY } from "@/app/tutor/constants";
import { deleteExpiredSnapshots } from "@/app/tutor/snapshotCleanup";
import { createAdminClient } from "@/utils/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isScheduler(authorization: string | null): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(authorization ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Deletes expired snapshot images. Called by the database's scheduled job, which
 * has no Student session, so it authenticates with a shared secret.
 */
export async function POST(request: Request) {
  if (!isScheduler(request.headers.get("authorization"))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json(await deleteExpiredSnapshots(createAdminClient(), RETENTION_POLICY));
  } catch (err) {
    console.error("Error cleaning up snapshots:", err);
    return NextResponse.json({ error: "Cleanup failed" }, { status: 500 });
  }
}
