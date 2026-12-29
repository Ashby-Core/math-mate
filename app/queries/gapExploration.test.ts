import { describe, expect, it, vi } from "vitest";
import { getGapExploration, saveGapExploration, type GapExploration } from "./gapExploration";
import { fakeSupabase } from "./testSupabase";

const state: GapExploration = { exploring: null, countedTopicIds: [] };
const next: GapExploration = { exploring: null, countedTopicIds: ["t1"] };

describe("getGapExploration", () => {
  it("returns the Session's Gap state", async () => {
    const { client, chains } = fakeSupabase({ data: { gap_exploration: next } });
    expect(await getGapExploration(client, "s1")).toEqual(next);
    expect(chains[0].eq).toHaveBeenCalledWith("id", "s1");
  });

  it.each([
    ["on error", { error: { message: "boom" } }],
    ["with no such Session", { data: null }],
  ])("returns null %s", async (_, result) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await getGapExploration(fakeSupabase(result).client, "s1")).toBeNull();
  });
});

describe("saveGapExploration", () => {
  it("writes only over the state it was based on", async () => {
    const { client, chains } = fakeSupabase({ data: [{ id: "s1" }] });
    expect(await saveGapExploration(client, "s1", state, next)).toBe(true);
    expect(chains[0].update).toHaveBeenCalledWith({ gap_exploration: next });
    expect(chains[0].eq).toHaveBeenCalledWith("gap_exploration", JSON.stringify(state));
  });

  it.each([
    ["the state has since changed", { data: [] }],
    ["on error", { error: { message: "boom" } }],
  ])("returns false if %s", async (_, result) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await saveGapExploration(fakeSupabase(result).client, "s1", state, next)).toBe(false);
  });
});
