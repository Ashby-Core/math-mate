import type Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Problem, StudentProfile } from "@/app/types";
import {
  getAnnotations,
  insertAnnotation,
  setAnnotationNote,
  type Annotation,
} from "@/app/queries/annotations";
import { insertCheck, uploadSnapshot } from "@/app/queries/checks";
import { setReadBack, type ReadBack } from "@/app/queries/finalAnswers";
import { RENDERER_VERSION, type Region } from "@/lib/work";
import { canvasSystem } from "./canvasPrompt";
import {
  CANVAS_EFFORT,
  CHECK_INTENTS,
  CHECK_MAX_TOKENS,
  CHECK_MODEL,
  readBackQuestion,
  RETENTION_POLICY,
} from "./constants";
import { settleGapAfterCheck } from "./gapExploration";
import { resolvePrerequisites } from "./gaps";
import { runMisconceptionPipeline } from "./misconceptionPipeline";
import { onlyMessage, saveWhenComplete, streamTutorText } from "./replyStream";
import { createStructured } from "./structuredCall";

// A Check: one vision judgment of the Student's Work, all state settled, then a
// text-only reply streamed from that judgment.

export type CheckIntent = (typeof CHECK_INTENTS)[number];

const VERDICTS = ["on_track", "mistake", "incomplete", "unreadable"] as const;

export type CheckJudgment = {
  transcription: { ref: string; reads: string; isMarkup: boolean }[];
  understanding: string | null;
  verdict: (typeof VERDICTS)[number];
  mistakeRefs: string[];
  mistakeExplanation: string | null;
  annotationRef: string | null;
  linkedTopicId: string | null;
  misconception: string | null;
  finalAnswerRead: string | null;
};

export const UNREADABLE_MESSAGE = "I couldn't read that, try again.";
export const NO_FINAL_ANSWER_MESSAGE =
  "I couldn't find a final answer in your Work. Write it clearly, then try again.";

const stringSchema = { type: "string" };
const nullableStringSchema = { anyOf: [{ type: "string" }, { type: "null" }] };
const refListSchema = { type: "array", items: stringSchema };

