import { describe, expect, it } from "vitest";
import { ndjsonResponse, readFrames } from "./ndjson";

async function all(res: Response) {
  const frames = [];
  for await (const frame of readFrames(res.body!)) frames.push(frame);
  return frames;
}

describe("readFrames", () => {
  it("reassembles frames split across chunks", async () => {
    const bytes = new TextEncoder().encode('{"type":"token","text":"½"}\n{"type":"done"}\n');
    const res = new Response(
      new ReadableStream({
        start(controller) {
          for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
          controller.close();
        },
      }),
    );
    expect(await all(res)).toEqual([{ type: "token", text: "½" }, { type: "done" }]);
  });
});

describe("ndjsonResponse", () => {
  it("reads the reply to the end after the client goes away", async () => {
    let finished = false;
    const res = ndjsonResponse(
      {},
      (async function* () {
        yield "a";
        await new Promise((resolve) => setTimeout(resolve, 5));
        yield "b";
        finished = true;
      })(),
    );
    await res.body!.cancel();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(finished).toBe(true);
  });
});
