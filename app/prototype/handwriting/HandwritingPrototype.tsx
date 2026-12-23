"use client";

// PROTOTYPE — throwaway. Question: can Claude vision read handwritten Work
// accurately enough, and point at the right spot, using set-of-marks Regions
// (variant A) or a coarse grid (variant B)? See docs/adr/0001.
// Draw → Check → grade the reading/pointer/verdict → tallies at the bottom.
// Samples and results live in memory only; export/import a JSON file to keep them.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import PrototypeSwitcher from "@/app/components/PrototypeSwitcher";
import {
  claudeResizedSize,
  clusterRegions,
  gridCellLabel,
  gridCellRect,
  imageLimitsFor,
  Rect,
  Region,
  replay,
  Stroke,
  strokeBounds,
  unionRects,
  WorkEvent,
} from "./prototypeGeometry";
import { PROTOTYPE_PROBLEMS } from "./prototypeProblems";

const WIDTH = 880;
const PEN_WIDTH = 2.5;
const VARIANTS = [
  { key: "A", name: "Regions (set-of-marks)" },
  { key: "B", name: "Grid fallback" },
];
const MODELS = ["claude-sonnet-4-6", "claude-sonnet-5-6", "claude-opus-5-6"];
const LAYOUTS = ["linear", "columns", "margin/side work", "stacked fractions", "markup-heavy", "messy", "other"];

type Variant = "regions" | "grid";
type Intent = "verify" | "stuck" | "final";

type CheckResult = {
  transcription: { ref: string; reads: string; isMarkup: boolean }[];
  understanding: string | null;
  verdict: "on_track" | "mistake" | "incomplete" | "unreadable";
  mistakeRefs: string[];
  mistakeExplanation: string | null;
  annotation: { ref: string; message: string; suggestedReplies: string[] } | null;
  finalAnswerRead: string | null;
  finalAnswerCorrect: boolean | null;
};

type Grades = {
  reading?: "all" | "minor" | "wrong";
  pointer?: "right" | "wrong" | "n/a";
  verdict?: "right" | "wrong";
  finalRead?: "right" | "wrong" | "n/a";
};

type CheckRecord = {
  id: number;
  sampleName: string | null;
  problemId: string;
  layout: string;
  variant: Variant;
  model: string;
  effort: string;
  intent: Intent;
  uptoSeq: number;
  imageDataUrl: string;
  scale: number;
  imageSize: { w: number; h: number };
  refMap: Record<string, number[]>; // ref → stroke ids at check time
  gridCell: number;
  status: "pending" | "done" | "error";
  result?: CheckResult;
  error?: string;
  latencyMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  grades: Grades;
};

type NewWorkEvent = WorkEvent extends infer E ? (E extends WorkEvent ? Omit<E, "seq" | "t"> : never) : never;

type Sample = { name: string; problemId: string; layout: string; events: WorkEvent[] };

// ---------- drawing ----------

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(" ");
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = w;
    } else line = test;
  }
  if (line) lines.push(line);
  return lines;
}

const PROBLEM_FONT = "22px ui-sans-serif, system-ui, sans-serif";

function problemBottom(ctx: CanvasRenderingContext2D, text: string): number {
  ctx.font = PROBLEM_FONT;
  return 24 + wrapLines(ctx, text, WIDTH - 48).length * 30 + 16;
}

type Overlay =
  | { kind: "regions"; regions: Region[] }
  | { kind: "grid"; cell: number; height: number }
  | { kind: "none" };

