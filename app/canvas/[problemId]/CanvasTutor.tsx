"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { Button } from "@/app/components/ui/button";
import type { CheckIntent } from "@/app/tutor/check";
import {
  clusterRegions,
  itemBounds,
  itemsAt,
  nextItemId,
  isResolved,
  replay,
  undoActions,
  unionRects,
  type Point,
  type StrokeTool,
  type WorkItem,
} from "@/lib/work";
import AnnotationNotes from "./AnnotationNotes";
import {
  drawHighlight,
  drawItem,
  drawProblem,
  drawRegions,
  drawStroke,
  problemBottom,
  WIDTH,
} from "./draw";
import ListedNotes from "./ListedNotes";
import { createPointerGate } from "./pointerGate";
import ReadBackPrompt from "./ReadBackPrompt";
import { renderSnapshot } from "./renderSnapshot";
import { useFinalAnswer } from "./useFinalAnswer";
import { placeTypedMath } from "./typedMath";
import { useTutor } from "./useTutor";
import { useWorkLog } from "./useWorkLog";
import type { SyncStatus } from "./workSync";

/** MathLive only runs in a browser, so it is left out of the server build. */
const TypedMathComposer = dynamic(() => import("./TypedMathComposer"), { ssr: false });

const PEN_WIDTH = 2.5;
const ERASER_RADIUS = 12;
/** One tall canvas would pass browser size limits, so it is drawn in tiles. */
const TILE_HEIGHT = 600;
/** Blank space kept below the lowest ink, so the Canvas never runs out. */
const ROOM_BELOW = 700;
/** The pointer event `buttons` bit for a stylus's eraser end. */
const ERASER_BUTTON = 32;

const TOOL_LABELS = { pen: "Pen", eraser: "Eraser", math: "Type math" };
type Tool = keyof typeof TOOL_LABELS;
const CURSORS: Record<Tool, string> = { pen: "crosshair", eraser: "cell", math: "text" };

const STATUS_TEXT: Record<SyncStatus, string> = {
  saved: "Saved",
  saving: "Saving…",
  offline: "Offline: your Work is kept on this device",
  conflict: "Adding Work written on another device…",
  inactive: "This Session is over, so new Work isn't being saved.",
};

/** A pen stroke or an eraser swipe that hasn't been lifted yet. */
type InProgress = { erasing: boolean; erased: Set<number>; points: Point[]; tool: StrokeTool };

