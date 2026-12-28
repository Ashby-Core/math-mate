"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/app/components/ui/button";
import { replay, strokesAt, undoActions, type Point, type Stroke } from "@/lib/work";
import { drawProblem, drawStroke, problemBottom, WIDTH } from "./draw";
import { createPointerGate, type PointerKind } from "./pointerGate";
import { useWorkLog } from "./useWorkLog";
import type { SyncStatus } from "./workSync";

const PEN_WIDTH = 2.5;
const ERASER_RADIUS = 12;
/** One tall canvas would pass browser size limits, so it is drawn in tiles. */
const TILE_HEIGHT = 600;
/** Blank space kept below the lowest ink, so the Canvas never runs out. */
const ROOM_BELOW = 700;
/** The pointer event `buttons` bit for a stylus's eraser end. */
const ERASER_BUTTON = 32;

const STATUS_TEXT: Record<SyncStatus, string> = {
  saved: "Saved",
  saving: "Saving…",
  offline: "Offline: your Work is kept on this device",
  conflict: "This Problem was written on somewhere else. Reload to continue.",
  inactive: "This Session is over, so new Work isn't being saved.",
};

type InProgress = { erasing: boolean; points: Point[]; tool: PointerKind };

export default function CanvasTutor({ problemId }: { problemId: string }) {
  const [tool, setTool] = useState<"pen" | "eraser">("pen");
  const [scale, setScale] = useState(1);

  const surfaceRef = useRef<HTMLDivElement>(null);
  const tilesRef = useRef<(HTMLCanvasElement | null)[]>([]);
  const drawingRef = useRef<InProgress | null>(null);
  const gateRef = useRef(createPointerGate());
  const panRef = useRef(new Map<number, number>());
  const strokesRef = useRef<Stroke[]>([]);
  const commitRef = useRef(() => {});

  const { session, events, eventsRef, append, syncStatus, error, retry } = useWorkLog(
    problemId,
    () => commitRef.current(),
  );

  const strokes = useMemo(() => replay(events), [events]);
  strokesRef.current = strokes;
  const problem = session?.problem.questionContent ?? "";
  const readOnly =
    session?.status !== "active" || syncStatus === "conflict" || syncStatus === "inactive";

  const tileCount = useMemo(() => {
    const measure = typeof document === "undefined" ? null : document.createElement("canvas");
    const top = measure ? problemBottom(measure.getContext("2d")!, problem) : 0;
    const inkBottom = strokes.reduce(
      (low, s) => s.points.reduce((m, p) => Math.max(m, p.y), low),
      top,
    );
    return Math.ceil((inkBottom + ROOM_BELOW) / TILE_HEIGHT);
  }, [strokes, problem]);

  /** Runs `draw` on every tile, in Canvas units. */
  const onTiles = useCallback((draw: (ctx: CanvasRenderingContext2D) => void) => {
    tilesRef.current.forEach((canvas, i) => {
      const ctx = canvas?.getContext("2d");
      if (!ctx) return;
      const k = canvas!.width / WIDTH;
      ctx.setTransform(k, 0, 0, k, 0, -i * TILE_HEIGHT * k);
      draw(ctx);
    });
  }, []);

  const redraw = useCallback(() => {
    const dpr = window.devicePixelRatio || 1;
    tilesRef.current.forEach((canvas) => {
      if (!canvas) return;
      // Setting the size also clears the tile.
      canvas.width = Math.round(WIDTH * scale * dpr);
      canvas.height = Math.round(TILE_HEIGHT * scale * dpr);
    });
    const current = drawingRef.current;
    onTiles((ctx) => {
      drawProblem(ctx, problem);
      strokesRef.current.forEach((s) => drawStroke(ctx, s));
      if (current && !current.erasing) {
        drawStroke(ctx, { points: current.points, width: PEN_WIDTH });
      }
    });
  }, [scale, problem, onTiles]);

  useEffect(redraw, [redraw, strokes, tileCount]);

  const loaded = session !== null;
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const observer = new ResizeObserver(([entry]) => setScale(entry.contentRect.width / WIDTH));
    observer.observe(surface);
    return () => observer.disconnect();
  }, [loaded]);

  function toPoint(e: PointerEvent): Point {
    const rect = surfaceRef.current!.getBoundingClientRect();
    const k = rect.width / WIDTH;
    return {
      x: (e.clientX - rect.left) / k,
      y: (e.clientY - rect.top) / k,
      t: Math.round(performance.timeOrigin + e.timeStamp),
      p: e.pressure || 0.5,
    };
  }

  function eraseAt(at: Point) {
    // Read the log, not the last render: several moves can land between renders.
    const hit = strokesAt(replay(eventsRef.current), at, ERASER_RADIUS);
    if (hit.length) append([{ kind: "stroke_erased", strokeIds: hit }]);
  }

  /** Ends the stroke in progress and adds it to the log. */
  function commit() {
    const current = drawingRef.current;
    drawingRef.current = null;
    if (!current || current.erasing) return;
    const lastId = eventsRef.current.reduce(
      (max, e) => (e.kind === "stroke_added" ? Math.max(max, e.stroke.id) : max),
      0,
    );
    const { points, tool } = current;
    append([{ kind: "stroke_added", stroke: { id: lastId + 1, points, width: PEN_WIDTH, tool } }]);
  }
  commitRef.current = commit;

  function onPointerDown(e: React.PointerEvent) {
    const kind = e.pointerType as PointerKind;
    if (kind === "mouse" && e.button !== 0) return;
    const action = gateRef.current.down(e.pointerId, kind, e.timeStamp);
    if (kind === "touch") panRef.current.set(e.pointerId, e.clientY);
    if (action === "ignore") return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);

    if (action !== "draw") {
      drawingRef.current = null;
      redraw();
    }
    if (action === "pan" || readOnly) return;

    const erasing = tool === "eraser" || (e.buttons & ERASER_BUTTON) !== 0;
    const point = toPoint(e.nativeEvent);
    drawingRef.current = { erasing, points: [point], tool: kind };
    if (erasing) eraseAt(point);
  }

  function onPointerMove(e: React.PointerEvent) {
    if (e.pointerType === "pen") gateRef.current.penSeen(e.timeStamp);
    const lastY = panRef.current.get(e.pointerId);
    if (lastY !== undefined) panRef.current.set(e.pointerId, e.clientY);

    const role = gateRef.current.role(e.pointerId);
    if (role === "pan" && lastY !== undefined) {
      // Each of the two fingers contributes half of the scroll.
      window.scrollBy(0, (lastY - e.clientY) / 2);
      return;
    }
    const current = drawingRef.current;
    if (role !== "draw" || !current) return;

    const coalesced = e.nativeEvent.getCoalescedEvents?.() ?? [];
    const points = (coalesced.length ? coalesced : [e.nativeEvent]).map(toPoint);
    if (current.erasing) {
      points.forEach(eraseAt);
      return;
    }
    const segment = [current.points[current.points.length - 1], ...points];
    current.points.push(...points);
    onTiles((ctx) => drawStroke(ctx, { points: segment, width: PEN_WIDTH }));
  }

  function onPointerEnd(e: React.PointerEvent) {
    if (gateRef.current.role(e.pointerId) === "draw") commit();
    gateRef.current.up(e.pointerId, e.timeStamp);
    panRef.current.delete(e.pointerId);
  }

  if (error) {
    return (
      <div className="mx-auto max-w-md p-8 text-center">
        <p className="mb-4 text-sm text-gray-700">{error}</p>
        <Button onClick={retry}>Try again</Button>
      </div>
    );
  }
  if (!session) return <p className="p-8 text-center text-sm text-gray-500">Loading…</p>;

  return (
    <main className="mx-auto max-w-[880px] px-2 pb-8">
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 bg-gray-50 py-2">
        {(["pen", "eraser"] as const).map((t) => (
          <Button
            key={t}
            size="sm"
            variant={tool === t ? "default" : "outline"}
            aria-pressed={tool === t}
            disabled={readOnly}
            onClick={() => setTool(t)}
          >
            {t === "pen" ? "Pen" : "Eraser"}
          </Button>
        ))}
        <Button
          size="sm"
          variant="outline"
          disabled={readOnly || undoActions(events).length === 0}
          onClick={() => append(undoActions(eventsRef.current))}
        >
          Undo
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={readOnly || strokes.length === 0}
          onClick={() => append([{ kind: "cleared" }])}
        >
          Clear
        </Button>
        <span role="status" className="ml-auto text-xs text-gray-500">
          {session.status === "active" ? STATUS_TEXT[syncStatus] : "This Session is over."}
        </span>
      </div>

      <h1 className="sr-only">{problem}</h1>
      <div
        ref={surfaceRef}
        aria-label="Canvas"
        className="touch-none select-none overflow-hidden rounded border bg-white shadow-sm [-webkit-touch-callout:none]"
        style={{ cursor: tool === "eraser" ? "cell" : "crosshair" }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onContextMenu={(e) => e.preventDefault()}
      >
        {Array.from({ length: tileCount }, (_, i) => (
          <canvas
            key={i}
            ref={(el) => {
              tilesRef.current[i] = el;
            }}
            className="block w-full"
            style={{ height: TILE_HEIGHT * scale }}
          />
        ))}
      </div>
    </main>
  );
}