const objectSchema = (properties: Record<string, unknown>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

const CHECK_SCHEMA = objectSchema({
  transcription: {
    type: "array",
    description: "One entry per Region, in order.",
    items: objectSchema({
      ref: { ...stringSchema, description: 'The Region number, e.g. "2".' },
      reads: {
        ...stringSchema,
        description: 'What is written there, mistakes included, as plain math text. "[unreadable]" if it can\'t be read.',
      },
      isMarkup: {
        type: "boolean",
        description: "True if this marks up the printed Problem (a circle or underline) rather than being Work.",
      },
    }),
  },
  understanding: {
    ...nullableStringSchema,
    description: "What any Markup suggests the Student thinks is given and asked. Null without Markup.",
  },
  verdict: { type: "string", enum: [...VERDICTS] },
  mistakeRefs: { ...refListSchema, description: "Regions holding the first mistake. Empty unless the verdict is mistake." },
  mistakeExplanation: { ...nullableStringSchema, description: "Internal: exactly what went wrong. Null without a mistake." },
  annotationRef: { ...nullableStringSchema, description: "The Region your note should point at. Null only if there are none." },
  linkedTopicId: { ...nullableStringSchema, description: "The id of the listed Topic the mistake traces to, else null." },
  misconception: { ...nullableStringSchema, description: "Internal: the wrong belief behind the mistake, else null." },
  finalAnswerRead: {
    ...nullableStringSchema,
    description:
      "The final answer exactly as the Student wrote it in the Work, even if it is wrong. Never corrected or computed. Null if they wrote none.",
  },
});

const INTENTS: Record<CheckIntent, { asked: string; task: string }> = {
  verify: {
    asked: "Check my work",
    task: "judge whether they are on track and, if there is a mistake, find the first one.",
  },
  stuck: {
    asked: "I'm stuck",
    task: "find where they stopped, so they can be asked one guiding question about their next step.",
  },
  final_answer: {
    asked: "This is my final answer",
    task: "transcribe their final answer into finalAnswerRead, and judge the Work and find the first mistake if there is one.",
  },
};

function judgingBlocks(profile: StudentProfile, problem: Problem): string[] {
  const topics = resolvePrerequisites(profile, problem).map((topic) => {
    const known = profile.weaknesses[topic.topicId]?.items ?? [];
    const misconceptions = known.length ? ` Known misconceptions: ${known.join("; ")}` : "";
    return `- ${topic.topicId}: ${topic.name ?? "Unknown topic"}.${misconceptions}`;
  });
  return [
    `Your task now is to judge a snapshot of the Work, not to reply. The printed Problem is in gray at the top; the Student's Work, handwritten or typed, is black, and strokes over the Problem are their Markup of it. Each blue numbered tag marks a Region: a dashed blue box around nearby strokes. Refer to the Work only by Region number. A tall snapshot is split into several images, top to bottom.

Transcribe faithfully, without silently correcting anything. If what you need to judge can't be read, the verdict is "unreadable". A Markup that misreads what is given or asked is a mistake. Otherwise the verdict is "mistake" if any step is wrong, "on_track" if the Work is right so far, and "incomplete" if it is right but stops short or there is none.`,
    `## Problem

${problem.questionContent}

Correct answer (for judging only, never reveal it): ${problem.correctAnswer}

## Topics on this Problem

${topics.join("\n") || "- (none)"}`,
  ];
}

const stringOrNull = (value: unknown) => value === null || typeof value === "string";
const strings = (value: unknown) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** The judgment, or null if the model's output doesn't have its shape. */
function parseJudgment(value: unknown, problem: Problem): CheckJudgment | null {
  const judgment = value as CheckJudgment | null;
  const ok =
    !!judgment &&
    VERDICTS.includes(judgment.verdict) &&
    Array.isArray(judgment.transcription) &&
    judgment.transcription.every(
      (entry) => typeof entry?.ref === "string" && typeof entry.reads === "string",
    ) &&
    strings(judgment.mistakeRefs) &&
    [
      judgment.understanding,
      judgment.mistakeExplanation,
      judgment.annotationRef,
      judgment.linkedTopicId,
      judgment.misconception,
      judgment.finalAnswerRead,
    ].every(stringOrNull);
  if (!ok) return null;
  const linked = problem.tops.find((id) => id === judgment.linkedTopicId);
  return { ...judgment, linkedTopicId: linked ?? null };
}

/**
 * The strokes an Annotation points at: the Region the judgment names, else its
 * mistake's Regions, else the last Region, where the Student stopped. Item ids,
 * since Region numbers change between Checks.
 */
function anchorFor(judgment: CheckJudgment, regions: Region[]): number[] {
  const named = (ref: string | null) => {
    const number = Number(ref?.match(/\d+/)?.[0]);
    return regions.filter((region) => region.number === number);
  };
  let anchored = named(judgment.annotationRef);
  if (!anchored.length) anchored = judgment.mistakeRefs.flatMap(named);
  if (!anchored.length) anchored = regions.slice(-1);
  return [...new Set(anchored.flatMap((region) => region.itemIds))].sort((a, b) => a - b);
}

/** What the Student wrote in the mistake's Regions, or all of it if none match. */
function workAtMistake(judgment: CheckJudgment): string {
  const regionNumber = (ref: string) => ref.match(/\d+/)?.[0];
  const mistaken = new Set(judgment.mistakeRefs.map(regionNumber));
  const atMistake = judgment.transcription.filter((entry) => mistaken.has(regionNumber(entry.ref)));
  const entries = atMistake.length ? atMistake : judgment.transcription;
  return entries.map((entry) => entry.reads).join("\n");
}

/** Starts the detached pipeline for a mistake traced to a Topic, else null. */
export function recordMisconception(
  deps: { anthropic: Anthropic; supabase: SupabaseClient },
  input: {
    checkId: string;
    judgment: CheckJudgment;
    profile: StudentProfile;
    problem: Problem;
    /** The confirmed Final Answer, if that is what turned out wrong. */
    finalAnswer?: string;
  },
): Promise<void> | null {
  const { checkId, judgment, profile, problem, finalAnswer } = input;
  const { verdict, linkedTopicId, misconception } = judgment;
  if (verdict !== "mistake" || !linkedTopicId || !misconception) return null;
  return runMisconceptionPipeline(deps, {
    checkId,
    studentId: profile.student.id,
    topicId: linkedTopicId,
    topicName: profile.topicMasteryScores[linkedTopicId]?.name ?? "",
    question: problem.questionContent,
    correctAnswer: problem.correctAnswer,
    studentAnswer:
      finalAnswer === undefined
        ? workAtMistake(judgment)
        : `${workAtMistake(judgment)}\nFinal answer: ${finalAnswer}`,
    suspectedMisconception: misconception,
  });
}

/** Notes already on the Canvas, by the Regions their strokes are in now. */
function describeNotes(notes: Annotation[], regions: Region[]): string {
  const lines = notes.flatMap((note) => {
    const numbers = regions
      .filter((region) => region.itemIds.some((id) => note.anchoredItemIds.includes(id)))
      .map((region) => region.number);
    const erased = note.anchoredItemIds.length > 0 && numbers.length === 0;
    if (erased) return [];
    const where = numbers.length ? `Region ${numbers.join(", ")}` : "the Problem";
    return [`- On ${where}: ${note.note}`];
  });
  return lines.length ? `\n\nYour earlier notes on this Canvas:\n${lines.join("\n")}` : "";
}

function replyContent(
  problem: Problem,
  intent: CheckIntent,
  judgment: CheckJudgment,
): string {
  const work = judgment.transcription
    .map(
      (entry) =>
        `- Region ${entry.ref}${entry.isMarkup ? " (Markup on the Problem)" : ""}: ${entry.reads}`,
    )
    .join("\n");
  return `Problem: ${problem.questionContent}

The Student's Work:
${work || "(nothing written yet)"}

What their Markup suggests: ${judgment.understanding ?? "(no Markup)"}
The Student asked: ${INTENTS[intent].asked}
Verdict: ${judgment.verdict}
Your note points at Region: ${judgment.annotationRef ?? "(none)"}
What went wrong (private, never repeat it or the fix): ${judgment.mistakeExplanation ?? "(nothing)"}

Write the note.`;
}

const NOTE_INSTRUCTION = `Write the note that will be pinned beside one spot in the Student's Work. For "mistake", ask a question about that spot that helps them see the slip. For "on_track", say so briefly and name what they did well. For "incomplete", ask what they would do next. If they are stuck, ask one guiding question from where they stopped.`;

const practiceInstruction = (topicName: string) =>
  `Write the note that will be pinned beside one spot in the Student's Work. Their slip there seems to come from ${topicName}, which they find hard. In one short sentence point at that spot, then ask one short practice question on ${topicName} that they can answer in a few words by replying to you. Make up its numbers so they differ from the Problem's; this question is the one place you may write something the Student hasn't. Do not answer it, and do not do any step of the Problem.`;

async function judge(
  anthropic: Anthropic,
  input: {
    profile: StudentProfile;
    problem: Problem;
    intent: CheckIntent;
    regions: Region[];
    tiles: string[];
    notes: Annotation[];
  },
) {
  const { profile, problem, intent, regions, tiles, notes } = input;
  const valid = regions.map((region) => region.number).join(", ") || "(none, nothing is written)";
  const result = await createStructured(anthropic, {
    model: CHECK_MODEL,
    max_tokens: CHECK_MAX_TOKENS,
    thinking: { type: "adaptive" },
    output_config: {
      effort: CANVAS_EFFORT,
      format: { type: "json_schema", schema: CHECK_SCHEMA },
    },
    system: canvasSystem(...judgingBlocks(profile, problem)),
    messages: [
      {
        role: "user",
        content: [
          ...tiles.map((data) => ({
            type: "image" as const,
            source: { type: "base64" as const, media_type: "image/png" as const, data },
          })),
          {
            type: "text" as const,
            text: `The Student asked "${INTENTS[intent].asked}": ${INTENTS[intent].task}\n\nValid Regions: ${valid}.${describeNotes(notes, regions)}`,
          },
        ],
      },
    ],
  });
  if (!result.ok) return null;
  const judgment = parseJudgment(result.value, problem);
  return judgment && { judgment, message: result.message };
}

/** What the judgment read as the Final Answer, if it read one. */
function readFinalAnswer({ verdict, finalAnswerRead }: CheckJudgment): string | null {
  const value = finalAnswerRead?.trim();
  return verdict === "unreadable" || !value || value === "[unreadable]" ? null : value;
}

/** A Check that pins no note: the Tutor just says something. */
function messageOnly(message: string, readBack: ReadBack | null = null): CheckResult {
  return { annotation: null, readBack, reply: onlyMessage(message), misconceptionPromise: null };
}

/** Replaces or drops the read-back awaiting confirmation. */
async function replaceReadBack(
  supabase: SupabaseClient,
  sessionId: string,
  readBack: ReadBack | null,
) {
  if (!(await setReadBack(supabase, sessionId, readBack))) {
    throw new Error("Could not save the read-back");
  }
}

/**
 * Holds what was read for the Student to confirm, replacing any earlier
 * read-back. The words are fixed, so no model call is made.
 */
async function readBackResult(
  supabase: SupabaseClient,
  sessionId: string,
  checkId: string,
  judgment: CheckJudgment,
): Promise<CheckResult> {
  const value = readFinalAnswer(judgment);
  await replaceReadBack(supabase, sessionId, value ? { checkId, value } : null);
  if (value) return messageOnly(readBackQuestion(value), { checkId, value });
  return messageOnly(
    judgment.verdict === "unreadable" ? UNREADABLE_MESSAGE : NO_FINAL_ANSWER_MESSAGE,
  );
}

export type CheckResult = {
  /** The Final Answer awaiting confirmation, from a `final_answer` Check. */
  readBack: ReadBack | null;
  /** The Annotation written, or null if this Check produced none. */
  annotation: Pick<Annotation, "id" | "anchoredItemIds"> | null;
  /** The Tutor's words. Consuming it changes no state beyond saving the note. */
  reply: AsyncIterable<string>;
  /**
   * The detached Misconception pipeline, or null if it didn't fire. Never
   * awaited here and never rejects; the route hands it to `after()`.
   */
  misconceptionPromise: Promise<void> | null;
};

/**
 * Judges the Work up to `uptoSeq` and records the outcome. A refused or
 * unusable judgment records nothing, though on a `final_answer` Check it drops
 * the earlier read-back. API and database failures throw.
 */
export async function handleCheck(
  deps: { anthropic: Anthropic; supabase: SupabaseClient },
  input: {
    sessionId: string;
    profile: StudentProfile;
    problem: Problem;
    intent: CheckIntent;
    uptoSeq: number;
    /** Recomputed from the stored log, so they match the tags in `tiles`. */
    regions: Region[];
    /** The snapshot as base64 PNGs, top to bottom. */
    tiles: string[];
  },
): Promise<CheckResult> {
  const { supabase, anthropic } = deps;
  const { sessionId, profile, problem, intent, uptoSeq, regions, tiles } = input;
  const studentId = profile.student.id;

  const notes = await getAnnotations(supabase, sessionId);
  const judged = await judge(anthropic, { ...input, notes: notes ?? [] });
  if (!judged) {
    // Otherwise an answer read before this attempt would come back on reload.
    if (intent === "final_answer") await replaceReadBack(supabase, sessionId, null);
    return messageOnly(UNREADABLE_MESSAGE);
  }
  const { judgment, message } = judged;

  const checkId = crypto.randomUUID();
  const snapshotPath = `${studentId}/${sessionId}/${checkId}`;
  const expiresAt = new Date(Date.now() + RETENTION_POLICY.snapshotDays * 24 * 60 * 60 * 1000);
  const saved = await insertCheck(supabase, {
    id: checkId,
    sessionId,
    studentId,
    seq: uptoSeq,
    rendererVersion: RENDERER_VERSION,
    intent,
    judgment,
    model: message.model,
    usage: message.usage,
    snapshotPath,
    snapshotExpiresAt: expiresAt.toISOString(),
  });
  if (!saved) throw new Error("Could not save the Check");
  // After the row, so no image is ever stored without one to expire it.
  await uploadSnapshot(supabase, snapshotPath, tiles);

  if (intent === "final_answer") return readBackResult(supabase, sessionId, checkId, judgment);

  if (judgment.verdict === "unreadable") return messageOnly(UNREADABLE_MESSAGE);

  const anchoredItemIds = anchorFor(judgment, regions);
  const id = await insertAnnotation(supabase, {
    checkId,
    sessionId,
    studentId,
    anchoredItemIds,
  });
  if (!id) throw new Error("Could not save the Annotation");

  const openedGap = await settleGapAfterCheck(supabase, {
    sessionId,
    annotationId: id,
    profile,
    problem,
    judgment,
    regions,
    notes,
  });
  const reply = streamTutorText(
    anthropic,
    openedGap ? practiceInstruction(openedGap.topicName) : NOTE_INSTRUCTION,
    replyContent(problem, intent, judgment),
  );
  return {
    annotation: { id, anchoredItemIds },
    readBack: null,
    reply: saveWhenComplete(reply, (note) => setAnnotationNote(supabase, id, note)),
    misconceptionPromise: recordMisconception(deps, { checkId, judgment, profile, problem }),
  };
}
