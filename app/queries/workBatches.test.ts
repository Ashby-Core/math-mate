import { beforeEach, describe, expect, it, vi } from "vitest";
import { getWorkBatches, getWorkRanges, insertWorkBatch } from "./workBatches";
import { fakeSupabase } from "./testSupabase";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const row = (first: number, last: number) => ({
  first_seq: first,
  last_seq: last,
  events: [[first, 0, "c"]],
});

describe("getWorkRanges", () => {
  it("maps the session's stored ranges", async () => {
    const { client, chains } = fakeSupabase({ data: [row(1, 4), row(5, 9)] });
    expect(await getWorkRanges(client, "s1")).toEqual([
      { firstSeq: 1, lastSeq: 4 },
      { firstSeq: 5, lastSeq: 9 },
    ]);
    expect(chains[0].eq).toHaveBeenCalledWith("session_id", "s1");
  });

  it("returns null on error, so a failed read is never mistaken for no Work", async () => {
    const { client } = fakeSupabase({ error: { message: "boom" } });
    expect(await getWorkRanges(client, "s1")).toBeNull();
    expect(console.error).toHaveBeenCalled();
  });
});

describe("getWorkBatches", () => {
  it("reads past the response row cap", async () => {
    const full = Array.from({ length: 1000 }, (_, i) => row(i + 1, i + 1));
    const { client, chains } = fakeSupabase({ data: full }, { data: [row(1001, 1002)] });
    const batches = await getWorkBatches(client, "s1");
    expect(batches).toHaveLength(1001);
    expect(batches!.at(-1)).toEqual({ firstSeq: 1001, lastSeq: 1002, events: [[1001, 0, "c"]] });
    expect(chains[1].range).toHaveBeenCalledWith(1000, 1999);
  });

  it("returns null on error", async () => {
    const { client } = fakeSupabase({ error: { message: "boom" } });
    expect(await getWorkBatches(client, "s1")).toBeNull();
  });
});

describe("insertWorkBatch", () => {
  const batch = {
    sessionId: "s1",
    studentId: "u1",
    firstSeq: 1,
    lastSeq: 2,
    events: [
      [1, 0, "c"],
      [2, 0, "c"],
    ],
  };

  it("inserts one row for the batch", async () => {
    const { client, chains } = fakeSupabase({ error: null });
    expect(await insertWorkBatch(client, batch)).toBe("stored");
    expect(chains[0].insert).toHaveBeenCalledWith({
      session_id: "s1",
      student_id: "u1",
      first_seq: 1,
      last_seq: 2,
      events: batch.events,
    });
  });

  it("reports an already-stored range as an overlap", async () => {
    const { client } = fakeSupabase({ error: { code: "23P01", message: "conflicting key" } });
    expect(await insertWorkBatch(client, batch)).toBe("overlap");
  });

  it("returns null on any other error", async () => {
    const { client } = fakeSupabase({ error: { code: "42501", message: "rls" } });
    expect(await insertWorkBatch(client, batch)).toBeNull();
  });
});
