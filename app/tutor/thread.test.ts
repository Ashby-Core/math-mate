import type Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Problem } from "@/app/types";

const m = vi.hoisted(() => ({
  getLatestJudgment: vi.fn(),
  getThreadMessages: vi.fn(),
  insertThreadMessage: vi.fn(),
}));

vi.mock("@/app/queries/checks", () => ({ getLatestJudgment: m.getLatestJudgment }));
vi.mock("@/app/queries/threads", () => ({
  getThreadMessages: m.getThreadMessages,
  insertThreadMessage: m.insertThreadMessage,
}));

import { handleThreadReply } from "./thread";

const problem = {
  id: "p1",
  questionContent: "Solve 3x + 5 = 20",
  correctAnswer: "SECRET-ANSWER",
  orderIndex: 0,
  tops: [],
} as unknown as Problem;

const judgment = (reads: string, mistakeExplanation: string | null) => ({
  transcription: [{ ref: "1", reads, isMarkup: false }],
  understanding: null,
  verdict: "mistake",
  mistakeRefs: ["1"],
  mistakeExplanation,
  annotationRef: "1",
  linkedTopicId: null,
  misconception: null,
  finalAnswerRead: null,
});

const annotation = {
  id: "a1",
  sessionId: "s1",
  note: "What happened to the 5?",
  judgment: judgment("3x = 25", "added 5 to both sides") as never,
};

/** A fake Anthropic whose stream yields `chunks`, recording each request. */
function fakeAnthropic(chunks: string[], stopReason = "end_turn") {
  const stream = vi.fn(() => ({
    async *[Symbol.asyncIterator]() {
      for (const text of chunks) {
        yield { type: "content_block_delta", delta: { type: "text_delta", text } };
      }
    },
    finalMessage: async () => ({ stop_reason: stopReason }),
  }));
  return { anthropic: { beta: { messages: { stream } } } as unknown as Anthropic, stream };
}

const drain = async (reply: AsyncIterable<string>) => {
  let text = "";
  for await (const chunk of reply) text += chunk;
  return text;
};

const send = (
  anthropic: Anthropic,
  reply: Parameters<typeof handleThreadReply>[1]["reply"] = { text: "I subtracted?" },
) =>
  handleThreadReply(
    { anthropic, supabase: {} as SupabaseClient },
    { studentId: "u1", problem, annotation, reply },
  );

beforeEach(() => {
  vi.clearAllMocks();
  m.getThreadMessages.mockResolvedValue([
    { id: "m1", annotationId: "a1", author: "student", body: "EARLIER-QUESTION" },
    { id: "m2", annotationId: "a1", author: "tutor", body: "EARLIER-ANSWER" },
  ]);
  m.getLatestJudgment.mockResolvedValue(judgment("3x = 15", "LATEST-EXPLANATION"));
  m.insertThreadMessage.mockResolvedValue("m3");
});

describe("handleThreadReply", () => {
  it("gives the reply the Problem, the latest judgment and that Annotation's Thread", async () => {
    const { anthropic, stream } = fakeAnthropic(["Which ", "operation?"]);
    const { reply } = await send(anthropic);
    expect(await drain(reply)).toBe("Which operation?");

    expect(m.getThreadMessages).toHaveBeenCalledWith({}, ["a1"]);
    const request = JSON.stringify(stream.mock.calls[0]);
    for (const part of [
      "Solve 3x + 5 = 20",
      "What happened to the 5?",
      "3x = 25",
      "3x = 15",
      "LATEST-EXPLANATION",
      "EARLIER-QUESTION",
      "EARLIER-ANSWER",
      "I subtracted?",
    ]) {
      expect(request).toContain(part);
    }
    expect(request).not.toContain("SECRET-ANSWER");
  });

  it("does not re-read the image", async () => {
    const { anthropic, stream } = fakeAnthropic(["Why?"]);
    await drain((await send(anthropic)).reply);
    expect(stream).toHaveBeenCalledTimes(1);
    const [request] = stream.mock.calls[0] as unknown as [{ messages: { content: unknown }[] }];
    expect(request.messages.map((message) => typeof message.content)).toEqual(["string"]);
  });

  it("stores the Student's message before the reply is consumed, and the Tutor's after", async () => {
    const { anthropic } = fakeAnthropic(["Which ", "operation?"]);
    const result = await send(anthropic);
    expect(result.message).toEqual({ id: "m3", author: "student", body: "I subtracted?" });
    expect(m.insertThreadMessage.mock.calls.map(([, message]) => message)).toEqual([
      { annotationId: "a1", studentId: "u1", author: "student", kind: "text", body: "I subtracted?" },
    ]);
    await drain(result.reply);
    expect(m.insertThreadMessage.mock.calls[1][1]).toEqual({
      annotationId: "a1",
      studentId: "u1",
      author: "tutor",
      kind: "tutor",
      body: "Which operation?",
    });
  });

  it("stores a Quick Reply as its id and its fixed words", async () => {
    const { anthropic } = fakeAnthropic(["Sure."]);
    await send(anthropic, { quickReplyId: "try_fixing" });
    expect(m.insertThreadMessage.mock.calls[0][1]).toMatchObject({
      kind: "try_fixing",
      body: "I'll try fixing it",
    });
  });

  it("keeps no Tutor message from a refused reply", async () => {
    const { anthropic } = fakeAnthropic(["So"], "refusal");
    const { reply } = await send(anthropic);
    await expect(drain(reply)).rejects.toThrow();
    expect(m.insertThreadMessage).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the Thread can't be read", () => m.getThreadMessages.mockResolvedValue(null)],
    ["the message can't be saved", () => m.insertThreadMessage.mockResolvedValue(null)],
  ])("fails before replying if %s", async (_, arrange) => {
    arrange();
    const { anthropic, stream } = fakeAnthropic(["Why?"]);
    await expect(send(anthropic)).rejects.toThrow();
    expect(stream).not.toHaveBeenCalled();
  });
});
