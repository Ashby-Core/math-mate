import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAnnotations, insertAnnotation, setAnnotationNote } from "./annotations";
import { fakeSupabase } from "./testSupabase";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const failure = { error: { message: "boom" } };

describe("getAnnotations", () => {
  it("maps the session's rows, leaving out unfinished notes", async () => {
    const { client, chains } = fakeSupabase({
      data: [
        { id: "a1", anchored_item_ids: [1, 2], note: "Look again?" },
        { id: "a2", anchored_item_ids: [3], note: null },
      ],
    });
    expect(await getAnnotations(client, "s1")).toEqual([
      { id: "a1", anchoredItemIds: [1, 2], note: "Look again?" },
    ]);
    expect(chains[0].eq).toHaveBeenCalledWith("session_id", "s1");
  });

  it("returns null on error", async () => {
    expect(await getAnnotations(fakeSupabase(failure).client, "s1")).toBeNull();
  });
});

describe("insertAnnotation", () => {
  const annotation = { checkId: "c1", sessionId: "s1", studentId: "u1", anchoredItemIds: [1] };

  it("returns the new id", async () => {
    const { client, chains } = fakeSupabase({ data: { id: "a1" } });
    expect(await insertAnnotation(client, annotation)).toBe("a1");
    expect(chains[0].insert).toHaveBeenCalledWith({
      check_id: "c1",
      session_id: "s1",
      student_id: "u1",
      anchored_item_ids: [1],
    });
  });

  it("returns null on error", async () => {
    expect(await insertAnnotation(fakeSupabase(failure).client, annotation)).toBeNull();
  });
});

describe("setAnnotationNote", () => {
  it("updates the one Annotation", async () => {
    const { client, chains } = fakeSupabase({ error: null });
    expect(await setAnnotationNote(client, "a1", "Why?")).toBe(true);
    expect(chains[0].update).toHaveBeenCalledWith({ note: "Why?" });
    expect(chains[0].eq).toHaveBeenCalledWith("id", "a1");
  });

  it("returns false on error", async () => {
    expect(await setAnnotationNote(fakeSupabase(failure).client, "a1", "Why?")).toBe(false);
  });
});
