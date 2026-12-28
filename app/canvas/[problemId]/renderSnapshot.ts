import { CHECK_IMAGE_LIMITS } from "@/app/tutor/constants";
import { planSnapshot } from "@/lib/snapshot";
import { clusterRegions, RENDERER_VERSION, replay, type Region, type WorkEvent } from "@/lib/work";
import { drawProblem, drawRegions, drawStroke, problemBounds, WIDTH } from "./draw";

export type Snapshot = {
  seq: number;
  rendererVersion: number;
  regions: Region[];
  /** PNG data URLs, top to bottom. */
  tiles: { url: string; width: number; height: number }[];
};

/** The images a Check of the Work up to `uptoSeq` would send. */
export function renderSnapshot(events: WorkEvent[], uptoSeq: number, problem: string): Snapshot {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  const strokes = replay(events, uptoSeq);
  const regions = clusterRegions(strokes);
  const plan = planSnapshot(
    problemBounds(ctx, problem),
    regions.map((r) => r.bounds),
    WIDTH,
    CHECK_IMAGE_LIMITS,
  );

  const tiles = plan.map(({ rect, width, height }) => {
    canvas.width = width;
    canvas.height = height;
    // Without a background the PNG would be transparent.
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    const k = width / rect.w;
    ctx.setTransform(k, 0, 0, k, -rect.x * k, -rect.y * k);
    drawProblem(ctx, problem);
    strokes.forEach((s) => drawStroke(ctx, s));
    drawRegions(ctx, regions);
    return { url: canvas.toDataURL("image/png"), width, height };
  });

  return { seq: uptoSeq, rendererVersion: RENDERER_VERSION, regions, tiles };
}
