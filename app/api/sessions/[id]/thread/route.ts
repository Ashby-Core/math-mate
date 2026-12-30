import { NextRequest, NextResponse } from "next/server";
import { getThreadAnnotation } from "@/app/queries/annotations";
import { getProblemById } from "@/app/queries/problems";
import { getAnthropic } from "@/app/tutor/anthropic";
import { MAX_THREAD_TEXT_CHARS, QUICK_REPLIES } from "@/app/tutor/constants";
import { toThreadMeta } from "@/app/tutor/responseShape";
import { handleThreadReply, type StudentReply } from "@/app/tutor/thread";
import { ndjsonResponse } from "@/lib/ndjson";
import { error, openActiveSession } from "../activeSession";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Exactly one of a known Quick Reply id or a short text, on one Annotation. */
function parseBody(body: unknown): { annotationId: string; reply: StudentReply } | null {
  const { annotationId, quickReplyId, text } = (body ?? {}) as Record<string, unknown>;
  if (typeof annotationId !== "string" || !annotationId) return null;
  if (quickReplyId !== undefined) {
    const known = QUICK_REPLIES.find(({ id }) => id === quickReplyId);
    return known && text === undefined
      ? { annotationId, reply: { quickReplyId: known.id } }
      : null;
  }
  const trimmed = typeof text === "string" ? text.trim() : "";
  return trimmed && trimmed.length <= MAX_THREAD_TEXT_CHARS
    ? { annotationId, reply: { text: trimmed } }
    : null;
}

/** The Student replies in an Annotation's Thread and the Tutor's answer streams back. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const opened = await openActiveSession(req, params, parseBody, "Invalid reply");
  if (opened instanceof NextResponse) return opened;
  const { supabase, user, body, sessionId, session } = opened;

  const annotation = await getThreadAnnotation(supabase, body.annotationId);
  if (annotation?.sessionId !== sessionId) return error(404, "Note not found");
  const found = await getProblemById(supabase, session.problemId);
  if (!found) return error(404, "Problem not found");

  try {
    const result = await handleThreadReply(
      { anthropic: getAnthropic(), supabase },
      { studentId: user.id, problem: found.problem, annotation, reply: body.reply },
    );
    return ndjsonResponse(
      toThreadMeta({ annotationId: annotation.id, message: result.message }),
      result.reply,
    );
  } catch (err) {
    console.error("Error replying in a Thread:", err);
    return error(500, "The Tutor couldn't answer just now. Try again.");
  }
}
