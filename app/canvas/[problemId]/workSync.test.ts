import { beforeEach, describe, expect, it, vi } from "vitest";
import { encodeEvents, type EncodedEvent, type WorkEvent } from "@/lib/work";
import {
  createWorkSync,
  loadWork,
  memoryBuffer,
  withFallback,
  type EventBuffer,
  type SendResult,
} from "./workSync";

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

  it.each(["conflict", "inactive"] as const)("stops sending after %s", async (result) => {
    let calls = 0;
    reply = async () => (calls++, result);
    const s = sync();
    await s.add(range(1, 1));
    await s.flush();
    expect(await s.flush()).toBe(result);
    expect(calls).toBe(1);
  });

  it("carries on after the buffer fails once", async () => {
    const all = buffer.all;
    const s = sync();
    await s.add(range(1, 1));
    buffer.all = () => Promise.reject(new Error("disk"));
    expect(await s.flush()).toBe("offline");
    buffer.all = all;
    expect(await s.flush()).toBe("saved");
    expect(sent).toEqual([[1]]);
  });

  it("can send past a request that is still in flight, as the page is hidden", async () => {
    let release = () => {};
    reply = () => new Promise((resolve) => (release = () => resolve("saved")));
    const s = sync();
    await s.add(range(1, 1));
    void s.flush();
    await vi.waitFor(() => expect(release).toBeDefined());
    reply = async () => "saved";
    await s.add(range(2, 2));
    await s.flushNow();
    expect(sent).toEqual([[1, 2]]);
    release();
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

describe("createWorkSync flushAll", () => {
  it("includes an event still being buffered when it was called", async () => {
    const slow: EventBuffer = {
      ...buffer,
      put: async (id, events) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        await buffer.put(id, events);
      },
    };
    const s = createWorkSync({ sessionId: "s1", buffer: slow, send });
    void s.add(range(1, 2));
    expect(await s.flushAll()).toBe("saved");
    expect(sent).toEqual([[1, 2]]);
  });

  it("reports when the Work can't be sent", async () => {
    reply = offline;
    const s = sync();
    await s.add(range(1, 1));
    expect(await s.flushAll()).toBe("offline");
  });
});

describe("loadWork", () => {
  it("shows stored and still-unsent Work together", async () => {
    await buffer.put("s1", encodeEvents(range(2, 3)));
    const events = await loadWork(buffer, "s1", encodeEvents(range(1, 2)));
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(await unsent()).toEqual([3]);
  });

  it("keeps this device's Work when the server's log has moved on without it", async () => {
    await buffer.put("s1", encodeEvents(range(1, 3)));
    const elsewhere = encodeEvents(range(1, 2).map((e) => ({ ...e, t: 50 })));
    const events = await loadWork(buffer, "s1", elsewhere);
    expect(events.map((e) => [e.seq, e.t])).toEqual([
      [1, 50],
      [2, 50],
      [3, 0],
      [4, 0],
      [5, 0],
    ]);
    expect(await unsent()).toEqual([3, 4, 5]);
  });
});

describe("withFallback", () => {
  it("holds events in memory when the device buffer can't write them", async () => {
    const broken: EventBuffer = {
      ...memoryBuffer(),
      put: () => Promise.reject(new Error("quota")),
    };
    const safe = withFallback(broken);
    await safe.put("s1", encodeEvents(range(1, 2)));
    expect((await safe.all("s1")).map((e) => e[0])).toEqual([1, 2]);
    await safe.remove("s1", [1]);
    expect((await safe.all("s1")).map((e) => e[0])).toEqual([2]);
  });
});
