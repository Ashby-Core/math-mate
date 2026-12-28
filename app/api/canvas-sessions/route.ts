import { NextRequest, NextResponse } from "next/server";
import { requireUserApi } from "@/app/queries/auth";
import { getProblemById } from "@/app/queries/problems";
import { isStudentEnrolled } from "@/app/queries/enrollments";
import { buildProfile } from "@/app/queries/profile";
import { createSession, getActiveSession, getResumableSession } from "@/app/queries/sessions";
import { getWorkBatches } from "@/app/queries/workBatches";
import { isProblemUnlocked } from "@/app/tutor/problemLock";
import { initTutoringState, type SessionStatus } from "@/app/tutor/stateMachine";
import { toCanvasSessionResponse } from "@/app/tutor/responseShape";

// POST /api/canvas-sessions: create or resume the Session behind the dev-only
// Canvas tutor, returning the Problem and the stored Work to replay. It shares
// `tutoring_sessions` rows with the chat tutor.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const error = (status: number, message: string) =>
  NextResponse.json({ error: message }, { status });

export async function POST(req: NextRequest) {
  if (process.env.NODE_ENV === "production") return error(404, "Not found");

  const auth = await requireUserApi();
  if (!auth) return error(401, "Unauthorized");
  const { supabase, user } = auth;

  const body = await req.json().catch(() => null);
  const problemId: unknown = body?.problemId;
  if (typeof problemId !== "string" || !problemId.trim()) {
    return error(400, "problemId is required");
  }

  const found = await getProblemById(supabase, problemId);
  if (!found) return error(404, "Problem not found");
  const { problem, courseId, assignmentId } = found;
  if (!(await isStudentEnrolled(supabase, user.id, courseId))) {
    return error(403, "Not enrolled in this course");
  }

  let session: { id: string; status: SessionStatus } | null = await getResumableSession(
    supabase,
    user.id,
    problemId,
  );

  if (!session) {
    const unlocked = await isProblemUnlocked(supabase, user.id, assignmentId, problemId);
    if (unlocked === null) return error(500, "Internal error");
    if (!unlocked) {
      return error(403, "This problem is locked until you finish the previous ones.");
    }

    // The row carries a full chat-tutor state too, so that tutor can resume it.
    const profile = await buildProfile(supabase, user.id, courseId);
    const created = await createSession(supabase, {
      studentId: user.id,
      problemId,
      state: initTutoringState(profile, problem),
    });
    if (!created) return error(500, "Could not create session");
    session =
      "conflict" in created
        ? await getActiveSession(supabase, user.id, problemId)
        : { id: created.id, status: "active" };
    if (!session) return error(500, "Could not resume session");
  }

  const batches = await getWorkBatches(supabase, session.id);
  if (!batches) return error(500, "Could not load your Work");

  return NextResponse.json(
    toCanvasSessionResponse({
      sessionId: session.id,
      status: session.status,
      problem,
      events: batches.flatMap((b) => b.events),
    }),
  );
}
