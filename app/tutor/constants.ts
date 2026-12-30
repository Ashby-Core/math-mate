// Shared constants for the tutoring brain (Milestone 2). Centralized so the
// system prompt builder (TS-1), phase state machine (TS-2), and conversation
// handler (TS-3) all agree on models and the gap threshold.

/** Sonnet model that drives the tutoring conversation. */
export const TUTOR_MODEL = "claude-sonnet-4-6";

/** Haiku model used for lightweight misconception inference (Milestone 5). */
export const MISCONCEPTION_MODEL = "claude-haiku-4-5-20251001";

/**
 * Haiku model that runs the per-turn correctness judge in the conversation
 * handler (TS-3) — a cheap structured classifier, separate from the Sonnet
 * tutor reply.
 */
export const JUDGE_MODEL = "claude-haiku-4-5";

// Canvas tutor models, separate from the chat tutor's above.

/** Vision model that judges a Check of the Student's Work. */
export const CHECK_MODEL = "claude-sonnet-5-6";

/**
 * The largest image `CHECK_MODEL` reads without scaling it down: its longest
 * side in pixels, and its size in square patches (one token each). Changing
 * these changes the snapshot, so bump `RENDERER_VERSION` with them.
 */
export const CHECK_IMAGE_LIMITS = { maxEdge: 2576, maxTokens: 4784, patch: 28 };

/** Text-only model that writes the Tutor's reply from a Check's judgment. */
export const REPLY_MODEL = "claude-sonnet-5-6";

/** Haiku model that judges typed answers: a Gap practice answer, or a Final Answer. */
export const CANVAS_JUDGE_MODEL = "claude-haiku-5-5";

/**
 * `output_config.effort` for the Canvas tutor's calls. Always set explicitly,
 * since the model's own default is higher. Low keeps a Check within a couple of
 * seconds.
 */
export const CANVAS_EFFORT = "low";

/**
 * Mastery below this value (and not `null`) marks a prerequisite topic as a
 * "gap" the tutor must probe before unlocking the problem. `null` mastery means
 * the topic is unassessed and is deliberately NOT treated as a gap.
 */
export const GAP_THRESHOLD = 0.6;

/**
 * The bar `matchWeakness` (app/queries/claude.ts) uses to decide a newly
 * classified misconception is the same one as an existing weakness row for
 * the topic, rather than a distinct one. A qualitative criterion, not a
 * numeric similarity threshold, because the match is made by a Haiku
 * classification call, not embeddings — deliberately strict (same underlying
 * error, not just the same topic) so `observed_count` stays a meaningful
 * signal instead of merging genuinely distinct misconceptions on one topic.
 */
export const WEAKNESS_MATCH_CRITERION =
  "the same underlying conceptual error, even if worded differently, not just the same general topic";

/** What a Student can ask a Check for. */
export const CHECK_INTENTS = ["verify", "stuck", "final_answer"] as const;

/** Most images one Check may send; enough for a very long Canvas. */
export const MAX_SNAPSHOT_TILES = 20;

/** The Messages API's per-image limit, in base64 characters. */
export const MAX_TILE_CHARS = 5_000_000;

/** Ceiling on a Check's judgment, thinking included; a cost guard. */
export const CHECK_MAX_TOKENS = 8000;

/** Ceiling on a practice answer's judgment, thinking included. */
export const CANVAS_JUDGE_MAX_TOKENS = 2048;

/** Ceiling on a streamed Canvas tutor message, thinking included. */
export const CANVAS_REPLY_MAX_TOKENS = 2048;

export type RetentionPolicy = {
  /** Days a Check's snapshot images are kept before the cleanup job deletes them. */
  snapshotDays: number;
  /** How long Work event logs are kept in full. */
  fullWorkLogs: "school_year";
  /** What each Session's log is reduced to after that. */
  reducedWorkLogs: "check_states_and_final_work";
};

/**
 * What Student data is kept, and for how long. No job reduces Work logs yet, so
 * only `snapshotDays` is acted on.
 */
export const RETENTION_POLICY: RetentionPolicy = {
  snapshotDays: 30,
  fullWorkLogs: "school_year",
  reducedWorkLogs: "check_states_and_final_work",
};

/**
 * The fixed replies a Student can tap in a Thread. Never generated per Problem,
 * so one can't carry part of an answer.
 */
export const QUICK_REPLIES = [
  { id: "not_sure", label: "I'm not sure" },
  { id: "explain_why", label: "Can you explain why?" },
  { id: "try_fixing", label: "I'll try fixing it" },
] as const;

/** The fixed replies to the Tutor's read-back of a Final Answer. */
export const FINAL_ANSWER_REPLIES = {
  confirm: "Yes, that's my answer",
  correct: "No, let me type it",
} as const;

export const readBackQuestion = (value: string) =>
  `I read your answer as ${value}, is that right?`;

/** Shown on a completed Session whose own wrap-up never arrived in full. */
export const WRAP_UP_FALLBACK = "That's the right answer, so this Problem is complete. Well done.";

/** Longest Final Answer a Student can type, in characters. */
export const MAX_FINAL_ANSWER_CHARS = 200;

/** Ceiling on the answer judge's verdict, thinking included. */
export const ANSWER_JUDGE_MAX_TOKENS = 1024;

/** Longest reply a Student can type in a Thread, in characters. */
export const MAX_THREAD_TEXT_CHARS = 500;

/** The one message the Tutor sends unasked when a Canvas Session opens. */
export function greetingMessage(firstName: string): string {
  const salutation = firstName ? `Hi ${firstName}!` : "Hi!";
  return `${salutation} Before you solve, you can mark up the problem (circle what's given, underline what's asked) if that helps. Ask for a Check whenever you want me to look.`;
}
