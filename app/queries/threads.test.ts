import { beforeEach, describe, expect, it, vi } from "vitest";
import { getThreadMessages, insertThreadMessage } from "./threads";
import { fakeSupabase } from "./testSupabase";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const failure = { error: { message: "boom" } };

describe("getThreadMessages", () => {
  it("maps the Annotations' messages, oldest first", async () => {
    const { client, chains } = fakeSupabase({
      data: [{ id: "m1", annotation_id: "a1", author: "student", body: "I'm not sure" }],
    });
    expect(await getThreadMessages(client, ["a1", "a2"])).toEqual([
      { id: "m1", annotationId: "a1", author: "student", body: "I'm not sure" },
    ]);
    expect(chains[0].in).toHaveBeenCalledWith("annotation_id", ["a1", "a2"]);
    expect(chains[0].order).toHaveBeenCalledWith("created_at", { ascending: true });
  });

  it("returns null on error", async () => {
    expect(await getThreadMessages(fakeSupabase(failure).client, ["a1"])).toBeNull();
  });
});

describe("insertThreadMessage", () => {
  const message = {
    annotationId: "a1",
    studentId: "u1",
    author: "student" as const,
    kind: "not_sure" as const,
    body: "I'm not sure",
  };

  it("returns the new id", async () => {
    const { client, chains } = fakeSupabase({ data: { id: "m1" } });
    expect(await insertThreadMessage(client, message)).toBe("m1");
    expect(chains[0].insert).toHaveBeenCalledWith({
      annotation_id: "a1",
      student_id: "u1",
      author: "student",
      kind: "not_sure",
      body: "I'm not sure",
    });
  });

  it("returns null on error", async () => {
    expect(await insertThreadMessage(fakeSupabase(failure).client, message)).toBeNull();
  });
});
