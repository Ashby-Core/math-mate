import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { encodeEvents, type EncodedEvent } from "@/lib/work";
import type { WorkBatch } from "@/app/queries/workBatches";

const m = vi.hoisted(() => ({
  requireUserApi: vi.fn(),
  getSessionById: vi.fn(),
  getWorkRanges: vi.fn(),
  getWorkBatches: vi.fn(),
  insertWorkBatch: vi.fn(),
}));

vi.mock("@/app/queries/auth", () => ({ requireUserApi: m.requireUserApi }));
vi.mock("@/app/queries/sessions", () => ({ getSessionById: m.getSessionById }));
vi.mock("@/app/queries/workBatches", () => ({
  getWorkRanges: m.getWorkRanges,
  getWorkBatches: m.getWorkBatches,
  insertWorkBatch: m.insertWorkBatch,
}));

import { POST } from "./route";

/** An in-memory stand-in for the batch table. */
let stored: WorkBatch[];

/** The encoded `cleared` events with seqs `first..last`. */
const events = (first: number, last: number): EncodedEvent[] =>
  encodeEvents(
    Array.from({ length: last - first + 1 }, (_, i) => ({
      seq: first + i,
      t: 0,
      kind: "cleared" as const,
    })),
  );

async function append(body: unknown) {
  const req = new Request("http://localhost/api/sessions/s1/work", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
  }) as unknown as NextRequest;
  const res = await POST(req, { params: Promise.resolve({ id: "s1" }) });
  return { status: res.status, body: await res.json() };
}

const storedSeqs = () => stored.flatMap((b) => b.events.map((e) => e[0]));

beforeEach(() => {
  vi.clearAllMocks();
  stored = [];
  m.requireUserApi.mockResolvedValue({ supabase: {}, user: { id: "u1" } });
  m.getSessionById.mockResolvedValue({ id: "s1", studentId: "u1", status: "active" });
  m.getWorkRanges.mockImplementation(async () => [...stored]);
  m.getWorkBatches.mockImplementation(async () => [...stored]);
  m.insertWorkBatch.mockImplementation(async (_supabase, batch: WorkBatch) => {
    stored.push(batch);
    return "stored";
  });
});

describe("POST /api/sessions/[id]/work — auth", () => {
  it("401s without a user", async () => {
    m.requireUserApi.mockResolvedValue(null);
    expect((await append({ events: events(1, 2) })).status).toBe(401);
    expect(stored).toEqual([]);
  });

  it("404s an unknown session", async () => {
    m.getSessionById.mockResolvedValue(null);
    expect((await append({ events: events(1, 2) })).status).toBe(404);
  });

  it("403s another Student's session and writes nothing", async () => {
    m.getSessionById.mockResolvedValue({ id: "s1", studentId: "u2", status: "active" });
    expect((await append({ events: events(1, 2) })).status).toBe(403);
    expect(stored).toEqual([]);
  });
});

describe("POST /api/sessions/[id]/work — appending", () => {
  it("stores one row per batch, for the signed-in Student", async () => {
    const res = await append({ events: events(1, 3) });
    expect(res).toEqual({ status: 200, body: { highestSeq: 3 } });
    expect(stored).toEqual([
      expect.objectContaining({ sessionId: "s1", studentId: "u1", firstSeq: 1, lastSeq: 3 }),
    ]);
  });

  it("does not duplicate a retried batch", async () => {
    await append({ events: events(1, 3) });
    expect(await append({ events: events(1, 3) })).toEqual({ status: 200, body: { highestSeq: 3 } });
    expect(storedSeqs()).toEqual([1, 2, 3]);
  });

  it("stores only the new events of a retry that has grown", async () => {
    await append({ events: events(1, 3) });
    expect((await append({ events: events(1, 5) })).body).toEqual({ highestSeq: 5 });
    expect(storedSeqs()).toEqual([1, 2, 3, 4, 5]);
  });

  it("reports the highest contiguous seq, not the highest stored", async () => {
    expect((await append({ events: events(4, 6) })).body).toEqual({ highestSeq: 0 });
    expect((await append({ events: events(1, 3) })).body).toEqual({ highestSeq: 6 });
  });

  it("409s different events under seqs already taken, keeping the first", async () => {
    await append({ events: events(1, 2) });
    const res = await append({ events: [[2, 9, "e", [1]]] });
    expect(res).toMatchObject({ status: 409, body: { code: "conflict" } });
    expect(stored).toHaveLength(1);
  });

  it("recovers when a concurrent request stores the range first", async () => {
    m.insertWorkBatch.mockImplementationOnce(async (_supabase, batch: WorkBatch) => {
      stored.push(batch);
      return "overlap";
    });
    expect(await append({ events: events(1, 2) })).toEqual({ status: 200, body: { highestSeq: 2 } });
    expect(storedSeqs()).toEqual([1, 2]);
  });

  it("acknowledges a retry but takes no new Work once the session is over", async () => {
    await append({ events: events(1, 2) });
    m.getSessionById.mockResolvedValue({ id: "s1", studentId: "u1", status: "completed" });
    expect((await append({ events: events(1, 2) })).status).toBe(200);
    expect(await append({ events: events(3, 3) })).toMatchObject({
      status: 409,
      body: { code: "inactive" },
    });
    expect(storedSeqs()).toEqual([1, 2]);
  });

  it.each([
    ["invalid JSON", "{"],
    ["no events", { events: [] }],
    ["a malformed event", { events: [[1, 0, "x"]] }],
    ["a hole inside the batch", { events: [...events(1, 1), ...events(3, 3)] }],
  ])("400s %s", async (_name, body) => {
    expect((await append(body)).status).toBe(400);
    expect(stored).toEqual([]);
  });

  it.each(["getWorkRanges", "insertWorkBatch"] as const)("500s when %s fails", async (query) => {
    m[query].mockResolvedValue(null);
    expect((await append({ events: events(1, 2) })).status).toBe(500);
  });
});
