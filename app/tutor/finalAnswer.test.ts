import { beforeEach, describe, expect, it, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Problem, StudentProfile } from "@/app/types";
import { getJudgment } from "@/app/queries/checks";
import { classifyMisconception, matchWeakness } from "@/app/queries/claude";
import {
  claimFirstAttempt,
  getFinalAnswerState,
  settleFinalAnswer,
} from "@/app/queries/finalAnswers";
import { updateMasteryCounts } from "@/app/queries/masteries";
import { setCompletionSummary } from "@/app/queries/sessions";
import { getWeaknessesForTopic, insertWeakness } from "@/app/queries/weaknesses";
import type { CheckJudgment } from "./check";
import { handleFinalAnswer, STALE_READ_BACK_MESSAGE, UNJUDGED_MESSAGE } from "./finalAnswer";

vi.mock("@/app/queries/annotations", () => ({
  getAnnotations: vi.fn(),
  insertAnnotation: vi.fn(),
  setAnnotationNote: vi.fn(),
}));
vi.mock("@/app/queries/checks", () => ({
  getJudgment: vi.fn(),
  insertCheck: vi.fn(),
  uploadSnapshot: vi.fn(),
}));
vi.mock("@/app/queries/claude", () => ({ classifyMisconception: vi.fn(), matchWeakness: vi.fn() }));
vi.mock("@/app/queries/finalAnswers", () => ({
  claimFirstAttempt: vi.fn(),
  getFinalAnswerState: vi.fn(),
  setReadBack: vi.fn(),
  settleFinalAnswer: vi.fn(),
}));
vi.mock("@/app/queries/masteries", () => ({ updateMasteryCounts: vi.fn() }));
vi.mock("@/app/queries/sessions", () => ({ setCompletionSummary: vi.fn() }));
vi.mock("@/app/queries/weaknesses", () => ({
  getWeaknessesForTopic: vi.fn(),
  incrementWeakness: vi.fn(),
  insertWeakness: vi.fn(),
}));

const problem = {
  id: "p1",
  questionContent: "Solve 3x + 5 = 20",
  correctAnswer: "SECRET-ANSWER",
  orderIndex: 0,
  tops: ["t1", "t2", "t1"],
} as unknown as Problem;

const profile: StudentProfile = {
  courseName: "Algebra",
  student: { id: "u1", firstName: "Ada" },
  topicMasteryScores: { t1: { name: "Linear equations", mastery: 0.4 } },
  weaknesses: {},
};

const judgment: CheckJudgment = {
  transcription: [{ ref: "1", reads: "3x = 25", isMarkup: false }],
  understanding: null,
  verdict: "mistake",
  mistakeRefs: ["1"],
  mistakeExplanation: "added 5",
  annotationRef: "1",
  linkedTopicId: "t1",
  misconception: "moves terms without changing sign",
  finalAnswerRead: "x = 7",
};

/** `judged` is the answer judge's verdict; a string is a stop reason instead. */
function makeDeps(judged: boolean | string = true) {
  const create = vi.fn<(params: unknown) => Promise<object>>(async () => ({
    stop_reason: typeof judged === "string" ? judged : "end_turn",
    content: [{ type: "text", text: JSON.stringify({ correct: judged }) }],
  }));
  const stream = vi.fn<(params: unknown) => object>(() => ({
    async *[Symbol.asyncIterator]() {
      for (const text of ["Nice ", "work."]) {
        yield { type: "content_block_delta", delta: { type: "text_delta", text } };
      }
    },
    finalMessage: async () => ({ stop_reason: "end_turn" }),
  }));
  const anthropic = { beta: { messages: { create, stream } } } as unknown as Anthropic;
  return { deps: { anthropic, supabase: {} as SupabaseClient }, create, stream };
}

const confirm = (
  deps: ReturnType<typeof makeDeps>["deps"],
  typed: string | null = null,
  checkId = "c1",
) => handleFinalAnswer(deps, { sessionId: "s1", profile, problem, checkId, typed });

