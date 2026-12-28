import Anthropic from "@anthropic-ai/sdk";

/**
 * Spread into a `beta.messages` request so that a safety-classifier decline is
 * re-run server-side on the recommended fallback model. Haiku has no
 * server-side fallback (the API rejects or ignores it), so it gets nothing.
 */
export function refusalFallbacks(model: string) {
  if (model.startsWith("claude-haiku")) return {};
  return {
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default" as const,
  };
}

export type StructuredResult =
  | {
      ok: true;
      /** The parsed JSON. Callers still validate its contents. */
      value: unknown;
      /** For the serving model and token usage. */
      message: Anthropic.Beta.BetaMessage;
    }
  | {
      ok: false;
      reason: "refusal" | "schema_enforcement_failed" | "unreadable";
    };

/**
 * Makes one structured-output call (`params.output_config.format`) and only
 * hands back output from a response that finished normally.
 *
 * A `schema_enforcement_failed` response is discarded and the request sent once
 * more; a refusal is not retried. API errors (auth, rate limit, network) are
 * thrown, not folded into the result.
 */
export async function createStructured(
  anthropic: Anthropic,
  params: Anthropic.Beta.MessageCreateParamsNonStreaming,
): Promise<StructuredResult> {
  const request = { ...params, ...refusalFallbacks(params.model) };

  let message = await anthropic.beta.messages.create(request);
  if (message.stop_reason === "schema_enforcement_failed") {
    message = await anthropic.beta.messages.create(request);
  }

  // The stop reason is checked before content: a refused or schema-failed
  // response can carry JSON that is cut short yet still parses.
  if (
    message.stop_reason === "refusal" ||
    message.stop_reason === "schema_enforcement_failed"
  ) {
    return { ok: false, reason: message.stop_reason };
  }
  if (message.stop_reason !== "end_turn") {
    return { ok: false, reason: "unreadable" };
  }

  // The last text block: a fallback or thinking block can precede the JSON.
  const text = message.content.findLast((b) => b.type === "text")?.text;
  if (!text) return { ok: false, reason: "unreadable" };
  try {
    return { ok: true, value: JSON.parse(text) as unknown, message };
  } catch {
    return { ok: false, reason: "unreadable" };
  }
}
