import { beforeEach, describe, expect, it, vi } from "vitest";
import { encodeEvents, type EncodedEvent, type WorkEvent } from "@/lib/work";
import { createWorkSync, loadWork, memoryBuffer, type EventBuffer, type SendResult } from "./workSync";

const cleared = (seq: number): WorkEvent => ({ seq, t: 0, kind: "cleared" });
const range = (first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, i) => cleared(first + i));

let buffer: EventBuffer;
let sent: number[][];
let reply: () => Promise<SendResult>;

const send = async (events: EncodedEvent[]) => {
  const result = await reply();
  if (result === "saved") sent.push(events.map((e) => e[0] as number));
  return result;
};
const offline = () => Promise.reject(new TypeError("Failed to fetch"));
const sync = () => createWorkSync({ sessionId: "s1", buffer, send });
const unsent = async () => (await buffer.all("s1")).map((e) => e[0]);

beforeEach(() => {
  buffer = memoryBuffer();
  sent = [];
  reply = async () => "saved";
});

describe("createWorkSync", () => {
  it("holds events until flushed, then forgets what was saved", async () => {
    const s = sync();
    await s.add(range(1, 3));
    expect(sent).toEqual([]);
    expect(await unsent()).toEqual([1, 2, 3]);
    expect(await s.flush()).toBe("saved");
    expect(sent).toEqual([[1, 2, 3]]);
    expect(await unsent()).toEqual([]);
  });

  it("sends on its own once 50 events are waiting", async () => {
    const s = sync();
    await s.add(range(1, 50));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
  });

  it("sends a long backlog in batches of at most 50, in order", async () => {
    await buffer.put("s1", encodeEvents(range(1, 120)));
    await sync().flush();
    expect(sent.map((b) => [b[0], b.at(-1)])).toEqual([
      [1, 50],
      [51, 100],
      [101, 120],
    ]);
  });

  it("keeps Work written offline and sends it after reconnect", async () => {
    const s = sync();
    reply = offline;
    await s.add(range(1, 2));
    expect(await s.flush()).toBe("offline");
    expect(await unsent()).toEqual([1, 2]);

    reply = async () => "saved";
    expect(await s.flush()).toBe("saved");
    expect(sent).toEqual([[1, 2]]);
  });

  it("sends Work left over from before a reload", async () => {
    await buffer.put("s1", encodeEvents(range(3, 4)));
    await sync().flush();
    expect(sent).toEqual([[3, 4]]);
  });

  it.each(["retry", "conflict", "inactive"] as const)("keeps the events on %s", async (result) => {
    reply = async () => result;
    const s = sync();
    await s.add(range(1, 2));
    expect(await s.flush()).toBe(result === "retry" ? "offline" : result);
    expect(await unsent()).toEqual([1, 2]);
  });
});

describe("loadWork", () => {
  it("shows stored and still-unsent Work together", async () => {
    await buffer.put("s1", encodeEvents(range(2, 3)));
    const events = await loadWork(buffer, "s1", encodeEvents(range(1, 2)));
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(await unsent()).toEqual([3]);
  });
});
