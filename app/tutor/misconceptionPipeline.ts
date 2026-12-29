import type Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  classifyMisconception,
  matchWeakness,
  type MisconceptionInput,
} from "@/app/queries/claude";
import {
  getWeaknessesForTopic,
  incrementWeakness,
  insertWeakness,
} from "@/app/queries/weaknesses";

type PipelineDeps = { anthropic: Anthropic; supabase: SupabaseClient };

type PipelineArgs = MisconceptionInput & {
  studentId: string;
  /** The Check the mistake was found by, kept on the Weakness as its evidence. */
  checkId?: string;
};

async function classifyAndRecord(deps: PipelineDeps, args: PipelineArgs): Promise<void> {
  const producedBy: [checkId?: string] = args.checkId ? [args.checkId] : [];
  const description = await classifyMisconception(
    {
      question: args.question,
      correctAnswer: args.correctAnswer,
      studentAnswer: args.studentAnswer,
      topicId: args.topicId,
      topicName: args.topicName,
      suspectedMisconception: args.suspectedMisconception,
    },
    deps.anthropic,
  );
  if (!description) return;

  const existing = await getWeaknessesForTopic(deps.supabase, args.studentId, args.topicId);
  const match = await matchWeakness(existing, description, deps.anthropic);
  // insertWeakness/incrementWeakness already log their own DB error and
  // return null on failure — check that return value here too, so this
  // summary line (the only observability this detached pipeline has) never
  // claims a write succeeded when it silently didn't.
  const written =
    match === "novel"
      ? await insertWeakness(deps.supabase, args.studentId, args.topicId, description, ...producedBy)
      : await incrementWeakness(deps.supabase, match.id, ...producedBy);

  const outcome = !written
    ? "failed"
    : match === "novel"
      ? "inserted"
      : `incremented(${match.id})`;
  console.log(`[misconception] topic=${args.topicId} result=${outcome}`);
}

/**
 * Classifies a mistake, dedups it against the Student's existing Weaknesses for
 * the Topic, and inserts or increments. Run detached: callers never await it
 * inline, and it never rejects.
 */
export function runMisconceptionPipeline(
  deps: PipelineDeps,
  args: PipelineArgs,
): Promise<void> {
  return classifyAndRecord(deps, args).catch((err) => {
    console.error(`[misconception] pipeline failed for topic=${args.topicId}:`, err);
  });
}