export default function CanvasTutor({ problemId }: { problemId: string }) {
  const [tool, setTool] = useState<Tool>("pen");
  /** The spot an expression is being typed for, in Canvas units. */
  const [typingAt, setTypingAt] = useState<{ x: number; y: number } | null>(null);
  const [scale, setScale] = useState(1);
  const [showRegions, setShowRegions] = useState(false);

  const surfaceRef = useRef<HTMLDivElement>(null);
  const tilesRef = useRef<(HTMLCanvasElement | null)[]>([]);
  const drawingRef = useRef<InProgress | null>(null);
  const gateRef = useRef(createPointerGate());
  const panRef = useRef(new Map<number, number>());
  const workRef = useRef<WorkItem[]>([]);
  const commitRef = useRef(() => {});

  const { session, events, eventsRef, append, saveAll, syncStatus, error, retry } = useWorkLog(
    problemId,
    () => commitRef.current(),
  );

  const work = useMemo(() => replay(events), [events]);
  workRef.current = work;
  const problem = session?.problem.questionContent ?? "";
  const finalAnswer = useFinalAnswer({ session, saveAll });
  const active = session?.status === "active" && !finalAnswer.completed;
  const readOnly = !active || syncStatus === "conflict" || syncStatus === "inactive";

  const {
    greeting,
    annotations,
    message,
    checking,
    check,
    replyingTo,
    replyFailure,
    reply,
  } = useTutor({
    session,
    problem,
    eventsRef,
    saveAll,
    onReadBack: finalAnswer.setReadBack,
  });
  const busy = checking || finalAnswer.answering;
  const { readBack } = finalAnswer;
  // Numbered before erased ones are set aside, so a note keeps its number.
  const numbered = useMemo(
    () =>
      annotations
        .filter((note) => note.anchoredItemIds.length > 0)
        .map((note, index) => ({ ...note, number: index + 1 })),
    [annotations],
  );
  // Each note with the box around whatever is left of the Work it points at.
  const anchored = useMemo(
    () =>
      numbered.flatMap((note) => {
        const remaining = work.filter((item) => note.anchoredItemIds.includes(item.id));
        if (!remaining.length) return [];
        return [{ ...note, bounds: unionRects(remaining.map(itemBounds)) }];
      }),
    [numbered, work],
  );
  const resolved = numbered
    .filter((note) => isResolved(note.anchoredItemIds, work))
    .map((note) => ({ ...note, title: `Note ${note.number} (resolved)` }));
  const unanchored = annotations
    .filter((note) => note.anchoredItemIds.length === 0)
    .map((note) => ({ ...note, title: "Tutor note" }));
  const [openId, setOpenId] = useState<string | null>(null);
  const newestId = annotations.at(-1)?.id ?? null;
  useEffect(() => setOpenId(newestId), [newestId]);
  const highlighted = useMemo(
    () => new Set(anchored.find((note) => note.id === openId)?.anchoredItemIds),
    [anchored, openId],
  );

  const regions = useMemo(
    () => (showRegions ? clusterRegions(work) : []),
    [showRegions, work],
  );
  const snapshot = useMemo(
    () => (showRegions ? renderSnapshot(events, events.at(-1)?.seq ?? 0, problem) : null),
    [showRegions, events, problem],
  );

  const tileCount = useMemo(() => {
    const measure = typeof document === "undefined" ? null : document.createElement("canvas");
    const top = measure ? problemBottom(measure.getContext("2d")!, problem) : 0;
    const inkBottom = work.map(itemBounds).reduce(
      (lowest, bounds) => Math.max(lowest, bounds.y + bounds.h),
      top,
    );
    return Math.ceil((inkBottom + ROOM_BELOW) / TILE_HEIGHT);
  }, [work, problem]);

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
      workRef.current.forEach((item) => {
        if (highlighted.has(item.id) && !current?.erased.has(item.id)) drawHighlight(ctx, item);
      });
      workRef.current.forEach((item) => {
        if (!current?.erased.has(item.id)) drawItem(ctx, item);
      });
      if (current && !current.erasing) {
        drawStroke(ctx, { points: current.points, width: PEN_WIDTH });
      }
      drawRegions(ctx, regions);
    });
  }, [scale, problem, regions, highlighted, onTiles]);

  useEffect(redraw, [redraw, work, tileCount]);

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

  /** Hides what the eraser touches; the whole swipe is logged as one erase. */
  function eraseAt(swipe: InProgress, at: Point) {
    const left = workRef.current.filter((item) => !swipe.erased.has(item.id));
    const hit = itemsAt(left, at, ERASER_RADIUS);
    if (!hit.length) return;
    hit.forEach((id) => swipe.erased.add(id));
    redraw();
  }

  /** Ends the stroke or swipe in progress and adds it to the log. */
  function commit() {
    const current = drawingRef.current;
    drawingRef.current = null;
    if (!current) return;
    if (current.erasing) {
      const strokeIds = [...current.erased];
      if (strokeIds.length) append([{ kind: "stroke_erased", strokeIds }]);
      return;
    }
    const { points, tool } = current;
    const id = nextItemId(eventsRef.current);
    append([{ kind: "stroke_added", stroke: { id, points, width: PEN_WIDTH, tool } }]);
  }
  commitRef.current = commit;

  function placeTyped(latex: string): boolean {
    const placed = typingAt && placeTypedMath(latex, typingAt, WIDTH);
    if (!placed) return false;
    append([{ kind: "typed_added", item: { id: nextItemId(eventsRef.current), ...placed } }]);
    setTypingAt(null);
    return true;
  }

  /** Asks for a Check of the Work, including a stroke not yet lifted. */
  function ask(intent: CheckIntent) {
    commit();
    finalAnswer.clear();
    void check(intent);
  }

  function onPointerDown(e: React.PointerEvent) {
    const kind = e.pointerType as StrokeTool;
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
    setOpenId(null);

    const erasing = tool === "eraser" || (e.buttons & ERASER_BUTTON) !== 0;
    const point = toPoint(e.nativeEvent);
    // Clicking again while typing moves the expression, keeping what was typed.
    if (tool === "math" && !erasing) return setTypingAt({ x: point.x, y: point.y });
    drawingRef.current = { erasing, erased: new Set(), points: [point], tool: kind };
    if (erasing) eraseAt(drawingRef.current, point);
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
      points.forEach((p) => eraseAt(current, p));
      return;
    }
    const segment = [current.points[current.points.length - 1], ...points];
    current.points.push(...points);
    onTiles((ctx) => drawStroke(ctx, { points: segment, width: PEN_WIDTH }));
  }

  function onPointerEnd(e: React.PointerEvent) {
    if (gateRef.current.role(e.pointerId) === "draw") {
      // A cancelled touch is one the device decided wasn't writing (a palm).
      if (e.type === "pointercancel" && e.pointerType === "touch") {
        drawingRef.current = null;
        redraw();
      } else commit();
    }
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

  const threadControls = {
    canReply: active,
    busy: busy || replyingTo !== null,
    replyingTo,
    failure: replyFailure,
    onReply: reply,
  };

  return (
    <main className="mx-auto max-w-[880px] px-2 pb-8">
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 bg-gray-50 py-2">
        {(Object.keys(TOOL_LABELS) as Tool[]).map((option) => (
          <Button
            key={option}
            size="sm"
            variant={tool === option ? "default" : "outline"}
            aria-pressed={tool === option}
            disabled={readOnly}
            onClick={() => {
              setTool(option);
              setTypingAt(null);
            }}
          >
            {TOOL_LABELS[option]}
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
          disabled={readOnly || work.length === 0}
          onClick={() => append([{ kind: "cleared" }])}
        >
          Clear
        </Button>
        <Button
          size="sm"
          variant={showRegions ? "default" : "outline"}
          aria-pressed={showRegions}
          onClick={() => setShowRegions((shown) => !shown)}
        >
          Show Regions
        </Button>
        <Button size="sm" disabled={readOnly || busy || typingAt !== null} onClick={() => ask("verify")}>
          Check my work
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={readOnly || busy || typingAt !== null}
          onClick={() => ask("stuck")}
        >
          I&apos;m stuck
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={readOnly || busy || typingAt !== null}
          onClick={() => ask("final_answer")}
        >
          Mark Final Answer
        </Button>
        <span role="status" className="ml-auto text-xs text-gray-500">
          {busy
            ? "The Tutor is looking…"
            : active
              ? STATUS_TEXT[syncStatus]
              : "This Session is over."}
        </span>
      </div>

      <h1 className="sr-only">{problem}</h1>
      <div aria-live="polite" className="mb-2 space-y-2 text-sm text-gray-800">
        {[greeting, message, finalAnswer.response, finalAnswer.failure].map(
          (text, index) =>
            text && (
              <p key={index} className="rounded border border-amber-300 bg-amber-50 p-2">
                {text}
              </p>
            ),
        )}
        {active && readBack && (
          <ReadBackPrompt
            key={readBack.checkId}
            value={readBack.value}
            disabled={readOnly || busy}
            onConfirm={() =>
              void finalAnswer.answer({ checkId: readBack.checkId, confirm: true })
            }
            onTyped={(value) => void finalAnswer.answer({ checkId: readBack.checkId, value })}
          />
        )}
        {finalAnswer.completed && (
          <p className="rounded border border-green-300 bg-green-50 p-2 font-medium">
            Problem complete.
          </p>
        )}
      </div>
      <div className="mb-2 space-y-2 text-sm text-gray-800">
        <ListedNotes notes={unanchored} expandedId={newestId} controls={threadControls} />
        <ListedNotes
          notes={resolved}
          expandedId={null}
          controls={{ ...threadControls, canReply: false }}
        />
      </div>
      <div className="relative">
        <AnnotationNotes
          notes={anchored}
          scale={scale}
          openId={openId}
          onOpen={setOpenId}
          controls={threadControls}
        />
        {typingAt && !readOnly && (
          <TypedMathComposer
            left={typingAt.x * scale}
            top={typingAt.y * scale + 24}
            onPlace={placeTyped}
            onCancel={() => setTypingAt(null)}
          />
        )}
        <div
          ref={surfaceRef}
          aria-label="Canvas"
          className="touch-none select-none overflow-hidden rounded border bg-white shadow-sm [-webkit-touch-callout:none]"
          style={{ cursor: CURSORS[tool] }}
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
      </div>

      {snapshot && (
        <section aria-label="Snapshot preview" className="mt-4 space-y-3 text-xs text-gray-500">
          <p>
            Snapshot up to event {snapshot.seq}, renderer version {snapshot.rendererVersion},{" "}
            {snapshot.regions.length} Regions
          </p>
          {snapshot.tiles.map((tile, i) => (
            <figure key={i}>
              <figcaption>
                Tile {i + 1}: {tile.width}×{tile.height}
              </figcaption>
              {/* eslint-disable-next-line @next/next/no-img-element -- a data URL */}
              <img src={tile.url} alt={`Snapshot tile ${i + 1}`} className="w-full border" />
            </figure>
          ))}
        </section>
      )}
    </main>
  );
}
