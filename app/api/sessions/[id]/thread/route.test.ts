import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  requireUserApi: vi.fn(),
  getSessionById: vi.fn(),
  getProblemById: vi.fn(),
  getThreadAnnotation: vi.fn(),
  handleThreadReply: vi.fn(),
}));

vi.mock("@/app/queries/auth", () => ({ requireUserApi: m.requireUserApi }));
vi.mock("@/app/queries/sessions", () => ({ getSessionById: m.getSessionById }));
vi.mock("@/app/queries/problems", () => ({ getProblemById: m.getProblemById }));
vi.mock("@/app/queries/annotations", () => ({ getThreadAnnotation: m.getThreadAnnotation }));
vi.mock("@/app/tutor/anthropic", () => ({ getAnthropic: () => ({}) }));
vi.mock("@/app/tutor/thread", () => ({ handleThreadReply: m.handleThreadReply }));

import { POST } from "./route";

const problem = {
  id: "p1",
  questionContent: "Solve 3x + 5 = 20",
  correctAnswer: "SECRET-ANSWER",
  orderIndex: 0,
  tops: [],
};

async function send(payload: unknown = { annotationId: "a1", text: "  I subtracted?  " }) {
  const req = new Request("http://localhost/api/sessions/s1/thread", {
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

const message = { id: "m1", author: "student", body: "I subtracted?" };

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
  m.getThreadAnnotation.mockResolvedValue({
    id: "a1",
    sessionId: "s1",
    note: "Why?",
    judgment: { mistakeExplanation: "HIDDEN", misconception: "HIDDEN" },
  });
  m.handleThreadReply.mockImplementation(async () => ({
    message,
    reply: reply("Which ", "operation?"),
  }));
});

describe("POST /api/sessions/[id]/thread — guards", () => {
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
    ["an unknown Annotation", () => m.getThreadAnnotation.mockResolvedValue(null), 404],
    [
      "another session's Annotation",
      () => m.getThreadAnnotation.mockResolvedValue({ id: "a1", sessionId: "s2" }),
      404,
    ],
  ])("rejects %s", async (_, arrange, status) => {
    arrange();
    expect((await send()).status).toBe(status);
    expect(m.handleThreadReply).not.toHaveBeenCalled();
  });

  it.each([
    ["no Annotation", { text: "hi" }],
    ["no reply", { annotationId: "a1" }],
    ["an unknown Quick Reply id", { annotationId: "a1", quickReplyId: "x = 5" }],
    ["both a Quick Reply and text", { annotationId: "a1", quickReplyId: "not_sure", text: "hi" }],
    ["blank text", { annotationId: "a1", text: "   " }],
    ["overly long text", { annotationId: "a1", text: "a".repeat(501) }],
  ])("400s %s", async (_, payload) => {
    expect((await send(payload)).status).toBe(400);
    expect(m.handleThreadReply).not.toHaveBeenCalled();
  });
});

describe("POST /api/sessions/[id]/thread — the reply", () => {
  it("passes on trimmed text", async () => {
    await send();
    expect(m.handleThreadReply.mock.calls[0][1]).toMatchObject({
      studentId: "u1",
      reply: { text: "I subtracted?" },
    });
  });

  it("passes on a known Quick Reply id", async () => {
    await send({ annotationId: "a1", quickReplyId: "explain_why" });
    expect(m.handleThreadReply.mock.calls[0][1].reply).toEqual({ quickReplyId: "explain_why" });
  });

  it("streams meta, tokens, then done", async () => {
    const res = await send();
    expect(res.headers.get("Content-Type")).toBe("application/x-ndjson");
    expect(await frames(res)).toEqual([
      { type: "meta", annotationId: "a1", message },
      { type: "token", text: "Which " },
      { type: "token", text: "operation?" },
      { type: "done" },
    ]);
  });

  it("keeps the answer and the judgment off the wire", async () => {
    const wire = await (await send()).text();
    expect(wire).not.toContain("SECRET-ANSWER");
    expect(wire).not.toContain("HIDDEN");
  });

  it("reports a mid-stream failure as an error frame", async () => {
    m.handleThreadReply.mockResolvedValue({
      message,
      reply: (async function* () {
        yield "So";
        throw new Error("boom");
      })(),
    });
    expect((await frames(await send())).map((frame) => frame.type)).toEqual([
      "meta",
      "token",
      "error",
    ]);
  });

  it("500s when the reply fails before streaming", async () => {
    m.handleThreadReply.mockRejectedValue(new Error("boom"));
    expect((await send()).status).toBe(500);
  });
});
