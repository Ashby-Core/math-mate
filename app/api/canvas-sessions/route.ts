import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getAnnotations } from "@/app/queries/annotations";
import { requireUserApi } from "@/app/queries/auth";
import { getFinalAnswerState } from "@/app/queries/finalAnswers";
import { getProblemById } from "@/app/queries/problems";
import { isStudentEnrolled } from "@/app/queries/enrollments";
import { buildProfile } from "@/app/queries/profile";
import { createSession, getActiveSession, getResumableSession } from "@/app/queries/sessions";
import { getThreadMessages } from "@/app/queries/threads";
import { getWorkBatches } from "@/app/queries/workBatches";
import { isProblemUnlocked } from "@/app/tutor/problemLock";
import { initTutoringState, type SessionStatus } from "@/app/tutor/stateMachine";
import { toCanvasSessionResponse } from "@/app/tutor/responseShape";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const error = (status: number, message: string) =>
  NextResponse.json({ error: message }, { status });

/** The Problem with its course and assignment, if the Student may open it. */
async function findProblemForStudent(
  supabase: SupabaseClient,
  studentId: string,
  problemId: string,
) {
  const found = await getProblemById(supabase, problemId);
  if (!found) return error(404, "Problem not found");
  if (!(await isStudentEnrolled(supabase, studentId, found.courseId))) {
    return error(403, "Not enrolled in this course");
  }
  return found;
}

/**
 * The Student's Session for a Problem: the one to resume, or else a new one if
 * the Problem is unlocked.
 */
async function resumeOrCreateSession(
  supabase: SupabaseClient,
  studentId: string,
  problemId: string,
  { problem, courseId, assignmentId }: NonNullable<Awaited<ReturnType<typeof getProblemById>>>,
): Promise<{ id: string; status: SessionStatus } | NextResponse> {
  const resumable = await getResumableSession(supabase, studentId, problemId);
  if (resumable) return resumable;

  const unlocked = await isProblemUnlocked(supabase, studentId, assignmentId, problemId);
  if (unlocked === null) return error(500, "Internal error");
  if (!unlocked) {
    return error(403, "This problem is locked until you finish the previous ones.");
  }

  // The row carries a full chat-tutor state too, so that tutor can resume it.
  const profile = await buildProfile(supabase, studentId, courseId);
  const created = await createSession(supabase, {
    studentId,
    problemId,
    state: initTutoringState(profile, problem),
  });
  if (!created) return error(500, "Could not create session");
  if (!("conflict" in created)) return { id: created.id, status: "active" };

  // Lost a concurrent-create race: resume whichever row won.
  const winner = await getActiveSession(supabase, studentId, problemId);
  return winner ?? error(500, "Could not resume session");
}

/**
 * Opens a Problem in the Canvas tutor: creates or resumes the Student's
 * Session and returns the Problem with the stored Work to replay, its Annotations
 * and their Threads, and where its Final Answer stands.
 */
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

  const found = await findProblemForStudent(supabase, user.id, problemId);
  if (found instanceof NextResponse) return found;

  const session = await resumeOrCreateSession(supabase, user.id, problemId, found);
  if (session instanceof NextResponse) return session;

  const batches = await getWorkBatches(supabase, session.id);
  if (!batches) return error(500, "Could not load your Work");

  const annotations = (await getAnnotations(supabase, session.id)) ?? [];
  const messages = annotations.length
    ? await getThreadMessages(
        supabase,
        annotations.map((annotation) => annotation.id),
      )
    : [];
  const finalAnswer = await getFinalAnswerState(supabase, session.id);
  const completed = session.status === "completed";

  return NextResponse.json(
    toCanvasSessionResponse({
      sessionId: session.id,
      status: session.status,
      problem: found.problem,
      events: batches.flatMap((b) => b.events),
      annotations: annotations.map((annotation) => ({
        ...annotation,
        thread: (messages ?? []).filter((message) => message.annotationId === annotation.id),
      })),
      readBack: completed ? null : (finalAnswer?.readBack?.value ?? null),
      wrapUp: completed ? (finalAnswer?.wrapUp ?? null) : null,
    }),
  );
}
