import type Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Problem } from "@/app/types";
import type { ThreadAnnotation } from "@/app/queries/annotations";
import { getLatestJudgment } from "@/app/queries/checks";
import { getGapExploration } from "@/app/queries/gapExploration";
import { getThreadMessages, insertThreadMessage, type ThreadMessage } from "@/app/queries/threads";
import type { CheckJudgment } from "./check";
import { QUICK_REPLIES } from "./constants";
import { settleGapAfterReply } from "./gapExploration";
import { judgePracticeAnswer } from "./judge";
import { streamTutorText } from "./replyStream";

// A Thread reply: a text-only answer about one Annotation's spot, from stored
// context. The snapshot is never re-read.

export type QuickReplyId = (typeof QUICK_REPLIES)[number]["id"];

export type StudentReply = { quickReplyId: QuickReplyId } | { text: string };

const THREAD_INSTRUCTION = `Answer the Student's latest message in the short conversation about one of your notes on their Work. Stay on that spot. You cannot see their Work again here: if they say they will try fixing it, or that they have fixed it, encourage them to change it on the Canvas and ask for another Check. If they are unsure or ask why, explain the idea behind your question in plain words and ask one smaller question, without doing the step for them.`;

/** What to add while the Thread's practice question is open. */
function practiceGuidance(
  topicName: string,
  answer: { isAttempt: boolean; correct: boolean } | null,
): string {
  if (!answer?.isAttempt) {
    return `Your note asked a practice question on ${topicName} that they haven't answered yet. Help with what they said without answering it, and invite them to try it.`;
  }
  return answer.correct
    ? `Their latest message answers your practice question on ${topicName}, and it is right. Say so briefly, then send them back to that spot in their Work to try it and ask for another Check.`
    : `Their latest message answers your practice question on ${topicName}, and it is not right. Do not give the answer: offer one small hint and let them try the same question again.`;
}

const readings = (judgment: CheckJudgment) =>
  judgment.transcription.map((entry) => `- Region ${entry.ref}: ${entry.reads}`).join("\n") ||
  "(nothing written)";

const findings = (judgment: CheckJudgment) => `${readings(judgment)}
Verdict: ${judgment.verdict}
What went wrong (private, never repeat it or the fix): ${judgment.mistakeExplanation ?? "(nothing)"}`;

function threadContent(args: {
  problem: Problem;
  annotation: ThreadAnnotation;
  latest: CheckJudgment | null;
  messages: Pick<ThreadMessage, "author" | "body">[];
}): string {
  const { problem, annotation, latest, messages } = args;
  const speaker = { student: "Student", tutor: "You" };
  const whenNoted = annotation.judgment
    ? `When you wrote the note (it points at Region ${annotation.judgment.annotationRef ?? "(none)"}), their Work read:
${findings(annotation.judgment)}`
    : "";
  return `Problem: ${problem.questionContent}

${whenNoted}

Their Work as of the latest Check:
${latest ? findings(latest) : "(not available)"}

The conversation:
You (the note): ${annotation.note}
${messages.map((message) => `${speaker[message.author]}: ${message.body}`).join("\n")}

Write your next message.`;
}

/** Passes the reply through, adding it to the Thread once it has all arrived. */
async function* keepMessage(
  supabase: SupabaseClient,
  target: { annotationId: string; studentId: string },
  reply: AsyncIterable<string>,
) {
  let body = "";
  for await (const chunk of reply) {
    body += chunk;
    yield chunk;
  }
  await insertThreadMessage(supabase, { ...target, author: "tutor", kind: "tutor", body });
}

/**
 * Stores the Student's reply, settles any Gap the Thread is exploring and
 * streams the Tutor's answer. Database failures before the answer starts throw.
 */
export async function handleThreadReply(
  deps: { anthropic: Anthropic; supabase: SupabaseClient },
  input: {
    studentId: string;
    problem: Problem;
    annotation: ThreadAnnotation;
    reply: StudentReply;
  },
): Promise<{ message: ThreadMessage; reply: AsyncIterable<string> }> {
  const { anthropic, supabase } = deps;
  const { studentId, problem, annotation, reply } = input;
  const target = { annotationId: annotation.id, studentId };

  const history = await getThreadMessages(supabase, [annotation.id]);
  if (!history) throw new Error("Could not read the Thread");
  const latest = await getLatestJudgment(supabase, annotation.sessionId);
  const state = await getGapExploration(supabase, annotation.sessionId);
  if (!state) throw new Error("Could not read the Gap state");
  const goingToFixWork = "quickReplyId" in reply && reply.quickReplyId === "try_fixing";
  const practice =
    state.exploring?.annotationId === annotation.id && !goingToFixWork ? state.exploring : null;

  const { kind, body } =
    "text" in reply
      ? { kind: "text", body: reply.text }
      : {
          kind: reply.quickReplyId,
          body: QUICK_REPLIES.find(({ id }) => id === reply.quickReplyId)!.label,
        };
  // Judged before anything is stored, so a failed call can simply be retried.
  // A Quick Reply is never an answer.
  const answer =
    practice && "text" in reply
      ? await judgePracticeAnswer(anthropic, {
          topicName: practice.topicName,
          question: annotation.note,
          thread: history,
          answer: reply.text,
        })
      : null;
  const id = await insertThreadMessage(supabase, { ...target, author: "student", kind, body });
  if (!id) throw new Error("Could not save the reply");
  const message: ThreadMessage = { id, author: "student", body };
  await settleGapAfterReply(supabase, {
    sessionId: annotation.sessionId,
    studentId,
    annotationId: annotation.id,
    state,
    answer,
    goingToFixWork,
  });

  const tutorText = streamTutorText(
    anthropic,
    practice
      ? `${THREAD_INSTRUCTION}\n\n${practiceGuidance(practice.topicName, answer)}`
      : THREAD_INSTRUCTION,
    threadContent({ problem, annotation, latest, messages: [...history, message] }),
  );
  return { message, reply: keepMessage(supabase, target, tutorText) };
}
