import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RETENTION_POLICY } from "@/app/tutor/constants";

const mocks = vi.hoisted(() => ({
  createAdminClient: vi.fn(),
  deleteExpiredSnapshots: vi.fn(),
}));
vi.mock("@/utils/supabase/admin", () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock("@/app/tutor/snapshotCleanup", () => ({
  deleteExpiredSnapshots: mocks.deleteExpiredSnapshots,
}));

import { POST } from "./route";

const call = (authorization?: string) =>
  POST(
    new Request("http://localhost/api/cron/snapshot-cleanup", {
      method: "POST",
      headers: authorization ? { authorization } : {},
    }),
  );

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("CRON_SECRET", "shh");
  mocks.createAdminClient.mockReturnValue("admin");
  mocks.deleteExpiredSnapshots.mockResolvedValue({ deleted: 3, failed: 0 });
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/cron/snapshot-cleanup", () => {
  it("runs the cleanup under the retention policy", async () => {
    const response = await call("Bearer shh");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deleted: 3, failed: 0 });
    expect(mocks.deleteExpiredSnapshots).toHaveBeenCalledWith("admin", RETENTION_POLICY);
  });

  it.each([undefined, "Bearer nope", "shh"])("rejects the credential %s", async (authorization) => {
    expect((await call(authorization)).status).toBe(401);
    expect(mocks.deleteExpiredSnapshots).not.toHaveBeenCalled();
  });

  it("rejects every caller when no secret is configured", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await call("Bearer ")).status).toBe(401);
    expect(mocks.deleteExpiredSnapshots).not.toHaveBeenCalled();
  });

  it("reports a failed run", async () => {
    mocks.deleteExpiredSnapshots.mockRejectedValue(new Error("boom"));
    expect((await call("Bearer shh")).status).toBe(500);
  });
});