async function read(reply: AsyncIterable<string>) {
  let text = "";
  for await (const chunk of reply) text += chunk;
  return text;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getFinalAnswerState).mockResolvedValue({
    readBack: { checkId: "c1", value: "x = 7" },
    judged: false,
    wrapUp: null,
  });
  vi.mocked(getJudgment).mockResolvedValue(judgment);
  vi.mocked(settleFinalAnswer).mockResolvedValue(true);
  vi.mocked(claimFirstAttempt).mockResolvedValue(true);
  vi.mocked(setCompletionSummary).mockResolvedValue(true);
  vi.mocked(classifyMisconception).mockResolvedValue("keeps the sign");
  vi.mocked(getWeaknessesForTopic).mockResolvedValue([]);
  vi.mocked(matchWeakness).mockResolvedValue("novel");
  vi.mocked(insertWeakness).mockResolvedValue({ id: "w1" } as never);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("handleFinalAnswer — what is judged", () => {
  it("judges the value as read when the Student confirms it", async () => {
    const { deps, create } = makeDeps();
    await confirm(deps);
    expect(JSON.stringify(create.mock.calls[0][0])).toContain("x = 7");
  });

  it("judges the typed value in place of a misread one", async () => {
    const { deps, create } = makeDeps();
    await confirm(deps, "x = 1");
    const sent = JSON.stringify(create.mock.calls[0][0]);
    expect(sent).toContain("x = 1");
    expect(sent).not.toContain("x = 7");
  });

  it.each([
    ["a confirmation", null],
    ["a typed value", "x = 1"],
  ])("rejects %s of a read-back that has been replaced", async (_, typed) => {
    const { deps, create } = makeDeps();
    const result = (await confirm(deps, typed, "older-check"))!;
    expect(result).toMatchObject({ status: "active", readBack: { checkId: "c1", value: "x = 7" } });
    expect(await read(result.reply)).toBe(STALE_READ_BACK_MESSAGE);
    expect(create).not.toHaveBeenCalled();
    expect(settleFinalAnswer).not.toHaveBeenCalled();
    expect(updateMasteryCounts).not.toHaveBeenCalled();
  });

  it("does nothing when no read-back is awaiting confirmation", async () => {
    vi.mocked(getFinalAnswerState).mockResolvedValue({ readBack: null, judged: false, wrapUp: null });
    const { deps, create } = makeDeps();
    expect(await confirm(deps)).toBeNull();
    expect(create).not.toHaveBeenCalled();
    expect(updateMasteryCounts).not.toHaveBeenCalled();
  });

  it.each(["refusal", "schema_enforcement_failed", "max_tokens"])(
    "writes nothing and keeps the read-back when the judge stops with %s",
    async (stopReason) => {
      const { deps } = makeDeps(stopReason);
      const result = (await confirm(deps))!;
      expect(result).toMatchObject({ status: "active", readBack: { checkId: "c1", value: "x = 7" } });
      expect(await read(result.reply)).toBe(UNJUDGED_MESSAGE);
      expect(settleFinalAnswer).not.toHaveBeenCalled();
      expect(updateMasteryCounts).not.toHaveBeenCalled();
    },
  );
});

describe("handleFinalAnswer — Mastery", () => {
  it.each([true, false])("records each Topic once on the first judged answer (correct: %s)", async (correct) => {
    const { deps } = makeDeps(correct);
    await confirm(deps);
    expect(vi.mocked(updateMasteryCounts).mock.calls.map((call) => call.slice(1))).toEqual([
      ["u1", "t1", correct],
      ["u1", "t2", correct],
    ]);
  });

  it("writes none after the first", async () => {
    vi.mocked(claimFirstAttempt).mockResolvedValue(false);
    await confirm(makeDeps().deps);
    expect(updateMasteryCounts).not.toHaveBeenCalled();
  });

  it("writes none for a read-back that was already settled elsewhere", async () => {
    vi.mocked(settleFinalAnswer).mockResolvedValue(false);
    expect(await confirm(makeDeps().deps)).toBeNull();
    expect(updateMasteryCounts).not.toHaveBeenCalled();
  });
});

describe("handleFinalAnswer — a correct answer", () => {
  it("completes the Session before the wrap-up is streamed", async () => {
    const { deps, stream } = makeDeps(true);
    const result = (await confirm(deps))!;
    expect(result).toMatchObject({ status: "completed", readBack: null, misconceptionPromise: null });
    expect(settleFinalAnswer).toHaveBeenCalledWith(deps.supabase, "s1", {
      checkId: "c1",
      correct: true,
    });
    expect(updateMasteryCounts).toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();

    expect(await read(result.reply)).toBe("Nice work.");
    expect(setCompletionSummary).toHaveBeenCalledWith(deps.supabase, "s1", "Nice work.");
  });
});

describe("handleFinalAnswer — a wrap-up that fails", () => {
  it.each(["refusal", "max_tokens"])(
    "leaves the stored fallback in place when the reply stops with %s",
    async (stopReason) => {
      const { deps, stream } = makeDeps(true);
      stream.mockReturnValue({
        async *[Symbol.asyncIterator]() {
          yield { type: "content_block_delta", delta: { type: "text_delta", text: "Ni" } };
        },
        finalMessage: async () => ({ stop_reason: stopReason }),
      });
      const result = (await confirm(deps))!;
      await expect(read(result.reply)).rejects.toThrow(stopReason);
      expect(setCompletionSummary).not.toHaveBeenCalled();
    },
  );
});

describe("handleFinalAnswer — a wrong answer", () => {
  it("leaves the Session active and never shows the reply model the answer", async () => {
    const { deps, stream } = makeDeps(false);
    const result = (await confirm(deps))!;
    expect(result).toMatchObject({ status: "active", readBack: null });
    expect(settleFinalAnswer).toHaveBeenCalledWith(deps.supabase, "s1", {
      checkId: "c1",
      correct: false,
    });
    await read(result.reply);
    expect(JSON.stringify(stream.mock.calls[0][0])).not.toContain("SECRET-ANSWER");
    expect(setCompletionSummary).not.toHaveBeenCalled();
  });

  it("records the Misconception from the reading Check, detached", async () => {
    const result = (await confirm(makeDeps(false).deps))!;
    await result.misconceptionPromise;
    expect(insertWeakness).toHaveBeenCalledWith({}, "u1", "t1", "keeps the sign", "c1");
    expect(classifyMisconception).toHaveBeenCalledWith(
      expect.objectContaining({ studentAnswer: "3x = 25\nFinal answer: x = 7" }),
      expect.anything(),
    );
  });

  it("swallows a pipeline failure", async () => {
    vi.mocked(classifyMisconception).mockRejectedValue(new Error("boom"));
    const result = (await confirm(makeDeps(false).deps))!;
    await expect(result.misconceptionPromise).resolves.toBeUndefined();
  });
});
