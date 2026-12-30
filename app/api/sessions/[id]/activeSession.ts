import { NextRequest, NextResponse } from "next/server";
import { requireUserApi } from "@/app/queries/auth";
import { getSessionById } from "@/app/queries/sessions";

export const error = (status: number, message: string) =>
  NextResponse.json({ error: message }, { status });

/**
 * What a Canvas tutor turn needs before it starts: a signed-in Student, a body
 * `parseBody` accepts, and their own still-active Session. Otherwise the error
 * response to return. These turns don't exist in production.
 */
export async function openActiveSession<Body>(
  req: NextRequest,
  params: Promise<{ id: string }>,
  parseBody: (body: unknown) => Body | null,
  invalidBody: string,
) {
  if (process.env.NODE_ENV === "production") return error(404, "Not found");
  const { id: sessionId } = await params;

  const auth = await requireUserApi();
  if (!auth) return error(401, "Unauthorized");
  const { supabase, user } = auth;

  const body = parseBody(await req.json().catch(() => null));
  if (!body) return error(400, invalidBody);

  const session = await getSessionById(supabase, sessionId);
  if (!session) return error(404, "Session not found");
  if (session.studentId !== user.id) return error(403, "Forbidden");
  if (session.status !== "active") return error(409, "Session is not active");

  return { supabase, user, body, sessionId, session };
}
