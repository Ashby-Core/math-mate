import { readFrames, type Frame } from "@/lib/ndjson";

export type StreamOutcome =
  | { finished: true }
  /** `refusal` is the server's reason, if it turned the request down. */
  | { finished: false; refusal: string | null };

export const post = (url: string, body?: unknown) =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

/** Posts `body` and hands each frame of the streamed reply to `onFrame`. */
export async function streamPost(
  url: string,
  body: unknown,
  onFrame: (frame: Frame) => void,
): Promise<StreamOutcome> {
  const res = await post(url, body);
  if (!res.ok || !res.body) return { finished: false, refusal: (await res.json()).error ?? null };

  let finished = false;
  for await (const frame of readFrames(res.body)) {
    if (frame.type === "done") finished = true;
    else onFrame(frame);
  }
  return finished ? { finished } : { finished, refusal: null };
}
