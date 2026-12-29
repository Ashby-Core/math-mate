import { isTyped, type Rect, type Region, type Stroke, type WorkItem } from "@/lib/work";
import { drawTypedMath } from "./typedMath";

// Draws the Canvas in its own units: a fixed width, so Work lands in the same
// place on every screen, and as tall as it needs to be.

export const WIDTH = 880;

const FONT = "22px ui-sans-serif, system-ui, sans-serif";
const MARGIN = 24;
const LINE_HEIGHT = 30;

function wrap(ctx: CanvasRenderingContext2D, text: string): string[] {
  return text.split("\n").flatMap((paragraph) => {
    const lines: string[] = [];
    let line = "";
    for (const word of paragraph.split(" ")) {
      const longer = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(longer).width > WIDTH - 2 * MARGIN) {
        lines.push(line);
        line = word;
      } else line = longer;
    }
    return [...lines, line];
  });
}

export function problemBounds(ctx: CanvasRenderingContext2D, problem: string): Rect {
  ctx.font = FONT;
  const lines = wrap(ctx, problem);
  const w = Math.max(...lines.map((line) => ctx.measureText(line).width));
  return { x: MARGIN, y: MARGIN, w, h: lines.length * LINE_HEIGHT + 16 };
}

/** Where the Problem ends and the blank Canvas begins. */
export function problemBottom(ctx: CanvasRenderingContext2D, problem: string): number {
  const { y: top, h: height } = problemBounds(ctx, problem);
  return top + height;
}

export function drawProblem(ctx: CanvasRenderingContext2D, problem: string) {
  const bottom = problemBottom(ctx, problem);
  ctx.fillStyle = "#374151";
  ctx.textBaseline = "top";
  wrap(ctx, problem).forEach((line, i) => ctx.fillText(line, MARGIN, MARGIN + i * LINE_HEIGHT));
  ctx.fillStyle = "#e5e7eb";
  ctx.fillRect(0, bottom, WIDTH, 1);
}

export function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: Pick<Stroke, "points" | "width">,
  color = "#111",
) {
  const [first, ...rest] = stroke.points;
  ctx.strokeStyle = color;
  ctx.lineWidth = stroke.width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(first.x, first.y);
  // A lone point still shows, as a dot.
  if (rest.length === 0) ctx.lineTo(first.x + 0.1, first.y);
  for (const p of rest) ctx.lineTo(p.x, p.y);
  ctx.stroke();
}

/** Draws one item of the Work: a stroke or typed math. */
export function drawItem(ctx: CanvasRenderingContext2D, item: WorkItem) {
  if (isTyped(item)) drawTypedMath(ctx, item, "#111");
  else drawStroke(ctx, item);
}

const HIGHLIGHT = "#fde68a";

/** A marker band behind something the Tutor is pointing at. */
export function drawHighlight(ctx: CanvasRenderingContext2D, item: WorkItem) {
  if (isTyped(item)) {
    ctx.fillStyle = HIGHLIGHT;
    ctx.fillRect(item.x - 4, item.y - 4, item.w + 8, item.h + 8);
  } else drawStroke(ctx, { points: item.points, width: item.width + 10 }, HIGHLIGHT);
}

const TAG_RADIUS = 9;
const BOX_PAD = 4;

export function drawRegions(ctx: CanvasRenderingContext2D, regions: Region[]) {
  ctx.save();
  ctx.strokeStyle = "#2563eb";
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  regions.forEach(({ bounds: b }) => ctx.strokeRect(b.x - BOX_PAD, b.y - BOX_PAD, b.w + 2 * BOX_PAD, b.h + 2 * BOX_PAD));
  ctx.font = "bold 12px ui-sans-serif, system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  // Tags go on last, so no other Region's box runs through a number.
  regions.forEach(({ number, bounds: b }) => {
    const x = Math.max(TAG_RADIUS, b.x - BOX_PAD);
    const y = Math.max(TAG_RADIUS, b.y - BOX_PAD);
    ctx.fillStyle = "#2563eb";
    ctx.beginPath();
    ctx.arc(x, y, TAG_RADIUS, 0, 2 * Math.PI);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.fillText(String(number), x, y);
  });
  ctx.restore();
}
