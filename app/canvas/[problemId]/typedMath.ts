// Draws typed math on a canvas. MathJax lays the LaTeX out as SVG outlines,
// which are painted as paths: no web fonts or images to wait for, so a snapshot
// comes out the same every time. Changing how it looks changes the snapshot, so
// bump `RENDERER_VERSION` with it.

import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import type { LiteElement } from "mathjax-full/js/adaptors/lite/Element.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";
import { AllPackages } from "mathjax-full/js/input/tex/AllPackages.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import { mathjax } from "mathjax-full/js/mathjax.js";
import { SVG } from "mathjax-full/js/output/svg.js";
import { MAX_LATEX_LENGTH, type TypedItem } from "@/lib/work";

/** The em size of typed math, in Canvas units. */
const FONT_SIZE = 28;
/** The shortest box, so that a lone minus sign can still be seen and erased. */
const MIN_HEIGHT = 20;
const MARGIN = 8;
/** MathJax's SVG units per em. */
const UNITS_PER_EM = 1000;

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const mathDocument = mathjax.document("", {
  InputJax: new TeX({ packages: AllPackages }),
  OutputJax: new SVG({ fontCache: "none" }),
});

type ViewBox = [minX: number, minY: number, width: number, height: number];

function viewBoxOf(svg: LiteElement): ViewBox {
  return adaptor.getAttribute(svg, "viewBox").split(" ").map(Number) as ViewBox;
}

const layouts = new Map<string, LiteElement | null>();

/** The expression as an `<svg>` element, or null if it isn't valid LaTeX. */
function layout(latex: string): LiteElement | null {
  let svg = layouts.get(latex);
  if (svg === undefined) {
    const container = mathDocument.convert(latex, { display: true }) as LiteElement;
    const invalid = adaptor.outerHTML(container).includes("data-mjx-error");
    svg = invalid ? null : (adaptor.firstChild(container) as LiteElement);
    layouts.set(latex, svg);
  }
  return svg;
}

/**
 * The item (less its id) for an expression typed at a spot: starting there,
 * centred on its height, and kept on the Canvas. Null if it can't be placed.
 */
export function placeTypedMath(
  latex: string,
  at: { x: number; y: number },
  canvasWidth: number,
): Omit<TypedItem, "id"> | null {
  if (!latex.trim() || latex.length > MAX_LATEX_LENGTH) return null;
  const svg = layout(latex);
  if (!svg) return null;
  const [, , width, height] = viewBoxOf(svg);
  if (!(width > 0 && height > 0)) return null;

  const scale = Math.min(FONT_SIZE / UNITS_PER_EM, (canvasWidth - 2 * MARGIN) / width);
  const boxWidth = Math.ceil(width * scale);
  const boxHeight = Math.max(MIN_HEIGHT, Math.ceil(height * scale));
  const left = Math.round(Math.max(0, Math.min(at.x, canvasWidth - MARGIN - boxWidth)));
  const top = Math.round(Math.max(0, at.y - boxHeight / 2));
  return { latex, x: left, y: top, w: boxWidth, h: boxHeight };
}

/** Applies an SVG `transform` attribute to the canvas. */
function transform(ctx: CanvasRenderingContext2D, value: string) {
  for (const [, name, list] of value.matchAll(/(\w+)\(([^)]*)\)/g)) {
    const numbers = list.split(/[\s,]+/).map(Number);
    const [first, second] = numbers;
    if (name === "translate") ctx.translate(first, second ?? 0);
    else if (name === "scale") ctx.scale(first, second ?? first);
    else if (name === "rotate") ctx.rotate((first * Math.PI) / 180);
    else if (name === "matrix") {
      ctx.transform(...(numbers as [number, number, number, number, number, number]));
    }
  }
}

/** Paints one SVG node and its children, covering what MathJax emits. */
function paint(ctx: CanvasRenderingContext2D, node: LiteElement) {
  const kind = adaptor.kind(node);
  if (kind === "#text" || kind === "title") return;
  const text = (name: string) => adaptor.getAttribute(node, name) ?? "";
  const number = (name: string) => Number.parseFloat(text(name)) || 0;

  ctx.save();
  transform(ctx, text("transform"));
  if (kind === "path") {
    ctx.fill(new Path2D(text("d")));
  } else if (kind === "rect") {
    const box = [number("x"), number("y"), number("width"), number("height")] as const;
    ctx.lineWidth = number("stroke-width");
    if (text("fill") === "none") ctx.strokeRect(...box);
    // The other background rectangles are tinting, not ink.
    else if (!text("data-background")) ctx.fillRect(...box);
  } else if (kind === "line") {
    ctx.lineWidth = number("stroke-width");
    ctx.beginPath();
    ctx.moveTo(number("x1"), number("y1"));
    ctx.lineTo(number("x2"), number("y2"));
    ctx.stroke();
  } else if (kind === "text") {
    // A character MathJax has no outline for.
    ctx.font = `${number("font-size")}px ${text("font-family") || "serif"}`;
    ctx.textBaseline = "alphabetic";
    ctx.fillText(adaptor.textContent(node), number("x"), number("y"));
  } else {
    // A nested <svg> shows one window of a stretched symbol.
    if (kind === "svg") {
      const [minX, minY, width, height] = viewBoxOf(node);
      ctx.translate(number("x"), number("y"));
      ctx.beginPath();
      ctx.rect(0, 0, number("width"), number("height"));
      ctx.clip();
      ctx.scale(number("width") / width, number("height") / height);
      ctx.translate(-minX, -minY);
    }
    for (const child of adaptor.childNodes(node)) paint(ctx, child as LiteElement);
  }
  ctx.restore();
}

/** Draws typed math, scaled to fit its box and centred in it. */
export function drawTypedMath(ctx: CanvasRenderingContext2D, item: TypedItem, color: string) {
  const svg = layout(item.latex);
  if (!svg) {
    // The log can hold anything, so show the source rather than nothing.
    ctx.fillStyle = color;
    ctx.font = `${MIN_HEIGHT}px monospace`;
    ctx.textBaseline = "top";
    ctx.fillText(item.latex, item.x, item.y, item.w);
    return;
  }
  const [minX, minY, width, height] = viewBoxOf(svg);
  const scale = Math.min(item.w / width, item.h / height);
  ctx.save();
  ctx.translate(item.x + (item.w - width * scale) / 2, item.y + (item.h - height * scale) / 2);
  ctx.scale(scale, scale);
  ctx.translate(-minX, -minY);
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  for (const child of adaptor.childNodes(svg)) paint(ctx, child as LiteElement);
  ctx.restore();
}
