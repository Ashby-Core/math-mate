import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  requireUserApi: vi.fn(),
  getProblemById: vi.fn(),
  isStudentEnrolled: vi.fn(),
  buildProfile: vi.fn(),
  getActiveSession: vi.fn(),
  getResumableSession: vi.fn(),
  createSession: vi.fn(),
  isProblemUnlocked: vi.fn(),
  getWorkBatches: vi.fn(),
  getAnnotations: vi.fn(),
  getThreadMessages: vi.fn(),
  getFinalAnswerState: vi.fn(),
}));

vi.mock("@/app/queries/auth", () => ({ requireUserApi: m.requireUserApi }));
vi.mock("@/app/queries/problems", () => ({ getProblemById: m.getProblemById }));
vi.mock("@/app/queries/enrollments", () => ({ isStudentEnrolled: m.isStudentEnrolled }));
vi.mock("@/app/queries/profile", () => ({ buildProfile: m.buildProfile }));
vi.mock("@/app/queries/sessions", () => ({
  getActiveSession: m.getActiveSession,
  getResumableSession: m.getResumableSession,
  createSession: m.createSession,
}));
vi.mock("@/app/tutor/problemLock", () => ({ isProblemUnlocked: m.isProblemUnlocked }));
vi.mock("@/app/queries/workBatches", () => ({ getWorkBatches: m.getWorkBatches }));

vi.mock("@/app/queries/annotations", () => ({ getAnnotations: m.getAnnotations }));
vi.mock("@/app/queries/threads", () => ({ getThreadMessages: m.getThreadMessages }));

vi.mock("@/app/queries/finalAnswers", () => ({ getFinalAnswerState: m.getFinalAnswerState }));

import { POST } from "./route";

const problem = {
  id: "p1",
  questionContent: "What is 3/4 + 1/8?",
  correctAnswer: "7/8",
  orderIndex: 0,
  tops: [],
};

async function open(body: unknown = { problemId: "p1" }) {
  const req = new Request("http://localhost/api/canvas-sessions", {
    method: "POST",
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
  const res = await POST(req);
  const text = await res.text();
  return { status: res.status, text, body: text ? JSON.parse(text) : null };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.requireUserApi.mockResolvedValue({ supabase: {}, user: { id: "u1" } });
  m.getProblemById.mockResolvedValue({ problem, courseId: "c1", assignmentId: "a1" });
  m.isStudentEnrolled.mockResolvedValue(true);
  m.isProblemUnlocked.mockResolvedValue(true);
  m.getResumableSession.mockResolvedValue(null);
  m.buildProfile.mockResolvedValue({ topicMasteryScores: {}, weaknesses: {} });
  m.createSession.mockResolvedValue({ id: "new" });
  m.getWorkBatches.mockResolvedValue([]);
  m.getAnnotations.mockResolvedValue([]);
  m.getThreadMessages.mockResolvedValue([]);
  m.getFinalAnswerState.mockResolvedValue({ readBack: null, judged: false, wrapUp: null });
});

describe("POST /api/canvas-sessions", () => {
  it("returns a read-back still awaiting confirmation, with the Check that read it", async () => {
    m.getResumableSession.mockResolvedValue({ id: "old", status: "active" });
    m.getFinalAnswerState.mockResolvedValue({
      readBack: { checkId: "check-1", value: "x = 7" },
      judged: false,
      wrapUp: null,
    });
    const res = await open();
    expect(res.body).toMatchObject({
      readBack: { checkId: "check-1", value: "x = 7" },
      wrapUp: null,
    });
  });

  it("returns a completed Session's wrap-up", async () => {
    m.getResumableSession.mockResolvedValue({ id: "old", status: "completed" });
    m.getFinalAnswerState.mockResolvedValue({ readBack: null, judged: true, wrapUp: "Done." });
    expect((await open()).body).toMatchObject({ status: "completed", wrapUp: "Done." });
  });

  it("creates a session and returns the Problem without its answer", async () => {
    const res = await open();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      sessionId: "new",
      status: "active",
      problem: { id: "p1", questionContent: "What is 3/4 + 1/8?" },
      events: [],
      annotations: [],
      readBack: null,
      wrapUp: null,
    });
    expect(res.text).not.toContain("7/8");
  });

  it("resumes a session with its stored Work in seq order", async () => {
    m.getResumableSession.mockResolvedValue({ id: "old", status: "active" });
    m.getWorkBatches.mockResolvedValue([
      { firstSeq: 1, lastSeq: 1, events: [[1, 0, "c"]] },
      { firstSeq: 2, lastSeq: 2, events: [[2, 0, "c"]] },
    ]);
    expect((await open()).body).toMatchObject({
      sessionId: "old",
      events: [
        [1, 0, "c"],
        [2, 0, "c"],
      ],
    });
    expect(m.createSession).not.toHaveBeenCalled();
  });

  it("returns the Annotations already on the Work, each with its Thread", async () => {
    const note = (id: string) => ({ id, anchoredItemIds: [1], note: "Why?" });
    const message = { id: "m1", author: "student", body: "I'm not sure" };
    m.getAnnotations.mockResolvedValue([note("a1"), note("a2")]);
    m.getThreadMessages.mockResolvedValue([{ ...message, annotationId: "a2" }]);
    expect((await open()).body.annotations).toEqual([
      { ...note("a1"), thread: [] },
      { ...note("a2"), thread: [message] },
    ]);
    expect(m.getThreadMessages).toHaveBeenCalledWith({}, ["a1", "a2"]);
  });

  it("resumes the winner of a concurrent create", async () => {
    m.createSession.mockResolvedValue({ conflict: true });
    m.getActiveSession.mockResolvedValue({ id: "winner", status: "active" });
    expect((await open()).body.sessionId).toBe("winner");
  });

  it("errors rather than presenting an empty Canvas when stored Work can't be read", async () => {
    m.getWorkBatches.mockResolvedValue(null);
    expect((await open()).status).toBe(500);
  });

  it.each([
    ["no user", () => m.requireUserApi.mockResolvedValue(null), 401],
    ["not enrolled", () => m.isStudentEnrolled.mockResolvedValue(false), 403],
    ["a locked Problem", () => m.isProblemUnlocked.mockResolvedValue(false), 403],
    ["an unknown Problem", () => m.getProblemById.mockResolvedValue(null), 404],
  ])("refuses with %s", async (_name, arrange, status) => {
    arrange();
    expect((await open()).status).toBe(status);
    expect(m.createSession).not.toHaveBeenCalled();
  });

  it("400s without a problemId", async () => {
    expect((await open({})).status).toBe(400);
  });
});
