// The NDJSON response the Canvas tutor streams: a `meta` line, `token` lines,
// then `done` or `error`.

export type Frame =
  | { type: "meta"; [key: string]: unknown }
  | { type: "token"; text: string }
  | { type: "done" }
  | { type: "error"; message: string };

/**
 * Streams `reply` after `meta`. It is read to the end even if the client goes
 * away, so what it saves on finishing is still saved. A failure after the
 * response has started can only be reported as an `error` frame.
 */
export function ndjsonResponse(
  meta: Record<string, unknown>,
  reply: AsyncIterable<string>,
  onError?: () => Promise<void>,
): Response {
  const encoder = new TextEncoder();
  let open = true;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (frame: Frame) => {
        if (open) controller.enqueue(encoder.encode(JSON.stringify(frame) + "\n"));
      };
      send({ ...meta, type: "meta" });
      try {
        for await (const text of reply) send({ type: "token", text });
        send({ type: "done" });
      } catch (err) {
        console.error("Error streaming the Tutor's reply:", err);
        await onError?.();
        send({ type: "error", message: "Reply stream failed" });
      } finally {
        if (open) controller.close();
      }
    },
    cancel() {
      open = false;
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" },
  });
}

/** The frames of an NDJSON response body, as they arrive. */
export async function* readFrames(body: ReadableStream<Uint8Array>): AsyncGenerator<Frame> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const lines = (buffered + decoder.decode(value, { stream: true })).split("\n");
    buffered = lines.pop()!;
    for (const line of lines) if (line) yield JSON.parse(line) as Frame;
  }
}
