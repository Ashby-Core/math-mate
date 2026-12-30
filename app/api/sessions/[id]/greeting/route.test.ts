import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { greetingMessage } from "@/app/tutor/constants";

const m = vi.hoisted(() => ({
  requireUserApi: vi.fn(),
  getSessionById: vi.fn(),
  claimGreeting: vi.fn(),
  getProfileById: vi.fn(),
}));

vi.mock("@/app/queries/auth", () => ({ requireUserApi: m.requireUserApi }));
vi.mock("@/app/queries/sessions", () => ({
  getSessionById: m.getSessionById,
  claimGreeting: m.claimGreeting,
}));
vi.mock("@/app/queries/profiles", () => ({ getProfileById: m.getProfileById }));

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
  m.claimGreeting.mockResolvedValue(true);
  m.getProfileById.mockResolvedValue({ firstName: "Ada" });
});

describe("POST /api/sessions/[id]/greeting", () => {
  const streamed = async () => {
    const lines = (await (await greet()).text()).trim().split("\n");
    return lines.map((line) => JSON.parse(line)).find((frame) => frame.type === "token").text;
  };

  it("greets the Student by first name on first open", async () => {
    const text = await streamed();
    expect(text).toBe(greetingMessage("Ada"));
    expect(text).toMatch(/^Hi Ada! /);
  });

  it("greets without a name when the profile has none", async () => {
    m.getProfileById.mockResolvedValue(null);
    expect(await streamed()).toMatch(/^Hi! /);
  });

  it("does not repeat it on resume", async () => {
    m.claimGreeting.mockResolvedValue(false);
    expect((await greet()).status).toBe(204);
  });

  it("401s without a user and 403s another Student's session", async () => {
    m.requireUserApi.mockResolvedValueOnce(null);
    expect((await greet()).status).toBe(401);
    m.getSessionById.mockResolvedValue({ studentId: "u2" });
    expect((await greet()).status).toBe(403);
    expect(m.claimGreeting).not.toHaveBeenCalled();
  });
});
