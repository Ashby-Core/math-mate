import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getLatestJudgment, insertCheck, uploadSnapshot, type NewCheck } from "./checks";
import { fakeSupabase } from "./testSupabase";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const check: NewCheck = {
  id: "c1",
  sessionId: "s1",
  studentId: "u1",
  seq: 4,
  rendererVersion: 1,
  intent: "verify",
  judgment: {} as NewCheck["judgment"],
  model: "m",
  usage: { input_tokens: 1 },
  snapshotPath: "u1/s1/c1",
  snapshotExpiresAt: "2026-01-31T00:00:00.000Z",
};

describe("insertCheck", () => {
  it("writes the row under its Student", async () => {
    const { client, chains } = fakeSupabase({ error: null });
    expect(await insertCheck(client, check)).toBe(true);
    expect(chains[0].insert).toHaveBeenCalledWith(
      expect.objectContaining({ id: "c1", student_id: "u1", seq: 4, snapshot_path: "u1/s1/c1" }),
    );
  });

  it("returns false on error", async () => {
    const { client } = fakeSupabase({ error: { message: "boom" } });
    expect(await insertCheck(client, check)).toBe(false);
    expect(console.error).toHaveBeenCalled();
  });
});

describe("uploadSnapshot", () => {
  const storage = (error: unknown) => {
    const upload = vi.fn(async () => ({ error }));
    const client = { storage: { from: vi.fn(() => ({ upload })) } } as unknown as SupabaseClient;
    return { client, upload };
  };

  it("uploads each tile under the folder", async () => {
    const { client, upload } = storage(null);
    expect(await uploadSnapshot(client, "u1/s1/c1", ["AAAA", "BBBB"])).toBe(true);
    expect(upload.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      "u1/s1/c1/0.png",
      "u1/s1/c1/1.png",
    ]);
  });

  it("returns false when a tile fails", async () => {
    const { client } = storage({ message: "boom" });
    expect(await uploadSnapshot(client, "u1/s1/c1", ["AAAA"])).toBe(false);
  });
});

describe("getLatestJudgment", () => {
  it("returns the Session's newest judgment", async () => {
    const { client, chains } = fakeSupabase({ data: { judgment: { verdict: "on_track" } } });
    expect(await getLatestJudgment(client, "s1")).toEqual({ verdict: "on_track" });
    expect(chains[0].eq).toHaveBeenCalledWith("session_id", "s1");
    expect(chains[0].order).toHaveBeenCalledWith("created_at", { ascending: false });
  });

  it("returns null on error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = fakeSupabase({ error: { message: "boom" } });
    expect(await getLatestJudgment(client, "s1")).toBeNull();
  });
});
