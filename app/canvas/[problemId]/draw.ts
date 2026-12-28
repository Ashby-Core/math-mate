import type { Stroke } from "@/lib/work";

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

/** Where the Problem ends and the blank Canvas begins. */
export function problemBottom(ctx: CanvasRenderingContext2D, problem: string): number {
  ctx.font = FONT;
  return MARGIN + wrap(ctx, problem).length * LINE_HEIGHT + 16;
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
) {
  const [first, ...rest] = stroke.points;
  ctx.strokeStyle = "#111";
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
