import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { encodeEvents, RENDERER_VERSION } from "@/lib/work";

const m = vi.hoisted(() => ({
  requireUserApi: vi.fn(),
  getSessionById: vi.fn(),
  getProblemById: vi.fn(),
  buildProfile: vi.fn(),
  getWorkBatches: vi.fn(),
  handleCheck: vi.fn(),
  after: vi.fn(),
}));

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: m.after,
}));

vi.mock("@/app/queries/auth", () => ({ requireUserApi: m.requireUserApi }));
vi.mock("@/app/queries/sessions", () => ({ getSessionById: m.getSessionById }));
vi.mock("@/app/queries/problems", () => ({ getProblemById: m.getProblemById }));
vi.mock("@/app/queries/profile", () => ({ buildProfile: m.buildProfile }));
vi.mock("@/app/queries/workBatches", () => ({ getWorkBatches: m.getWorkBatches }));
vi.mock("@/app/tutor/anthropic", () => ({ getAnthropic: () => ({}) }));
vi.mock("@/app/tutor/check", () => ({ handleCheck: m.handleCheck }));

import { POST } from "./route";

const problem = {
  id: "p1",
  questionContent: "Solve 3x + 5 = 20",
  correctAnswer: "SECRET-ANSWER",
  orderIndex: 0,
  tops: [],
};

const stroke = (seq: number, y: number) => ({
  seq,
  t: 0,
  kind: "stroke_added" as const,
  stroke: {
    id: seq,
    width: 2,
    tool: "pen" as const,
    points: [
      { x: 10, y, t: 0, p: 0.5 },
      { x: 40, y: y + 30, t: 1, p: 0.5 },
    ],
  },
});

const body = (over = {}) => ({
  intent: "verify",
  uptoSeq: 2,
  rendererVersion: RENDERER_VERSION,
  tiles: ["iVBORw0KGgo="],
  ...over,
});

async function send(payload: unknown = body()) {
  const req = new Request("http://localhost/api/sessions/s1/check", {
    method: "POST",
    body: JSON.stringify(payload),
  }) as unknown as NextRequest;
  return POST(req, { params: Promise.resolve({ id: "s1" }) });
}

const frames = async (res: Response) =>
  (await res.text())
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

async function* reply(...chunks: string[]) {
  yield* chunks;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  m.requireUserApi.mockResolvedValue({ supabase: {}, user: { id: "u1" } });
  m.getSessionById.mockResolvedValue({
    id: "s1",
    studentId: "u1",
    problemId: "p1",
    status: "active",
  });
  m.getProblemById.mockResolvedValue({ problem, courseId: "c1" });
  m.buildProfile.mockResolvedValue({ student: { id: "u1" } });
  m.getWorkBatches.mockResolvedValue([
    {
      firstSeq: 1,
      lastSeq: 3,
      events: encodeEvents([stroke(1, 100), stroke(2, 300), stroke(3, 500)]),
    },
  ]);
  m.handleCheck.mockImplementation(async () => ({
    annotation: { id: "a1", anchoredItemIds: [2] },
    reply: reply("What about ", "this step?"),
    judgment: { mistakeExplanation: "HIDDEN", misconception: "HIDDEN" },
  }));
});

describe("POST /api/sessions/[id]/check — guards", () => {
  it.each([
    ["no user", () => m.requireUserApi.mockResolvedValue(null), 401],
    ["no session", () => m.getSessionById.mockResolvedValue(null), 404],
    [
      "someone else's session",
      () => m.getSessionById.mockResolvedValue({ studentId: "u2", status: "active" }),
      403,
    ],
    [
      "a finished session",
      () => m.getSessionById.mockResolvedValue({ studentId: "u1", status: "completed" }),
      409,
    ],
  ])("rejects %s", async (_, arrange, status) => {
    arrange();
    expect((await send()).status).toBe(status);
    expect(m.handleCheck).not.toHaveBeenCalled();
  });

  it.each([
    ["an unknown intent", { intent: "guess" }],
    ["no tiles", { tiles: [] }],
    ["a tile that isn't base64", { tiles: ["not base64!"] }],
    ["a fractional seq", { uptoSeq: 1.5 }],
    ["too many tiles", { tiles: Array(21).fill("iVBORw0KGgo=") }],
  ])("400s %s", async (_, over) => {
    expect((await send(body(over))).status).toBe(400);
    expect(m.handleCheck).not.toHaveBeenCalled();
  });

  it("rejects a snapshot from another renderer version", async () => {
    expect((await send(body({ rendererVersion: 0 }))).status).toBe(409);
    expect(m.handleCheck).not.toHaveBeenCalled();
  });

  it("rejects uptoSeq beyond what is stored", async () => {
    expect((await send(body({ uptoSeq: 4 }))).status).toBe(409);
    expect(m.handleCheck).not.toHaveBeenCalled();
  });
});

describe("POST /api/sessions/[id]/check — the Check", () => {
  it("recomputes the Regions from the stored log up to uptoSeq", async () => {
    await send();
    const [, input] = m.handleCheck.mock.calls[0];
    expect(input).toMatchObject({ sessionId: "s1", intent: "verify", uptoSeq: 2 });
    expect(input.regions.map((r: { itemIds: number[] }) => r.itemIds)).toEqual([[1], [2]]);
  });

  it("accepts the many tiles of a very long Canvas", async () => {
    expect((await send(body({ tiles: Array(20).fill("iVBORw0KGgo=") }))).status).toBe(200);
  });

  it("streams meta, tokens, then done", async () => {
    const res = await send();
    expect(res.headers.get("Content-Type")).toBe("application/x-ndjson");
    expect(await frames(res)).toEqual([
      {
        type: "meta",
        annotationId: "a1",
        anchoredItemIds: [2],
        status: "active",
        readBack: null,
      },
      { type: "token", text: "What about " },
      { type: "token", text: "this step?" },
      { type: "done" },
    ]);
  });

  it("sends the read-back of a Final Answer in meta", async () => {
    m.handleCheck.mockResolvedValue({
      annotation: null,
      readBack: "x = 7",
      reply: reply("I read your answer as x = 7, is that right?"),
    });
    const all = await frames(await send(body({ intent: "final_answer" })));
    expect(all[0]).toMatchObject({ annotationId: null, readBack: "x = 7", status: "active" });
    expect(m.handleCheck.mock.calls[0][1]).toMatchObject({ intent: "final_answer" });
  });

  it("keeps the answer and the judgment off the wire", async () => {
    const wire = await (await send()).text();
    expect(wire).not.toContain("SECRET-ANSWER");
    expect(wire).not.toContain("HIDDEN");
  });

  it("reports a mid-stream failure as an error frame", async () => {
    m.handleCheck.mockResolvedValue({
      annotation: null,
      reply: (async function* () {
        yield "So";
        throw new Error("SECRET-ANSWER leaked in an error");
      })(),
    });
    const all = await frames(await send());
    expect(all.map((f) => f.type)).toEqual(["meta", "token", "error"]);
    expect(all.at(-1).message).toBe("Reply stream failed");
  });

  it("keeps the request alive for the detached Misconception pipeline", async () => {
    const misconceptionPromise = Promise.resolve();
    m.handleCheck.mockResolvedValue({ annotation: null, reply: reply(), misconceptionPromise });
    await send();
    expect(m.after).toHaveBeenCalledTimes(1);
    expect(m.after.mock.calls[0][0]()).toBe(misconceptionPromise);
  });

  it("500s when the Check fails before streaming", async () => {
    m.handleCheck.mockRejectedValue(new Error("boom"));
    expect((await send()).status).toBe(500);
  });
});
