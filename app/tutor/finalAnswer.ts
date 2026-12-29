import type Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Problem, StudentProfile } from "@/app/types";
import { getJudgment } from "@/app/queries/checks";
import {
  claimFirstAttempt,
  getFinalAnswerState,
  settleFinalAnswer,
} from "@/app/queries/finalAnswers";
import { updateMasteryCounts } from "@/app/queries/masteries";
import { setCompletionSummary } from "@/app/queries/sessions";
import { judgeAnswer } from "./answerJudge";
import { onlyMessage, recordMisconception, type CheckJudgment } from "./check";
import { streamTutorText } from "./replyStream";
import type { SessionStatus } from "./stateMachine";

// Judging the Final Answer the Student has confirmed or typed. As with a Check,
// all state is settled before the reply is streamed.

export const UNJUDGED_MESSAGE = "I couldn't check that just now, try again.";

const WRAP_UP_INSTRUCTION = `The Student's final answer is correct and the Session is now over. Wrap up: tell them they got it, name one thing they did well in their Work, and do not ask a question.`;

const TRY_AGAIN_INSTRUCTION = `The Student's final answer is not right. Say so kindly, point them back to their Work on the Canvas, and ask them to look over it again. Do not say what the right answer or the fix is.`;

function replyContent(
  problem: Problem,
  answer: string,
  judgment: CheckJudgment | null,
): string {
  const work = judgment?.transcription
    .map((entry) => `- Region ${entry.ref}: ${entry.reads}`)
    .join("\n");
  return `Problem: ${problem.questionContent}

The Student's Work:
${work || "(not available)"}

Their final answer: ${answer}
What went wrong (private, never repeat it or the fix): ${judgment?.mistakeExplanation ?? "(nothing noted)"}`;
}

/** Passes the wrap-up through, saving it for when the Session is reopened. */
async function* keepWrapUp(
  supabase: SupabaseClient,
  sessionId: string,
  reply: AsyncIterable<string>,
) {
  let wrapUp = "";
  for await (const chunk of reply) {
    wrapUp += chunk;
    yield chunk;
  }
  await setCompletionSummary(supabase, sessionId, wrapUp);
}

export type FinalAnswerResult = {
  status: SessionStatus;
  /** Still awaiting confirmation, when the answer couldn't be judged. */
  readBack: string | null;
  reply: AsyncIterable<string>;
  /** The detached Misconception pipeline, for the route to hand to `after()`. */
  misconceptionPromise: Promise<void> | null;
};

/**
 * Judges the typed value, or else the one read back. Only the Session's first
 * judged answer counts toward Mastery. Null if no read-back is awaiting
 * confirmation. API and database failures throw.
 */
export async function handleFinalAnswer(
  deps: { anthropic: Anthropic; supabase: SupabaseClient },
  input: {
    sessionId: string;
    profile: StudentProfile;
    problem: Problem;
    /** What the Student typed, or null if they confirmed the read-back. */
    typed: string | null;
  },
): Promise<FinalAnswerResult | null> {
  const { anthropic, supabase } = deps;
  const { sessionId, profile, problem, typed } = input;

  const state = await getFinalAnswerState(supabase, sessionId);
  if (!state) throw new Error("Could not read the Final Answer state");
  if (!state.readBack) return null;
  const { checkId, value } = state.readBack;
  const answer = typed ?? value;

  const correct = await judgeAnswer(anthropic, { problem, answer });
  if (correct === null) {
    return {
      status: "active",
      readBack: value,
      reply: onlyMessage(UNJUDGED_MESSAGE),
      misconceptionPromise: null,
    };
  }
  const judgment = await getJudgment(supabase, checkId);

  const settled = await settleFinalAnswer(supabase, sessionId, { checkId, correct });
  if (settled === null) throw new Error("Could not save the Final Answer");
  if (!settled) return null;

  if (await claimFirstAttempt(supabase, sessionId)) {
    for (const topicId of new Set(problem.tops)) {
      await updateMasteryCounts(supabase, profile.student.id, topicId, correct);
    }
  }

  const reply = streamTutorText(
    anthropic,
    correct ? WRAP_UP_INSTRUCTION : TRY_AGAIN_INSTRUCTION,
    replyContent(problem, answer, judgment),
  );
  if (correct) {
    return {
      status: "completed",
      readBack: null,
      reply: keepWrapUp(supabase, sessionId, reply),
      misconceptionPromise: null,
    };
  }
  return {
    status: "active",
    readBack: null,
    reply,
    misconceptionPromise:
      judgment &&
      recordMisconception(deps, { checkId, judgment, profile, problem, finalAnswer: answer }),
  };
}
