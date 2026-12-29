import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  requireUserApi: vi.fn(),
  getSessionById: vi.fn(),
  claimGreeting: vi.fn(),
  releaseGreeting: vi.fn(),
  getProblemById: vi.fn(),
  getProfileById: vi.fn(),
  streamGreeting: vi.fn(),
}));

vi.mock("@/app/queries/auth", () => ({ requireUserApi: m.requireUserApi }));
vi.mock("@/app/queries/sessions", () => ({
  getSessionById: m.getSessionById,
  claimGreeting: m.claimGreeting,
  releaseGreeting: m.releaseGreeting,
}));
vi.mock("@/app/queries/problems", () => ({ getProblemById: m.getProblemById }));
vi.mock("@/app/queries/profiles", () => ({ getProfileById: m.getProfileById }));
vi.mock("@/app/tutor/anthropic", () => ({ getAnthropic: () => ({}) }));
vi.mock("@/app/tutor/greeting", () => ({ streamGreeting: m.streamGreeting }));

import { POST } from "./route";

const greet = () =>
  POST(new Request("http://localhost", { method: "POST" }) as unknown as NextRequest, {
    params: Promise.resolve({ id: "s1" }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  m.requireUserApi.mockResolvedValue({ supabase: {}, user: { id: "u1" } });
  m.getSessionById.mockResolvedValue({ studentId: "u1", problemId: "p1", status: "active" });
  m.getProblemById.mockResolvedValue({
    problem: { questionContent: "Solve 3x = 6", correctAnswer: "SECRET-ANSWER" },
  });
  m.getProfileById.mockResolvedValue({ firstName: "Ada" });
  m.claimGreeting.mockResolvedValue(true);
  m.streamGreeting.mockImplementation(async function* () {
    yield "Hi Ada!";
  });
});

describe("POST /api/sessions/[id]/greeting", () => {
  it("streams the greeting on first open", async () => {
    const res = await greet();
    expect(await res.text()).toBe(
      '{"type":"meta"}\n{"type":"token","text":"Hi Ada!"}\n{"type":"done"}\n',
    );
    expect(m.streamGreeting).toHaveBeenCalledWith(expect.anything(), {
      firstName: "Ada",
      question: "Solve 3x = 6",
    });
  });

  it("does not repeat it on resume", async () => {
    m.claimGreeting.mockResolvedValue(false);
    expect((await greet()).status).toBe(204);
    expect(m.streamGreeting).not.toHaveBeenCalled();
  });

  it("gives the greeting back if it fails to stream", async () => {
    m.streamGreeting.mockImplementation(async function* () {
      throw new Error("boom");
    });
    expect(await (await greet()).text()).toContain('"type":"error"');
    expect(m.releaseGreeting).toHaveBeenCalledWith({}, "s1");
  });

  it("401s without a user and 403s another Student's session", async () => {
    m.requireUserApi.mockResolvedValueOnce(null);
    expect((await greet()).status).toBe(401);
    m.getSessionById.mockResolvedValue({ studentId: "u2" });
    expect((await greet()).status).toBe(403);
    expect(m.claimGreeting).not.toHaveBeenCalled();
  });
});
