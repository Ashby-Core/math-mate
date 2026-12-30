import { beforeEach, describe, expect, it, vi } from "vitest";
import { WRAP_UP_FALLBACK } from "@/app/tutor/constants";
import {
  claimFirstAttempt,
  getFinalAnswerState,
  setReadBack,
  settleFinalAnswer,
} from "./finalAnswers";
import { fakeSupabase } from "./testSupabase";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const failed = { data: null, error: { message: "boom" } };

describe("getFinalAnswerState", () => {
  it("returns the read-back, the judged flag and the wrap-up", async () => {
    const readBack = { checkId: "c1", value: "x = 7" };
    const { client } = fakeSupabase({
      data: {
        final_answer_read_back: readBack,
        final_answer_judged: true,
        completion_summary: "Done.",
      },
    });
    expect(await getFinalAnswerState(client, "s1")).toEqual({
      readBack,
      judged: true,
      wrapUp: "Done.",
    });
  });

  it("returns null on error", async () => {
    expect(await getFinalAnswerState(fakeSupabase(failed).client, "s1")).toBeNull();
  });
});

describe("setReadBack", () => {
  it("writes to an active Session only", async () => {
    const { client, chains } = fakeSupabase({ error: null });
    expect(await setReadBack(client, "s1", null)).toBe(true);
    expect(chains[0].update).toHaveBeenCalledWith(
      expect.objectContaining({ final_answer_read_back: null }),
    );
    expect(chains[0].eq).toHaveBeenCalledWith("status", "active");
  });

  it("returns false on error", async () => {
    expect(await setReadBack(fakeSupabase(failed).client, "s1", null)).toBe(false);
  });
});

describe("settleFinalAnswer", () => {
  it("completes the Session for a correct answer, only while that read-back is pending", async () => {
    const { client, chains } = fakeSupabase({ data: [{ id: "s1" }] });
    expect(await settleFinalAnswer(client, "s1", { checkId: "c1", correct: true })).toBe(true);
    expect(chains[0].update).toHaveBeenCalledWith(
      expect.objectContaining({
        final_answer_read_back: null,
        final_answer_judged: true,
        status: "completed",
      }),
    );
    expect(chains[0].eq).toHaveBeenCalledWith("final_answer_read_back->>checkId", "c1");
  });

  it("stores a fallback wrap-up in the same write that completes the Session", async () => {
    const { client, chains } = fakeSupabase({ data: [{ id: "s1" }] });
    await settleFinalAnswer(client, "s1", { checkId: "c1", correct: true });
    expect(chains[0].update).toHaveBeenCalledWith(
      expect.objectContaining({ status: "completed", completion_summary: WRAP_UP_FALLBACK }),
    );
  });

  it("leaves the status alone for a wrong answer", async () => {
    const { client, chains } = fakeSupabase({ data: [{ id: "s1" }] });
    await settleFinalAnswer(client, "s1", { checkId: "c1", correct: false });
    expect(chains[0].update.mock.calls[0][0]).not.toHaveProperty("status");
    expect(chains[0].update.mock.calls[0][0]).not.toHaveProperty("completion_summary");
  });

  it.each([
    ["false when nothing matched", { data: [] }, false],
    ["null on error", failed, null],
  ])("returns %s", async (_, result, expected) => {
    const { client } = fakeSupabase(result);
    expect(await settleFinalAnswer(client, "s1", { checkId: "c1", correct: true })).toBe(expected);
  });
});

describe("claimFirstAttempt", () => {
  it.each([
    ["true to the first caller", { data: [{ id: "s1" }] }, true],
    ["false once claimed", { data: [] }, false],
    ["null on error", failed, null],
  ])("returns %s", async (_, result, expected) => {
    expect(await claimFirstAttempt(fakeSupabase(result).client, "s1")).toBe(expected);
  });
});
