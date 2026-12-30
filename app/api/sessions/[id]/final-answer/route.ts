import { after, NextRequest, NextResponse } from "next/server";
import { getProblemById } from "@/app/queries/problems";
import { buildProfile } from "@/app/queries/profile";
import { getAnthropic } from "@/app/tutor/anthropic";
import { MAX_FINAL_ANSWER_CHARS } from "@/app/tutor/constants";
import { handleFinalAnswer } from "@/app/tutor/finalAnswer";
import { toFinalAnswerMeta } from "@/app/tutor/responseShape";
import { ndjsonResponse } from "@/lib/ndjson";
import { error, openActiveSession } from "../activeSession";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The read-back being answered, with exactly one of `confirm: true` or a typed
 * `value`.
 */
function parseBody(body: unknown): { checkId: string; typed: string | null } | null {
  const { checkId, confirm, value } = (body ?? {}) as Record<string, unknown>;
  if (typeof checkId !== "string" || !checkId) return null;
  if (confirm !== undefined) {
    return confirm === true && value === undefined ? { checkId, typed: null } : null;
  }
  const typed = typeof value === "string" ? value.trim() : "";
  return typed && typed.length <= MAX_FINAL_ANSWER_CHARS ? { checkId, typed } : null;
}

/**
 * The Student confirms the Final Answer the Tutor read back, or types it, and
 * the Tutor's response to it streams back.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const opened = await openActiveSession(req, params, parseBody, "Invalid Final Answer");
  if (opened instanceof NextResponse) return opened;
  const { supabase, user, body, sessionId, session } = opened;

  const found = await getProblemById(supabase, session.problemId);
  if (!found) return error(404, "Problem not found");

  try {
    const result = await handleFinalAnswer(
      { anthropic: getAnthropic(), supabase },
      {
        sessionId,
        profile: await buildProfile(supabase, user.id, found.courseId),
        problem: found.problem,
        checkId: body.checkId,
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
