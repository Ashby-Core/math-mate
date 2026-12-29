import type Anthropic from "@anthropic-ai/sdk";
import { canvasSystem } from "./canvasPrompt";
import { CANVAS_EFFORT, CANVAS_REPLY_MAX_TOKENS, REPLY_MODEL } from "./constants";
import { refusalFallbacks } from "./structuredCall";

/** A reply of fixed words, for when no model writes one. */
export async function* onlyMessage(message: string) {
  yield message;
}

/** Passes the reply through, saving the whole of it once it has all arrived. */
export async function* saveWhenComplete(
  reply: AsyncIterable<string>,
  save: (text: string) => Promise<unknown>,
) {
  let text = "";
  for await (const chunk of reply) {
    text += chunk;
    yield chunk;
  }
  await save(text);
}

/**
 * Streams one Tutor message as text. The request is made when the first chunk
 * is asked for. Throws if the message is refused or cut off, since what arrived
 * can't be kept.
 */
export async function* streamTutorText(
  anthropic: Anthropic,
  instruction: string,
  content: string,
): AsyncGenerator<string> {
  const stream = anthropic.beta.messages.stream({
    model: REPLY_MODEL,
    max_tokens: CANVAS_REPLY_MAX_TOKENS,
    thinking: { type: "adaptive" },
    output_config: { effort: CANVAS_EFFORT },
    system: canvasSystem(instruction),
    messages: [{ role: "user", content }],
    ...refusalFallbacks(REPLY_MODEL),
  });

  for await (const event of stream) {
    if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
      yield event.delta.text;
    }
  }
  const { stop_reason } = await stream.finalMessage();
  if (stop_reason !== "end_turn") throw new Error(`Tutor reply ended with ${stop_reason}`);
}
