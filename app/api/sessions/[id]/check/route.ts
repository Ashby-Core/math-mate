import { after, NextRequest, NextResponse } from "next/server";
import { requireUserApi } from "@/app/queries/auth";
import { getProblemById } from "@/app/queries/problems";
import { buildProfile } from "@/app/queries/profile";
import { getSessionById } from "@/app/queries/sessions";
import { getWorkBatches } from "@/app/queries/workBatches";
import { getAnthropic } from "@/app/tutor/anthropic";
import { handleCheck, type CheckIntent } from "@/app/tutor/check";
import { CHECK_INTENTS, MAX_SNAPSHOT_TILES, MAX_TILE_CHARS } from "@/app/tutor/constants";
import { toCheckMeta } from "@/app/tutor/responseShape";
import { ndjsonResponse } from "@/lib/ndjson";
import {
  clusterRegions,
  decodeEvents,
  highestContiguousSeq,
  RENDERER_VERSION,
  replay,
} from "@/lib/work";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The start of a base64 PNG. */
const PNG = /^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/;

const error = (status: number, message: string) =>
  NextResponse.json({ error: message }, { status });

function parseBody(body: unknown) {
  const { intent, uptoSeq, rendererVersion, tiles } = (body ?? {}) as Record<string, unknown>;
  const ok =
    CHECK_INTENTS.includes(intent as CheckIntent) &&
    Number.isSafeInteger(uptoSeq) &&
    (uptoSeq as number) >= 0 &&
    Number.isSafeInteger(rendererVersion) &&
    Array.isArray(tiles) &&
    tiles.length >= 1 &&
    tiles.length <= MAX_SNAPSHOT_TILES &&
    tiles.every(
      (tile) => typeof tile === "string" && tile.length <= MAX_TILE_CHARS && PNG.test(tile),
    );
  return ok
    ? {
        intent: intent as CheckIntent,
        uptoSeq: uptoSeq as number,
        rendererVersion: rendererVersion as number,
        tiles: tiles as string[],
      }
    : null;
}

/**
 * Judges the Student's Work up to `uptoSeq` and streams the Tutor's note about
 * it. The Regions are recomputed from the stored log rather than taken from the
 * client.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (process.env.NODE_ENV === "production") return error(404, "Not found");
  const { id: sessionId } = await params;

  const auth = await requireUserApi();
  if (!auth) return error(401, "Unauthorized");
  const { supabase, user } = auth;

  const body = parseBody(await req.json().catch(() => null));
  if (!body) return error(400, "Invalid Check");

  const session = await getSessionById(supabase, sessionId);
  if (!session) return error(404, "Session not found");
  if (session.studentId !== user.id) return error(403, "Forbidden");
  if (session.status !== "active") return error(409, "Session is not active");
  if (body.rendererVersion !== RENDERER_VERSION) {
    return error(409, "This page is out of date. Reload it and try again.");
  }

  const batches = await getWorkBatches(supabase, sessionId);
  if (!batches) return error(500, "Could not read Work");
  if (body.uptoSeq > highestContiguousSeq(batches)) {
    return error(409, "Your latest Work hasn't been saved yet");
  }
  const found = await getProblemById(supabase, session.problemId);
  if (!found) return error(404, "Problem not found");

  try {
    const events = decodeEvents(batches.flatMap((batch) => batch.events));
    const result = await handleCheck(
      { anthropic: getAnthropic(), supabase },
      {
        sessionId,
        profile: await buildProfile(supabase, user.id, found.courseId),
        problem: found.problem,
        intent: body.intent,
        uptoSeq: body.uptoSeq,
        regions: clusterRegions(replay(events, body.uptoSeq)),
        tiles: body.tiles,
      },
    );
    const { misconceptionPromise } = result;
    if (misconceptionPromise) after(() => misconceptionPromise);
    return ndjsonResponse(
      toCheckMeta({
        annotation: result.annotation,
        status: session.status,
        readBack: result.readBack,
      }),
      result.reply,
    );
  } catch (err) {
    console.error("Error running a Check:", err);
    return error(500, "The Tutor couldn't look just now. Try again.");
  }
}
