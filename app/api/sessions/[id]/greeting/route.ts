import { NextRequest, NextResponse } from "next/server";
import { requireUserApi } from "@/app/queries/auth";
import { getProblemById } from "@/app/queries/problems";
import { getProfileById } from "@/app/queries/profiles";
import { claimGreeting, getSessionById, releaseGreeting } from "@/app/queries/sessions";
import { getAnthropic } from "@/app/tutor/anthropic";
import { streamGreeting } from "@/app/tutor/greeting";
import { ndjsonResponse } from "@/lib/ndjson";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const error = (status: number, message: string) =>
  NextResponse.json({ error: message }, { status });

/** Streams the Session's opening greeting once; 204 after that. */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (process.env.NODE_ENV === "production") return error(404, "Not found");
  const { id: sessionId } = await params;

  const auth = await requireUserApi();
  if (!auth) return error(401, "Unauthorized");
  const { supabase, user } = auth;

  const session = await getSessionById(supabase, sessionId);
  if (!session) return error(404, "Session not found");
  if (session.studentId !== user.id) return error(403, "Forbidden");
  if (session.status !== "active") return new Response(null, { status: 204 });

  const found = await getProblemById(supabase, session.problemId);
  if (!found) return error(404, "Problem not found");
  const profile = await getProfileById(supabase, user.id);

  const claimed = await claimGreeting(supabase, sessionId);
  if (claimed === null) return error(500, "Internal error");
  if (!claimed) return new Response(null, { status: 204 });

  return ndjsonResponse(
    {},
    streamGreeting(getAnthropic(), {
      firstName: profile?.firstName ?? "",
      question: found.problem.questionContent,
    }),
    () => releaseGreeting(supabase, sessionId),
  );
}
