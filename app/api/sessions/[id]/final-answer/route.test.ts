import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  requireUserApi: vi.fn(),
  getSessionById: vi.fn(),
  getProblemById: vi.fn(),
  buildProfile: vi.fn(),
  handleFinalAnswer: vi.fn(),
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
vi.mock("@/app/tutor/anthropic", () => ({ getAnthropic: () => ({}) }));
vi.mock("@/app/tutor/finalAnswer", () => ({ handleFinalAnswer: m.handleFinalAnswer }));

import { POST } from "./route";

const problem = {
  id: "p1",
  questionContent: "Solve 3x + 5 = 20",
  correctAnswer: "SECRET-ANSWER",
  orderIndex: 0,
  tops: [],
};

async function send(payload: unknown = { confirm: true, checkId: "c1" }) {
  const req = new Request("http://localhost/api/sessions/s1/final-answer", {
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

const outcome = (over = {}) => ({
  status: "completed",
  readBack: null,
  reply: reply("You ", "got it."),
  misconceptionPromise: null,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  m.requireUserApi.mockResolvedValue({ supabase: {}, user: { id: "u1" } });
  m.getSessionById.mockResolvedValue({ studentId: "u1", problemId: "p1", status: "active" });
  m.getProblemById.mockResolvedValue({ problem, courseId: "c1" });
  m.buildProfile.mockResolvedValue({ student: { id: "u1" } });
  m.handleFinalAnswer.mockImplementation(async () => outcome());
});

describe("POST /api/sessions/[id]/final-answer — guards", () => {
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
    expect(m.handleFinalAnswer).not.toHaveBeenCalled();
  });

  it.each([
    ["nothing", {}],
    ["an unconfirmed confirmation", { confirm: false, checkId: "c1" }],
    ["both a confirmation and a value", { confirm: true, value: "x = 1", checkId: "c1" }],
    ["a blank value", { value: "  ", checkId: "c1" }],
    ["an overlong value", { value: "1".repeat(201), checkId: "c1" }],
    ["a confirmation of no particular read-back", { confirm: true }],
    ["a value for no particular read-back", { value: "x = 1" }],
  ])("400s %s", async (_, payload) => {
    expect((await send(payload)).status).toBe(400);
    expect(m.handleFinalAnswer).not.toHaveBeenCalled();
  });

  it("409s when no read-back is awaiting confirmation", async () => {
    m.handleFinalAnswer.mockResolvedValue(null);
    expect((await send()).status).toBe(409);
  });
});

describe("POST /api/sessions/[id]/final-answer — the answer", () => {
  it.each([
    ["a confirmation", { confirm: true, checkId: "c1" }, null],
    ["a typed value", { value: " x = 1 ", checkId: "c1" }, "x = 1"],
  ])("passes on %s", async (_, payload, typed) => {
    await send(payload);
    expect(m.handleFinalAnswer.mock.calls[0][1]).toMatchObject({ sessionId: "s1", checkId: "c1", typed });
  });

  it("streams meta, tokens, then done", async () => {
    const res = await send();
    expect(res.headers.get("Content-Type")).toBe("application/x-ndjson");
    expect(await frames(res)).toEqual([
      { type: "meta", status: "completed", readBack: null },
      { type: "token", text: "You " },
      { type: "token", text: "got it." },
      { type: "done" },
    ]);
  });

  it("keeps the answer off the wire after a wrong one", async () => {
    m.handleFinalAnswer.mockResolvedValue(
      outcome({ status: "active", judgment: { mistakeExplanation: "HIDDEN" } }),
    );
    const wire = await (await send({ value: "x = 1", checkId: "c1" })).text();
    expect(wire).not.toContain("SECRET-ANSWER");
    expect(wire).not.toContain("HIDDEN");
  });

  it("reports a mid-stream failure as an error frame", async () => {
    m.handleFinalAnswer.mockResolvedValue(
      outcome({
        reply: (async function* () {
          yield "So";
          throw new Error("SECRET-ANSWER leaked in an error");
        })(),
      }),
    );
    const all = await frames(await send());
    expect(all.map((f) => f.type)).toEqual(["meta", "token", "error"]);
    expect(all.at(-1).message).toBe("Reply stream failed");
  });

  it("keeps the request alive for the detached Misconception pipeline", async () => {
    const misconceptionPromise = Promise.resolve();
    m.handleFinalAnswer.mockResolvedValue(outcome({ status: "active", misconceptionPromise }));
    await send();
    expect(m.after.mock.calls[0][0]()).toBe(misconceptionPromise);
  });

  it("500s when it fails before streaming", async () => {
    m.handleFinalAnswer.mockRejectedValue(new Error("boom"));
    expect((await send()).status).toBe(500);
  });
});
