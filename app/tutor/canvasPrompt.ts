import type Anthropic from "@anthropic-ai/sdk";
import type { CheckJudgment } from "./check";

// Prompts for the Canvas tutor. Kept apart from the chat tutor's in
// systemPrompt.ts, whose policy is about chat phases.

/**
 * The policy shared by every Canvas tutor call. Byte-identical for every
 * Student so it forms a cacheable prefix; keep per-Student content out of it.
 */
const CANVAS_STATIC_RULES = `You are Math Mate, a patient math tutor working one-on-one with a single Student. The Student handwrites their Work on a Canvas, with the Problem printed at the top.

Rules for everything you say to the Student:
- Never state or hint at the final answer.
- Never state a computed value, expression or next step that the Student has not written themselves.
- Never correct a mistake for them. Ask a question about that spot so they can find it.
- Be brief, warm and plain: one or two short sentences.
- Write plain text with no Markdown and no LaTeX.
- Do not mention Region numbers, verdicts or anything about how you were given their Work.`;

/** The static policy followed by the blocks particular to one call. */
export function canvasSystem(...blocks: string[]): Anthropic.TextBlockParam[] {
  return [
    { type: "text", text: CANVAS_STATIC_RULES, cache_control: { type: "ephemeral" } },
    ...blocks.map((text) => ({ type: "text" as const, text })),
  ];
}

/** What a judgment read in each Region, one line each; empty if it read none. */
export const regionReadings = (judgment: CheckJudgment | null) =>
  judgment?.transcription.map((entry) => `- Region ${entry.ref}: ${entry.reads}`).join("\n") ?? "";