function drawScene(
  ctx: CanvasRenderingContext2D,
  opts: {
    problemText: string;
    strokes: Stroke[];
    overlay: Overlay;
    height: number;
    highlight?: Rect | null;
    hover?: Rect | null;
  },
) {
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, WIDTH, opts.height);

  // Problem, printed at the top of the canvas.
  ctx.font = PROBLEM_FONT;
  ctx.fillStyle = "#6b7280";
  ctx.textBaseline = "top";
  wrapLines(ctx, opts.problemText, WIDTH - 48).forEach((l, i) => ctx.fillText(l, 24, 24 + i * 30));
  const pb = problemBottom(ctx, opts.problemText);
  ctx.strokeStyle = "#e5e7eb";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, pb);
  ctx.lineTo(WIDTH, pb);
  ctx.stroke();

  if (opts.hover) {
    ctx.fillStyle = "rgba(250, 204, 21, 0.35)";
    ctx.fillRect(opts.hover.x - 4, opts.hover.y - 4, opts.hover.w + 8, opts.hover.h + 8);
  }

  // Ink.
  ctx.strokeStyle = "#111";
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const s of opts.strokes) drawStroke(ctx, s);

  // Marks.
  if (opts.overlay.kind === "regions") {
    for (const r of opts.overlay.regions) {
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = "rgba(37, 99, 235, 0.8)";
      ctx.lineWidth = 1;
      ctx.strokeRect(r.bounds.x - 4, r.bounds.y - 4, r.bounds.w + 8, r.bounds.h + 8);
      ctx.setLineDash([]);
      const cx = r.bounds.x - 4, cy = r.bounds.y - 4;
      ctx.fillStyle = "rgb(37, 99, 235)";
      ctx.beginPath();
      ctx.arc(cx, cy, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.font = "bold 12px ui-sans-serif, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(r.id), cx, cy + 0.5);
      ctx.textAlign = "start";
      ctx.textBaseline = "top";
    }
  } else if (opts.overlay.kind === "grid") {
    const { cell, height } = opts.overlay;
    ctx.strokeStyle = "rgba(220, 38, 38, 0.25)";
    ctx.lineWidth = 1;
    for (let x = 0; x <= WIDTH; x += cell) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = 0; y <= height; y += cell) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(WIDTH, y);
      ctx.stroke();
    }
    ctx.fillStyle = "rgba(220, 38, 38, 0.6)";
    ctx.font = "10px ui-sans-serif, system-ui, sans-serif";
    for (let c = 0; c * cell < WIDTH; c++)
      for (let r = 0; r * cell < height; r++) ctx.fillText(gridCellLabel(c, r), c * cell + 3, r * cell + 3);
  }

  if (opts.highlight) {
    ctx.strokeStyle = "rgb(234, 88, 12)";
    ctx.lineWidth = 3;
    ctx.strokeRect(opts.highlight.x - 8, opts.highlight.y - 8, opts.highlight.w + 16, opts.highlight.h + 16);
  }
}

function drawStroke(ctx: CanvasRenderingContext2D, s: Stroke) {
  ctx.lineWidth = s.width;
  ctx.beginPath();
  s.points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  if (s.points.length === 1) ctx.lineTo(s.points[0].x + 0.1, s.points[0].y);
  ctx.stroke();
}

function inkCells(strokes: Stroke[], cell: number): Record<string, number[]> {
  const map: Record<string, number[]> = {};
  for (const s of strokes) {
    const b = strokeBounds(s);
    for (let c = Math.floor(b.x / cell); c <= Math.floor((b.x + b.w) / cell); c++)
      for (let r = Math.floor(b.y / cell); r <= Math.floor((b.y + b.h) / cell); r++) {
        if (c < 0 || r < 0) continue;
        const label = gridCellLabel(c, r);
        (map[label] ??= []).push(s.id);
      }
  }
  return map;
}

/** Renders the Check snapshot: cropped to ink + problem, at the exact size Claude will process. */
function renderSnapshot(args: {
  problemText: string;
  strokes: Stroke[];
  variant: Variant;
  gap: number;
  cell: number;
  model: string;
}) {
  const measure = document.createElement("canvas").getContext("2d")!;
  const pb = problemBottom(measure, args.problemText);
  const ink = unionRects(args.strokes.map(strokeBounds));
  const content = unionRects([{ x: 0, y: 0, w: WIDTH, h: pb }, ...(ink ? [ink] : [])])!;
  const crop: Rect = { x: 0, y: 0, w: WIDTH, h: Math.ceil(content.y + content.h + 24) };

  const regions = clusterRegions(args.strokes, args.gap);
  const overlay: Overlay =
    args.variant === "regions"
      ? { kind: "regions", regions }
      : { kind: "grid", cell: args.cell, height: crop.h };
  const refMap: Record<string, number[]> =
    args.variant === "regions"
      ? Object.fromEntries(regions.map((r) => [String(r.id), r.strokeIds]))
      : inkCells(args.strokes, args.cell);

  const limits = imageLimitsFor(args.model);
  const target = claudeResizedSize(crop.w * 2, crop.h * 2, limits.maxEdge, limits.maxTokens);
  const scale = target.w / crop.w;
  const canvas = document.createElement("canvas");
  canvas.width = target.w;
  canvas.height = target.h;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(scale, scale);
  drawScene(ctx, { problemText: args.problemText, strokes: args.strokes, overlay, height: crop.h });
  return { dataUrl: canvas.toDataURL("image/png"), scale, size: target, refMap };
}

