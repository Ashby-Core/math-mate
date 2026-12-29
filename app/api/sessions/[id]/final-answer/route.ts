import { after, NextRequest, NextResponse } from "next/server";
import { requireUserApi } from "@/app/queries/auth";
import { getProblemById } from "@/app/queries/problems";
import { buildProfile } from "@/app/queries/profile";
import { getSessionById } from "@/app/queries/sessions";
import { getAnthropic } from "@/app/tutor/anthropic";
import { MAX_FINAL_ANSWER_CHARS } from "@/app/tutor/constants";
import { handleFinalAnswer } from "@/app/tutor/finalAnswer";
import { toFinalAnswerMeta } from "@/app/tutor/responseShape";
import { ndjsonResponse } from "@/lib/ndjson";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const error = (status: number, message: string) =>
  NextResponse.json({ error: message }, { status });

/** Exactly one of `confirm: true` or a typed `value`. */
function parseBody(body: unknown): { typed: string | null } | null {
  const { confirm, value } = (body ?? {}) as Record<string, unknown>;
  if (confirm !== undefined) {
    return confirm === true && value === undefined ? { typed: null } : null;
  }
  const typed = typeof value === "string" ? value.trim() : "";
  return typed && typed.length <= MAX_FINAL_ANSWER_CHARS ? { typed } : null;
}

/**
 * The Student confirms the Final Answer the Tutor read back, or types it, and
 * the Tutor's response to it streams back.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (process.env.NODE_ENV === "production") return error(404, "Not found");
  const { id: sessionId } = await params;

  const auth = await requireUserApi();
  if (!auth) return error(401, "Unauthorized");
  const { supabase, user } = auth;

  const body = parseBody(await req.json().catch(() => null));
  if (!body) return error(400, "Invalid Final Answer");

  const session = await getSessionById(supabase, sessionId);
  if (!session) return error(404, "Session not found");
  if (session.studentId !== user.id) return error(403, "Forbidden");
  if (session.status !== "active") return error(409, "Session is not active");

  const found = await getProblemById(supabase, session.problemId);
  if (!found) return error(404, "Problem not found");

  try {
    const result = await handleFinalAnswer(
      { anthropic: getAnthropic(), supabase },
      {
        sessionId,
        profile: await buildProfile(supabase, user.id, found.courseId),
        problem: found.problem,
        typed: body.typed,
      },
    );
    if (!result) return error(409, "Mark your Final Answer first.");
    const { misconceptionPromise } = result;
    if (misconceptionPromise) after(() => misconceptionPromise);
    return ndjsonResponse(toFinalAnswerMeta(result), result.reply);
  } catch (err) {
    console.error("Error judging a Final Answer:", err);
    return error(500, "The Tutor couldn't check your answer just now. Try again.");
  }
}
