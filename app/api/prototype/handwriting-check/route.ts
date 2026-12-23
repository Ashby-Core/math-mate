// PROTOTYPE — throwaway, dev-only. One Claude vision call per Check for the
// handwriting prototype (app/prototype/handwriting). Returns a structured
// reading + judgment so the prototype can measure accuracy. In production this
// would be split into a structured judgment call and a streamed reply (ADR 0001);
// here a single call is enough to answer "does it read the handwriting".

import Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const nullableString = { anyOf: [{ type: "string" }, { type: "null" }] };
const nullableBool = { anyOf: [{ type: "boolean" }, { type: "null" }] };

const CHECK_SCHEMA = {
  type: "object",
  properties: {
    transcription: {
      type: "array",
      description:
        "One entry per referenced mark (Region number or grid cell) that contains handwriting, in reading order.",
      items: {
        type: "object",
        properties: {
          ref: { type: "string", description: "Region number (e.g. \"4\") or grid cell (e.g. \"C3\")." },
          reads: { type: "string", description: "What the handwriting there says, as plain math text." },
          isMarkup: {
            type: "boolean",
            description: "true if this is the student marking up the printed problem (circle/underline) rather than Work.",
          },
        },
        required: ["ref", "reads", "isMarkup"],
        additionalProperties: false,
      },
    },
    understanding: {
      ...nullableString,
      description:
        "If the student marked up the problem: what the markup suggests they think is given and what is asked. null if no markup.",
    },
    verdict: { type: "string", enum: ["on_track", "mistake", "incomplete", "unreadable"] },
    mistakeRefs: {
      type: "array",
      items: { type: "string" },
      description: "Refs where the first mistake is. Empty unless verdict is mistake.",
    },
    mistakeExplanation: {
      ...nullableString,
      description: "Internal, for the teacher/debugging: what exactly went wrong. null if no mistake.",
    },
    annotation: {
      anyOf: [
        {
          type: "object",
          properties: {
            ref: { type: "string" },
            message: {
              type: "string",
              description:
                "Student-facing note, 1–2 short sentences, usually a question about that spot. Never reveal the answer.",
            },
            suggestedReplies: { type: "array", items: { type: "string" } },
          },
          required: ["ref", "message", "suggestedReplies"],
          additionalProperties: false,
        },
        { type: "null" },
      ],
    },
    finalAnswerRead: {
      ...nullableString,
      description: "The final answer as read from the Work, if the student has written one. null otherwise.",
    },
    finalAnswerCorrect: nullableBool,
  },
  required: [
    "transcription",
    "understanding",
    "verdict",
    "mistakeRefs",
    "mistakeExplanation",
    "annotation",
    "finalAnswerRead",
    "finalAnswerCorrect",
  ],
  additionalProperties: false,
} as const;

type CheckBody = {
  model: string;
  effort: "low" | "medium" | "high";
  variant: "regions" | "grid";
  intent: "verify" | "stuck" | "final";
  problemText: string;
  correctAnswer: string;
  imageBase64: string; // PNG, no data: prefix
  refs: string[];
};

function systemPrompt(b: CheckBody): string {
  const marks =
    b.variant === "regions"
      ? `Blue numbered tags mark Regions: each tag sits at the top-left corner of a dashed blue box around a group of nearby strokes. Refer to work ONLY by Region number. Valid Regions: ${b.refs.join(", ") || "(none)"}.`
      : `A faint red grid is drawn over the canvas; columns are lettered A, B, C… left to right and rows numbered 1, 2, 3… top to bottom, labels in each cell's top-left corner. Refer to work ONLY by grid cell (e.g. "C4"). Cells containing ink: ${b.refs.join(", ") || "(none)"}.`;
  const intent = {
    verify: "The student pressed \"Check my work\": tell them whether they are on track; if there is a mistake, point at the FIRST one.",
    stuck: "The student pressed \"I'm stuck\": find where they are and ask one guiding question about the next step, anchored where they stopped.",
    final: "The student says they have a final answer: read the final answer from the Work so it can be read back to them, and judge it.",
  }[b.intent];
  return `You are the tutor in a math tutoring app. You are looking at a snapshot of a student's handwritten canvas.

The problem is printed in gray at the top of the canvas. The student's handwriting is in black; strokes over the printed problem are the student's markup of it (circling/underlining).
${marks}

${intent}

Rules:
- Transcribe faithfully what is written, including mistakes — do not silently correct the student's work.
- If something is genuinely unreadable, say so in "reads" (e.g. "[unreadable]") rather than guessing.
- Never reveal the final answer or do the next step for the student in the annotation.
- The correct final answer (for judging only, never reveal): ${b.correctAnswer}`;
}

export async function POST(request: Request) {
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  const b = (await request.json()) as CheckBody;
  const client = new Anthropic();
  const started = Date.now();
  try {
    const response = await client.messages.create({
      model: b.model,
      max_tokens: 16000,
      thinking: { type: "adaptive" },
      output_config: {
        effort: b.effort,
        format: { type: "json_schema", schema: CHECK_SCHEMA },
      },
      system: systemPrompt(b),
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/png", data: b.imageBase64 } },
            { type: "text", text: `Problem: ${b.problemText}\n\nRespond in the required structured format.` },
          ],
        },
      ],
    });
    const latencyMs = Date.now() - started;
    if (response.stop_reason !== "end_turn") {
      return NextResponse.json(
        { error: `no usable output (stop_reason: ${response.stop_reason})`, latencyMs },
        { status: 502 },
      );
    }
    const text = response.content.find((c) => c.type === "text");
    if (!text || text.type !== "text") {
      return NextResponse.json({ error: "no text block", latencyMs }, { status: 502 });
    }
    return NextResponse.json({
      result: JSON.parse(text.text),
      latencyMs,
      usage: response.usage,
    });
  } catch (error) {
    const message =
      error instanceof Anthropic.APIError ? `API error ${error.status}: ${error.message}` : String(error);
    return NextResponse.json({ error: message, latencyMs: Date.now() - started }, { status: 500 });
  }
}