// ---------- component ----------

export default function HandwritingPrototype() {
  const searchParams = useSearchParams();
  const variantKey = searchParams.get("variant") ?? "A";
  const variant: Variant = variantKey === "B" ? "grid" : "regions";

  const [problemId, setProblemId] = useState(PROTOTYPE_PROBLEMS[0].id);
  const problem = PROTOTYPE_PROBLEMS.find((p) => p.id === problemId)!;
  const [layout, setLayout] = useState(LAYOUTS[0]);
  const [model, setModel] = useState(MODELS[0]);
  const [effort, setEffort] = useState<"low" | "medium" | "high">("medium");
  const [gap, setGap] = useState(22);
  const [cell, setCell] = useState(80);
  const [height, setHeight] = useState(1100);
  const [tool, setTool] = useState<"pen" | "eraser">("pen");
  const [penOnly, setPenOnly] = useState(false);
  const [showMarks, setShowMarks] = useState(true);

  const [events, setEvents] = useState<WorkEvent[]>([]);
  const seqRef = useRef(0);
  const strokeIdRef = useRef(0);
  const [loadedSample, setLoadedSample] = useState<string | null>(null);

  const [checks, setChecks] = useState<CheckRecord[]>([]);
  const checkIdRef = useRef(0);
  const [activeCheckId, setActiveCheckId] = useState<number | null>(null);
  const [hoverRef, setHoverRef] = useState<{ checkId: number; ref: string } | null>(null);
  const [samples, setSamples] = useState<Sample[]>([]);
  const [keepImagesInExport, setKeepImagesInExport] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef<Stroke | null>(null);

  const strokes = useMemo(() => replay(events), [events]);
  const regions = useMemo(() => clusterRegions(strokes, gap), [strokes, gap]);
  const activeCheck = checks.find((c) => c.id === activeCheckId) ?? null;

  const boundsOfStrokeIds = useCallback(
    (ids: number[]) => unionRects(strokes.filter((s) => ids.includes(s.id)).map(strokeBounds)),
    [strokes],
  );

  // Annotation anchor follows the strokes it was attached to (not a pixel position).
  const annotationAnchor = useMemo(() => {
    const ann = activeCheck?.result?.annotation;
    if (!activeCheck || !ann) return null;
    const ids = activeCheck.refMap[ann.ref] ?? [];
    const fromStrokes = boundsOfStrokeIds(ids);
    if (fromStrokes) return fromStrokes;
    return activeCheck.variant === "grid" ? gridCellRect(ann.ref, activeCheck.gridCell) : null;
  }, [activeCheck, boundsOfStrokeIds]);

  const hoverRect = useMemo(() => {
    if (!hoverRef) return null;
    const c = checks.find((x) => x.id === hoverRef.checkId);
    if (!c) return null;
    return (
      boundsOfStrokeIds(c.refMap[hoverRef.ref] ?? []) ??
      (c.variant === "grid" ? gridCellRect(hoverRef.ref, c.gridCell) : null)
    );
  }, [hoverRef, checks, boundsOfStrokeIds]);

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = WIDTH * dpr;
    canvas.height = height * dpr;
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const overlay: Overlay = !showMarks
      ? { kind: "none" }
      : variant === "regions"
        ? { kind: "regions", regions }
        : { kind: "grid", cell, height };
    drawScene(ctx, {
      problemText: problem.text,
      strokes,
      overlay,
      height,
      highlight: annotationAnchor,
      hover: hoverRect,
    });
  }, [height, showMarks, variant, regions, cell, problem.text, strokes, annotationAnchor, hoverRect]);

  useEffect(redraw, [redraw]);

  // ----- event log -----
  const append = useCallback((e: NewWorkEvent) => {
    seqRef.current += 1;
    const full = { ...e, seq: seqRef.current, t: Date.now() } as WorkEvent;
    setEvents((prev) => [...prev, full]);
  }, []);

  function resetCanvas(next: WorkEvent[] = []) {
    setEvents(next);
    seqRef.current = next.reduce((m, e) => Math.max(m, e.seq), 0);
    strokeIdRef.current = replay(next).reduce((m, s) => Math.max(m, s.id), 0);
    setActiveCheckId(null);
  }

  // ----- pointer input -----
  function pos(e: React.PointerEvent | PointerEvent) {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top, t: Date.now(), p: e.pressure || 0.5 };
  }

  function eraseAt(x: number, y: number) {
    const hit = strokes
      .filter((s) => s.points.some((p) => Math.hypot(p.x - x, p.y - y) < 12))
      .map((s) => s.id);
    if (hit.length) append({ kind: "stroke_erased", strokeIds: hit });
  }

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (penOnly && e.pointerType === "touch") return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = pos(e);
    if (tool === "eraser") {
      eraseAt(p.x, p.y);
      drawingRef.current = { id: -1, points: [p], width: 0 };
      return;
    }
    strokeIdRef.current += 1;
    drawingRef.current = { id: strokeIdRef.current, points: [p], width: PEN_WIDTH };
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const s = drawingRef.current;
    if (!s) return;
    const native = e.nativeEvent;
    const coalesced = native.getCoalescedEvents?.() ?? [];
    const pts = (coalesced.length ? coalesced : [native]).map(pos);
    if (tool === "eraser") {
      const last = pts[pts.length - 1];
      eraseAt(last.x, last.y);
      return;
    }
    const ctx = canvasRef.current!.getContext("2d")!;
    ctx.strokeStyle = "#111";
    ctx.lineWidth = s.width;
    ctx.lineCap = "round";
    ctx.beginPath();
    const prev = s.points[s.points.length - 1];
    ctx.moveTo(prev.x, prev.y);
    for (const p of pts) {
      ctx.lineTo(p.x, p.y);
      s.points.push(p);
    }
    ctx.stroke();
  }

  function onPointerUp() {
    const s = drawingRef.current;
    drawingRef.current = null;
    if (!s || s.id === -1) return;
    append({ kind: "stroke_added", stroke: s });
  }

  // ----- checks -----
  async function runCheck(args: {
    intent: Intent;
    events: WorkEvent[];
    problemId: string;
    sampleName: string | null;
    layout: string;
  }) {
    const prob = PROTOTYPE_PROBLEMS.find((p) => p.id === args.problemId)!;
    const sampleStrokes = replay(args.events);
    const snap = renderSnapshot({ problemText: prob.text, strokes: sampleStrokes, variant, gap, cell, model });
    checkIdRef.current += 1;
    const id = checkIdRef.current;
    const record: CheckRecord = {
      id,
      sampleName: args.sampleName,
      problemId: args.problemId,
      layout: args.layout,
      variant,
      model,
      effort,
      intent: args.intent,
      uptoSeq: args.events.reduce((m, e) => Math.max(m, e.seq), 0),
      imageDataUrl: snap.dataUrl,
      scale: snap.scale,
      imageSize: snap.size,
      refMap: snap.refMap,
      gridCell: cell,
      status: "pending",
      grades: {},
    };
    setChecks((prev) => [record, ...prev]);
    try {
      const res = await fetch("/api/prototype/handwriting-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          effort,
          variant,
          intent: args.intent,
          problemText: prob.text,
          correctAnswer: prob.correctAnswer,
          imageBase64: snap.dataUrl.replace(/^data:image\/png;base64,/, ""),
          refs: Object.keys(snap.refMap),
        }),
      });
      const body = await res.json();
      setChecks((prev) =>
        prev.map((c) =>
          c.id !== id
            ? c
            : body.error
              ? { ...c, status: "error", error: body.error, latencyMs: body.latencyMs }
              : {
                  ...c,
                  status: "done",
                  result: body.result,
                  latencyMs: body.latencyMs,
                  inputTokens: body.usage?.input_tokens,
                  outputTokens: body.usage?.output_tokens,
                },
        ),
      );
    } catch (err) {
      setChecks((prev) => prev.map((c) => (c.id === id ? { ...c, status: "error", error: String(err) } : c)));
    }
    return id;
  }

  async function checkCurrent(intent: Intent) {
    const id = await runCheck({ intent, events, problemId, sampleName: loadedSample, layout });
    setActiveCheckId(id);
  }

  async function checkAllSamples() {
    if (!samples.length) return;
    if (!confirm(`Run ${samples.length} Checks with ${model} / variant ${variantKey}? Each is a billed API call.`)) return;
    for (const s of samples) {
      await runCheck({ intent: "verify", events: s.events, problemId: s.problemId, sampleName: s.name, layout: s.layout });
    }
  }

  function grade(id: number, patch: Grades) {
    setChecks((prev) => prev.map((c) => (c.id === id ? { ...c, grades: { ...c.grades, ...patch } } : c)));
  }

  // ----- samples & export -----
  function saveSample() {
    const n = samples.filter((s) => s.problemId === problemId).length + 1;
    const name = `${problemId}-${n}`;
    setSamples((prev) => [...prev, { name, problemId, layout, events }]);
    setLoadedSample(name);
  }

  function loadSample(s: Sample) {
    setProblemId(s.problemId);
    setLayout(s.layout);
    setLoadedSample(s.name);
    resetCanvas(s.events);
  }

  function exportJson() {
    const data = {
      prototype: "handwriting",
      exportedAt: new Date().toISOString(),
      samples,
      checks: checks.map((c) => (keepImagesInExport ? c : { ...c, imageDataUrl: "" })),
    };
    const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "PROTOTYPE-handwriting-results.json";
    a.click();
  }

  async function importJson(file: File) {
    const data = JSON.parse(await file.text());
    setSamples(data.samples ?? []);
    const imported: CheckRecord[] = data.checks ?? [];
    setChecks(imported);
    checkIdRef.current = imported.reduce((m, c) => Math.max(m, c.id), 0);
  }

  // ----- tallies -----
  const tallies = useMemo(() => {
    const groups = new Map<string, CheckRecord[]>();
    for (const c of checks.filter((c) => c.status === "done")) {
      const k = `${c.variant} · ${c.model} · ${c.effort}`;
      groups.set(k, [...(groups.get(k) ?? []), c]);
    }
    const pct = (num: number, den: number) => (den ? `${Math.round((100 * num) / den)}% (${num}/${den})` : "—");
    return [...groups.entries()].map(([k, cs]) => {
      const r = cs.filter((c) => c.grades.reading);
      const p = cs.filter((c) => c.grades.pointer && c.grades.pointer !== "n/a");
      const v = cs.filter((c) => c.grades.verdict);
      const f = cs.filter((c) => c.grades.finalRead && c.grades.finalRead !== "n/a");
      const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0);
      return {
        k,
        n: cs.length,
        readingAll: pct(r.filter((c) => c.grades.reading === "all").length, r.length),
        readingUsable: pct(r.filter((c) => c.grades.reading !== "wrong").length, r.length),
        pointer: pct(p.filter((c) => c.grades.pointer === "right").length, p.length),
        verdict: pct(v.filter((c) => c.grades.verdict === "right").length, v.length),
        finalRead: pct(f.filter((c) => c.grades.finalRead === "right").length, f.length),
        latency: `${(avg(cs.map((c) => c.latencyMs ?? 0)) / 1000).toFixed(1)}s`,
        tokens: `${avg(cs.map((c) => c.inputTokens ?? 0))} in / ${avg(cs.map((c) => c.outputTokens ?? 0))} out`,
      };
    });
  }, [checks]);

  const ann = activeCheck?.result?.annotation;

  // ---------- render ----------
  return (
    <div className="mx-auto max-w-[1500px] p-4 pb-24 text-sm">
      <div className="mb-3 rounded border border-amber-400 bg-amber-50 p-2 text-amber-900">
        PROTOTYPE (throwaway, dev-only). Does Claude vision read handwritten Work and point at the right spot? Variant{" "}
        <b>{variantKey}</b>: {variant === "regions" ? "numbered stroke Regions" : "lettered grid"}. Switch with ← →.
      </div>

      {/* controls */}
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <label>
          Problem{" "}
          <select
            value={problemId}
            onChange={(e) => {
              setProblemId(e.target.value);
              setLoadedSample(null);
              resetCanvas();
            }}
            className="rounded border px-1"
          >
            {PROTOTYPE_PROBLEMS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.id} ({p.layoutHint})
              </option>
            ))}
          </select>
        </label>
        <label>
          Layout tag{" "}
          <select value={layout} onChange={(e) => setLayout(e.target.value)} className="rounded border px-1">
            {LAYOUTS.map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </label>
        <label>
          Model{" "}
          <select value={model} onChange={(e) => setModel(e.target.value)} className="rounded border px-1">
            {MODELS.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <label>
          Effort{" "}
          <select
            value={effort}
            onChange={(e) => setEffort(e.target.value as typeof effort)}
            className="rounded border px-1"
          >
            <option>low</option>
            <option>medium</option>
            <option>high</option>
          </select>
        </label>
        {variant === "regions" ? (
          <label>
            Cluster gap {gap}px{" "}
            <input type="range" min={4} max={80} value={gap} onChange={(e) => setGap(Number(e.target.value))} />
          </label>
        ) : (
          <label>
            Grid cell {cell}px{" "}
            <input type="range" min={40} max={160} step={10} value={cell} onChange={(e) => setCell(Number(e.target.value))} />
          </label>
        )}
        <label>
          <input type="checkbox" checked={showMarks} onChange={(e) => setShowMarks(e.target.checked)} /> show marks
        </label>
        <label>
          <input type="checkbox" checked={penOnly} onChange={(e) => setPenOnly(e.target.checked)} /> pen only (ignore
          touch)
        </label>
      </div>

      <div className="flex gap-4">
        {/* canvas column */}
        <div>
          <div className="mb-2 flex flex-wrap gap-2">
            <button className={`rounded border px-2 py-1 ${tool === "pen" ? "bg-black text-white" : ""}`} onClick={() => setTool("pen")}>
              Pen
            </button>
            <button className={`rounded border px-2 py-1 ${tool === "eraser" ? "bg-black text-white" : ""}`} onClick={() => setTool("eraser")}>
              Eraser
            </button>
            <button
              className="rounded border px-2 py-1"
              onClick={() => {
                const last = [...strokes].sort((a, b) => b.id - a.id)[0];
                if (last) append({ kind: "stroke_erased", strokeIds: [last.id] });
              }}
            >
              Undo
            </button>
            <button className="rounded border px-2 py-1" onClick={() => append({ kind: "cleared" })}>
              Clear
            </button>
            <button className="rounded border px-2 py-1" onClick={() => setHeight((h) => h + 400)}>
              + space
            </button>
            <span className="mx-2 border-l" />
            <button className="rounded bg-blue-600 px-3 py-1 text-white" onClick={() => checkCurrent("verify")}>
              Check my work
            </button>
            <button className="rounded bg-blue-600 px-3 py-1 text-white" onClick={() => checkCurrent("stuck")}>
              I&apos;m stuck
            </button>
            <button className="rounded bg-blue-600 px-3 py-1 text-white" onClick={() => checkCurrent("final")}>
              Final answer
            </button>
            <span className="mx-2 border-l" />
            <button className="rounded border px-2 py-1" onClick={saveSample}>
              Save as sample
            </button>
          </div>

          <div className="relative" style={{ width: WIDTH }}>
            <canvas
              ref={canvasRef}
              style={{ width: WIDTH, height, touchAction: "none", cursor: tool === "eraser" ? "cell" : "crosshair" }}
              className="rounded border shadow-sm"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
            />
            {ann && annotationAnchor && (
              <div
                className="absolute w-64 rounded-lg border border-orange-400 bg-white p-3 shadow-lg"
                style={{
                  left: Math.min(annotationAnchor.x + annotationAnchor.w + 16, WIDTH - 260),
                  top: annotationAnchor.y,
                }}
              >
                <div className="mb-1 text-xs text-gray-500">
                  Annotation on {activeCheck?.variant === "regions" ? `Region ${ann.ref}` : `cell ${ann.ref}`}
                </div>
                {activeCheck?.intent === "final" && activeCheck.result?.finalAnswerRead && (
                  <div className="mb-2">
                    I read <b>{activeCheck.result.finalAnswerRead}</b>. Is that right?
                  </div>
                )}
                <div>{ann.message}</div>
                <div className="mt-2 flex flex-wrap gap-1">
                  {ann.suggestedReplies.map((r) => (
                    <span key={r} className="rounded-full border px-2 py-0.5 text-xs">
                      {r}
                    </span>
                  ))}
                </div>
                <button className="mt-2 text-xs text-gray-500 underline" onClick={() => setActiveCheckId(null)}>
                  dismiss
                </button>
              </div>
            )}
          </div>
        </div>

        {/* state + results column */}
        <div className="min-w-0 flex-1 space-y-4">
          <section className="rounded border p-2">
            <h3 className="font-semibold">State</h3>
            <div>
              sample: {loadedSample ?? "(unsaved)"} · events: {events.length} · visible strokes: {strokes.length} ·
              Regions: {regions.length}
            </div>
            <div className="mt-1 max-h-28 overflow-auto font-mono text-xs text-gray-600">
              {events.slice(-8).map((e) => (
                <div key={e.seq}>
                  #{e.seq} {e.kind}
                  {e.kind === "stroke_added" && ` id=${e.stroke.id} pts=${e.stroke.points.length}`}
                  {e.kind === "stroke_erased" && ` ids=${e.strokeIds.join(",")}`}
                </div>
              ))}
            </div>
          </section>

          <section className="rounded border p-2">
            <h3 className="font-semibold">Samples ({samples.length})</h3>
            <div className="flex flex-wrap gap-1">
              {samples.map((s) => (
                <span key={s.name} className="inline-flex items-center gap-1 rounded border px-1">
                  <button onClick={() => loadSample(s)} className="underline">
                    {s.name}
                  </button>
                  <span className="text-xs text-gray-500">{s.layout}</span>
                  <button onClick={() => setSamples((prev) => prev.filter((x) => x.name !== s.name))}>×</button>
                </span>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button className="rounded border px-2 py-1" onClick={checkAllSamples} disabled={!samples.length}>
                Check all samples (current variant/model)
              </button>
              <button className="rounded border px-2 py-1" onClick={exportJson}>
                Export JSON
              </button>
              <label className="text-xs">
                <input type="checkbox" checked={keepImagesInExport} onChange={(e) => setKeepImagesInExport(e.target.checked)} />{" "}
                include snapshots
              </label>
              <label className="cursor-pointer rounded border px-2 py-1">
                Import JSON
                <input
                  type="file"
                  accept="application/json"
                  className="hidden"
                  onChange={(e) => e.target.files?.[0] && importJson(e.target.files[0])}
                />
              </label>
            </div>
          </section>

          <section className="rounded border p-2">
            <h3 className="font-semibold">Tallies (graded Checks only)</h3>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left">
                  <th>variant · model · effort</th>
                  <th>n</th>
                  <th>reading perfect</th>
                  <th>reading usable</th>
                  <th>pointer right</th>
                  <th>verdict right</th>
                  <th>final read right</th>
                  <th>latency</th>
                  <th>tokens</th>
                </tr>
              </thead>
              <tbody>
                {tallies.map((t) => (
                  <tr key={t.k}>
                    <td>{t.k}</td>
                    <td>{t.n}</td>
                    <td>{t.readingAll}</td>
                    <td>{t.readingUsable}</td>
                    <td>{t.pointer}</td>
                    <td>{t.verdict}</td>
                    <td>{t.finalRead}</td>
                    <td>{t.latency}</td>
                    <td>{t.tokens}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="space-y-3">
            <h3 className="font-semibold">Checks ({checks.length})</h3>
            {checks.map((c) => (
              <CheckCard
                key={c.id}
                c={c}
                active={c.id === activeCheckId}
                onShow={() => setActiveCheckId(c.id)}
                onGrade={(g) => grade(c.id, g)}
                onHoverRef={(ref) => setHoverRef(ref ? { checkId: c.id, ref } : null)}
              />
            ))}
          </section>
        </div>
      </div>

      <PrototypeSwitcher variants={VARIANTS} current={variantKey} />
    </div>
  );
}

function GradeButtons<T extends string>(props: {
  label: string;
  options: T[];
  value?: T;
  onPick: (v: T) => void;
}) {
  return (
    <div className="flex items-center gap-1">
      <span className="w-24 text-gray-600">{props.label}</span>
      {props.options.map((o) => (
        <button
          key={o}
          onClick={() => props.onPick(o)}
          className={`rounded border px-2 py-0.5 text-xs ${props.value === o ? "bg-black text-white" : ""}`}
        >
          {o}
        </button>
      ))}
    </div>
  );
}

function CheckCard(props: {
  c: CheckRecord;
  active: boolean;
  onShow: () => void;
  onGrade: (g: Grades) => void;
  onHoverRef: (ref: string | null) => void;
}) {
  const { c } = props;
  const r = c.result;
  return (
    <div className={`rounded border p-2 ${props.active ? "border-orange-400" : ""}`}>
      <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600">
        <b className="text-black">#{c.id}</b> {c.intent} · {c.variant} · {c.model} · {c.effort} ·{" "}
        {c.sampleName ?? c.problemId} · {c.layout} · up to seq {c.uptoSeq} · snapshot {c.imageSize.w}×{c.imageSize.h} (ink
        at {c.scale.toFixed(2)}× CSS px)
        {c.latencyMs !== undefined && ` · ${(c.latencyMs / 1000).toFixed(1)}s`}
        {c.inputTokens !== undefined && ` · ${c.inputTokens} in / ${c.outputTokens} out`}
        <button className="underline" onClick={props.onShow}>
          show on canvas
        </button>
      </div>
      {c.status === "pending" && <div className="mt-1">Checking…</div>}
      {c.status === "error" && <div className="mt-1 text-red-600">{c.error}</div>}
      {r && (
        <div className="mt-2 grid grid-cols-[1fr_200px] gap-3">
          <div className="space-y-2">
            <div>
              verdict: <b>{r.verdict}</b>
              {r.mistakeRefs.length > 0 && ` at ${r.mistakeRefs.join(", ")}`}
              {r.mistakeExplanation && <span className="text-gray-600"> — {r.mistakeExplanation}</span>}
            </div>
            {r.understanding && <div className="text-gray-700">markup → {r.understanding}</div>}
            {r.finalAnswerRead && (
              <div>
                final answer read: <b>{r.finalAnswerRead}</b> ({String(r.finalAnswerCorrect)})
              </div>
            )}
            <table className="w-full text-xs">
              <tbody>
                {r.transcription.map((t, i) => (
                  <tr
                    key={`${t.ref}-${i}`}
                    onMouseEnter={() => props.onHoverRef(t.ref)}
                    onMouseLeave={() => props.onHoverRef(null)}
                    className="hover:bg-yellow-100"
                  >
                    <td className="w-10 font-mono">{t.ref}</td>
                    <td className="font-mono">{t.reads}</td>
                    <td className="w-14 text-gray-500">{t.isMarkup ? "markup" : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {r.annotation && (
              <div className="rounded bg-orange-50 p-2">
                <span className="text-xs text-gray-500">annotation @ {r.annotation.ref}: </span>
                {r.annotation.message}
              </div>
            )}
            <div className="space-y-1 border-t pt-2">
              <GradeButtons
                label="Reading"
                options={["all", "minor", "wrong"] as ("all" | "minor" | "wrong")[]}
                value={c.grades.reading}
                onPick={(v) => props.onGrade({ reading: v })}
              />
              <GradeButtons
                label="Pointer"
                options={["right", "wrong", "n/a"] as ("right" | "wrong" | "n/a")[]}
                value={c.grades.pointer}
                onPick={(v) => props.onGrade({ pointer: v })}
              />
              <GradeButtons
                label="Verdict"
                options={["right", "wrong"] as ("right" | "wrong")[]}
                value={c.grades.verdict}
                onPick={(v) => props.onGrade({ verdict: v })}
              />
              <GradeButtons
                label="Final read"
                options={["right", "wrong", "n/a"] as ("right" | "wrong" | "n/a")[]}
                value={c.grades.finalRead}
                onPick={(v) => props.onGrade({ finalRead: v })}
              />
            </div>
          </div>
          {c.imageDataUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={c.imageDataUrl} alt="snapshot sent to Claude" className="w-full rounded border" />
          )}
        </div>
      )}
    </div>
  );
}
