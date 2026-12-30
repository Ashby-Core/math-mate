import type Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Problem, StudentProfile } from "@/app/types";
import { getJudgment } from "@/app/queries/checks";
import {
  claimFirstAttempt,
  getFinalAnswerState,
  settleFinalAnswer,
  type ReadBack,
} from "@/app/queries/finalAnswers";
import { updateMasteryCounts } from "@/app/queries/masteries";
import { setCompletionSummary } from "@/app/queries/sessions";
import { judgeAnswer } from "./answerJudge";
import { regionReadings } from "./canvasPrompt";
import { recordMisconception, type CheckJudgment } from "./check";
import { onlyMessage, saveWhenComplete, streamTutorText } from "./replyStream";
import { WRAP_UP_FALLBACK } from "./constants";
import type { SessionStatus } from "./stateMachine";

// Judging the Final Answer the Student has confirmed or typed. As with a Check,
// all state is settled before the reply is streamed.

export const UNJUDGED_MESSAGE = "I couldn't check that just now, try again.";
export const STALE_READ_BACK_MESSAGE =
  "I've read your Work again since then. Check the answer below before confirming it.";

const WRAP_UP_INSTRUCTION = `The Student's final answer is correct and the Session is now over. Wrap up: tell them they got it, name one thing they did well in their Work, and do not ask a question.`;

const TRY_AGAIN_INSTRUCTION = `The Student's final answer is not right. Say so kindly, point them back to their Work on the Canvas, and ask them to look over it again. Do not say what the right answer or the fix is.`;

function replyContent(
  problem: Problem,
  answer: string,
  judgment: CheckJudgment | null,
): string {
  return `Problem: ${problem.questionContent}

The Student's Work:
${regionReadings(judgment) || "(not available)"}

Their final answer: ${answer}
What went wrong (private, never repeat it or the fix): ${judgment?.mistakeExplanation ?? "(nothing noted)"}`;
}

/** The Session goes on with `readBack` still to be confirmed. */
function stillAwaiting(readBack: ReadBack, message: string): FinalAnswerResult {
  return {
    status: "active",
    readBack,
    reply: onlyMessage(message),
    misconceptionPromise: null,
  };
}

export type FinalAnswerResult = {
  status: SessionStatus;
  /** Still awaiting confirmation, when nothing was judged. */
  readBack: ReadBack | null;
  reply: AsyncIterable<string>;
  /** The detached Misconception pipeline, for the route to hand to `after()`. */
  misconceptionPromise: Promise<void> | null;
};

/**
 * Judges the typed value, or else the one read back. Only the Session's first
 * judged answer counts toward Mastery. Nothing is judged if the Student was
 * answering an earlier read-back than the one awaiting confirmation. Null if
 * none is. API and database failures throw.
 */
export async function handleFinalAnswer(
  deps: { anthropic: Anthropic; supabase: SupabaseClient },
  input: {
    sessionId: string;
    profile: StudentProfile;
    problem: Problem;
    /** The Check behind the read-back the Student is answering. */
    checkId: string;
    /** What the Student typed, or null if they confirmed the read-back. */
    typed: string | null;
  },
): Promise<FinalAnswerResult | null> {
  const { anthropic, supabase } = deps;
  const { sessionId, profile, problem, checkId, typed } = input;

  const state = await getFinalAnswerState(supabase, sessionId);
  if (!state) throw new Error("Could not read the Final Answer state");
  if (!state.readBack) return null;
  if (state.readBack.checkId !== checkId) {
    return stillAwaiting(state.readBack, STALE_READ_BACK_MESSAGE);
  }
  const answer = typed ?? state.readBack.value;

  const correct = await judgeAnswer(anthropic, { problem, answer });
  if (correct === null) return stillAwaiting(state.readBack, UNJUDGED_MESSAGE);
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
      // A refused or cut-off reply leaves the fallback stored by settling.
      reply: saveWhenComplete(reply, (wrapUp) =>
        setCompletionSummary(supabase, sessionId, wrapUp || WRAP_UP_FALLBACK),
      ),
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
