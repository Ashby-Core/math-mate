import { describe, expect, it, vi } from "vitest";
import Anthropic from "@anthropic-ai/sdk";
import { createStructured } from "./structuredCall";

type Reply = { stop_reason: string; content: unknown[] };

const reply = (stop_reason: string, text?: string): Reply => ({
  stop_reason,
  content: text === undefined ? [] : [{ type: "text", text }],
});

/** Fake client that serves `replies` in order. */
function makeAnthropic(...replies: Reply[]) {
  const create = vi.fn(async () => replies.shift()!);
  return {
    anthropic: { beta: { messages: { create } } } as unknown as Anthropic,
    create,
  };
}

const PARAMS = {
  model: "claude-sonnet-5-6",
  max_tokens: 1024,
  messages: [{ role: "user" as const, content: "check this" }],
  output_config: {
    format: { type: "json_schema" as const, schema: { type: "object" } },
  },
};

describe("createStructured", () => {
  it("returns the parsed output and opts into server-side refusal fallbacks", async () => {
    const { anthropic, create } = makeAnthropic(
      reply("end_turn", '{"verdict":"on_track"}'),
    );

    const result = await createStructured(anthropic, PARAMS);

    expect(result).toMatchObject({ ok: true, value: { verdict: "on_track" } });
    expect(create).toHaveBeenCalledWith({
      ...PARAMS,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
  });

  it("discards a schema_enforcement_failed response and retries once", async () => {
    const { anthropic, create } = makeAnthropic(
      // Cut-off JSON that happens to parse must still be thrown away.
      reply("schema_enforcement_failed", '{"verdict":"mistake"}'),
      reply("end_turn", '{"verdict":"on_track"}'),
    );

    const result = await createStructured(anthropic, PARAMS);

    expect(result).toMatchObject({ ok: true, value: { verdict: "on_track" } });
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("gives up after a second schema_enforcement_failed", async () => {
    const { anthropic, create } = makeAnthropic(
      reply("schema_enforcement_failed", "{}"),
      reply("schema_enforcement_failed", "{}"),
    );

    const result = await createStructured(anthropic, PARAMS);

    expect(result).toEqual({ ok: false, reason: "schema_enforcement_failed" });
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("reports a refusal without reading its content or retrying", async () => {
    const { anthropic, create } = makeAnthropic(
      reply("refusal", '{"verdict":"mistake"}'),
    );

    const result = await createStructured(anthropic, PARAMS);

    expect(result).toEqual({ ok: false, reason: "refusal" });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["truncated by max_tokens", reply("max_tokens", '{"verdict":"on_track"}')],
    ["no text block", reply("end_turn")],
    ["malformed JSON", reply("end_turn", "not json")],
  ])("reports an unreadable response: %s", async (_label, response) => {
    const { anthropic } = makeAnthropic(response);

    const result = await createStructured(anthropic, PARAMS);

    expect(result).toEqual({ ok: false, reason: "unreadable" });
  });

  it("sends no fallbacks for Haiku, which has none server-side", async () => {
    const { anthropic, create } = makeAnthropic(reply("end_turn", "{}"));
    const params = { ...PARAMS, model: "claude-haiku-5-5" };

    await createStructured(anthropic, params);

    expect(create).toHaveBeenCalledWith(params);
  });
});
