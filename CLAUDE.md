# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

If you notice a statement here that's gone stale (contradicted by the current code — e.g. a feature described as "not yet built" that now exists), and fixing it is explicitly allowed or is a natural side effect of the task at hand, update this file to match reality rather than silently working around the discrepancy.

## What this is

Math Mate is an AI math-tutoring platform. Students work assignment problems through a Claude-powered tutor that (1) probes prerequisite topics that are weak ("gaps"), (2) resolves each gap with a mini-lesson, then (3) scaffolds the student through the problem without ever handing over the answer. Wrong answers feed inferred misconceptions back into the student's knowledge profile: classified, deduped against existing weaknesses for the topic, and written (insert or increment) via a detached pipeline that never blocks the reply.

## Commands

```bash
npm run dev          # Next.js dev server (localhost:3000)
npm run build        # production build
npm run lint         # next lint (eslint 9)
npm test             # vitest run (all *.test.ts under app/, lib/, and utils/)
npm run test:watch   # vitest watch mode
```

Run a single test file or filter by name:

```bash
npx vitest run app/tutor/stateMachine.test.ts
npx vitest run -t "resolves a gap on a correct answer"
npx vitest run -u    # update snapshots (e.g. app/tutor/systemPrompt snapshot)
```

Tests are pure-TS unit tests in a `node` environment (no jsdom). The `@/*` import alias resolves to the project root in both `tsconfig.json` and `vitest.config.ts` — keep them in sync if you change it.

## Architecture

The system is a strict dependency chain — DB → queries → tutor brain → HTTP → UI — where each layer is testable only with the one below it. Respect the layer boundaries; they're what makes the tutor brain unit-testable without a database or a live model.

### Data layer — `app/queries/` + `utils/supabase/`
- Typed query functions, one file per table/concern (`masteries.ts`, `weaknesses.ts`, `sessions.ts`, `problems.ts`, …). Each returns typed results and logs+swallows Supabase errors (returning `null`/`[]`), so callers branch on the value rather than catching.
- **Mastery is derived, never stored:** `mastery = attempted > 0 ? correct / attempted : null` (a `0–1` float; `null` = unassessed). This derivation lives once in the query layer and everyone downstream consumes it. `null` mastery is deliberately *not* a gap — don't probe unassessed topics.
- Supabase clients: `utils/supabase/server.ts` (`createClient`, cookie-bound SSR client used in route handlers and server components) and `utils/supabase/client.ts` (browser). `middleware.ts` refreshes sessions on every non-static request via `utils/supabase/middleware.ts`.
- SQL migrations live in `utils/supabase/migrations/` (numbered `NNNN_*.sql`). Row-level security is owner-scoped (`student_id = auth.uid()`) on all student data; migration 0003 adds a partial unique index enforcing at most one `active` session per `(student, problem)`.
- `app/queries/profile.ts::buildProfile` composes the mastery/weakness queries into the `StudentProfile` injected into the tutor prompt. It is rebuilt fresh per problem (never cached) so a mid-session misconception write is reflected on the next rebuild.

### Tutor brain — `app/tutor/` (pure logic + injected Claude)
This is the core. No HTTP, no direct DB — the Anthropic and Supabase clients are **injected** (`ConversationDeps`) so everything is unit-testable with fakes. Side-effect-only query calls that `conversation.ts` doesn't branch on the result of — `updateMasteryCounts`, `classifyMisconception`, `matchWeakness`, `getWeaknessesForTopic`, `insertWeakness`, `incrementWeakness` — are module-imported directly rather than threaded through `ConversationDeps`, and mocked at the module level in tests (`vi.mock` in `conversation.test.ts`) instead of swapped via an injected function param.
- `stateMachine.ts` — the deterministic, serializable phase machine: `intro → gap_check → solve → review → completed`. Pure reducer (`advance(state, event)`); events come from judging a turn. `toPersisted`/`fromPersisted` map state to/from the `tutoring_sessions` row (phase + status columns, gaps in a `gap_state` jsonb).
- `gaps.ts` — single source of truth for *what is a gap*. A problem's prerequisites are exactly its tagged topics (`problem.tops`); there is no separate topic→topic prereq graph. `classifyTopic` → `GAP` / `OK` / `UNASSESSED` against `GAP_THRESHOLD`.
- `systemPrompt.ts` — builds the Sonnet system prompt as three blocks: a byte-identical `STATIC_RULES` policy block marked `cache_control: ephemeral` (stable, cacheable prefix — keep all per-student/per-turn content out of it), then per-session context, then the per-turn instruction. Snapshot-tested.
- `judge.ts` — a cheap Haiku structured-output classifier that decides, per turn, `isAttempt` and `correct`. Runs *before* the Sonnet reply so the phase can advance deterministically. Parse failure → `{isAttempt:false, correct:false}` (never advances on a flaky judge).
- `conversation.ts` — ties it together: `handleTurn` = judge → advance state → side effects (misconception pipeline on wrong answers, mastery update on completion) → stream the Sonnet reply. **All state and side effects resolve before the stream is consumed;** the stream is only the user-facing text and never affects state.
- `constants.ts` — models (`TUTOR_MODEL` Sonnet, `JUDGE_MODEL`/`MISCONCEPTION_MODEL` Haiku) and `GAP_THRESHOLD = 0.6`; also the Canvas tutor's settings (`CHECK_MODEL`, `REPLY_MODEL`, `CANVAS_JUDGE_MODEL`, `CANVAS_EFFORT`).
- `structuredCall.ts` — for Canvas tutor structured-output calls (the chat tutor doesn't use it): `createStructured` applies server-side refusal fallbacks, discards and retries once on `schema_enforcement_failed`, and returns a typed failure instead of parsing an unfinished response. Streaming calls spread `refusalFallbacks(model)` into `beta.messages`.

### HTTP layer — `app/api/sessions/`
- `POST /api/sessions` (`route.ts`) — bootstrap or resume a per-problem session. Generates the greeting *before* inserting the row so a Claude failure leaves no orphan; handles the concurrent-create race by falling back to resume.
- `POST /api/sessions/[id]/message` — one tutoring turn. Auth-guarded to the owning student. Responds with an **NDJSON stream**: a `meta` frame (post-turn phase/sidebar/lock, known up front because state settles before streaming), then `token` frames, then a terminal `done`/`error` frame. Once streaming starts the status is already 200, so mid-stream failures surface only as an `error` frame — clients must check for it.
- Both routes set `runtime = "nodejs"` and `dynamic = "force-dynamic"` (SDK + SSR client, never cached).
- `app/tutor/responseShape.ts` is the **firewall**: it keeps `correctAnswer` off the wire and gates problem text behind the server-owned phase (problem stays hidden until Solve). Never serialize domain objects to the client directly — go through this layer.

### Canvas tutor (being built beside the chat tutor; see `docs/adr/`)
A dev-only route, `app/canvas/[problemId]/`, 404s in production. It shares `tutoring_sessions` rows with the chat tutor. The Tutor greets once per Session, answers verify/stuck Checks with Annotations, each with a Thread, and a confirmed Final Answer completes the Session.
- `lib/work.ts` — pure, shared by client and server: the append-only Work event log (`stroke_added` / `typed_added` / `stroke_erased` / `cleared`, per-Session `seq`; strokes and typed math share one id space, and `stroke_erased` removes either), its one compact encoder/decoder, `replay`, and undo expressed as new events.
- `POST /api/canvas-sessions` creates or resumes the Session and returns the Problem, stored events and Annotations with their Threads. `POST /api/sessions/[id]/work` appends a batch; retries are deduped and the reply is the highest contiguous `seq` stored.
- `work_event_batches` (migration 0007) is insert-and-select only under RLS. Reads return `null` on error, never `[]`.
- Typed math (the mouse fallback) is entered in MathLive (`TypedMathComposer.tsx`, browser-only, so `next.config.ts` stubs `mathlive` out of the server build) and drawn by `typedMath.ts`, which paints MathJax's SVG outlines onto the canvas synchronously. Its box is fixed in the event when placed.
- `lib/work.ts` also clusters strokes and typed items into numbered Regions (`clusterRegions`), and `lib/snapshot.ts` plans a Check snapshot's crop and tiles; both are pure. `renderSnapshot.ts` draws the tiles with Region tags, previewed by the Canvas's "Show Regions" toggle. Bump `RENDERER_VERSION` with any change to clustering, drawing, crop/tile rules or `CHECK_IMAGE_LIMITS`.
- A Check: `POST /api/sessions/[id]/check` takes the intent, `uptoSeq`, renderer version and snapshot tiles, recomputes Regions from the stored log, and calls `app/tutor/check.ts::handleCheck`. That makes one vision judgment, persists `checks` (+ tile images in the private `check-snapshots` bucket) and `annotations` (migration 0008), then streams a text-only note, which never sees the correct answer, and saves it on the Annotation. Annotations anchor to stroke ids, not Region numbers. A refused or unusable judgment writes nothing (a `final_answer` Check also drops any earlier read-back).
- A `mistake` judgment with a linked Topic and a suspected Misconception fires `app/tutor/misconceptionPipeline.ts` (shared with the chat tutor), detached through `after()`. The Weakness it inserts or increments points at that Check (`check_id`, migration 0010); an increment moves the link to the latest one.
- A Thread reply: `POST /api/sessions/[id]/thread` takes an `annotationId` plus either a Quick Reply id (`QUICK_REPLIES` in constants) or short text, and calls `app/tutor/thread.ts::handleThreadReply`, which answers from the Problem, the judgments and that Thread's rows in `thread_messages` (migration 0009), never the image. An Annotation is "resolved" when all its anchored strokes are erased; this is derived on the client (`lib/work.ts::isResolved`), not stored.
- Gaps are explored on demand (`app/tutor/gapExploration.ts`), one at a time, with the state in `tutoring_sessions.gap_exploration` (migration 0013; the chat tutor's `gap_state` is separate). A Check whose mistake traces to a `GAP` Topic has its note ask a practice question. Text replies in that Thread go to `judge.ts::judgePracticeAnswer`; only the first attempt writes Mastery. The Gap closes on a correct answer or when the Thread moves on: "I'll try fixing it", a reply in another Thread, or a later Check that is `on_track` or finds the note erased.
- Final Answer, two steps. A `final_answer` Check pins no Annotation: it stores what it read on the Session (`final_answer_read_back`, migration 0012) and replies with a fixed read-back question. `POST /api/sessions/[id]/final-answer` (the read-back's `checkId` plus `{confirm: true}` or `{value}`; if another read-back has replaced it, nothing is judged and the current one is sent back) calls `app/tutor/finalAnswer.ts::handleFinalAnswer`: `answerJudge.ts` judges it, state settles, then a reply that never sees the correct answer streams. Only the first judged answer writes Mastery (claimed through `solve_attempt_recorded`, so the chat tutor can't write it twice). Correct completes the Session and stores `WRAP_UP_FALLBACK` in `completion_summary` in the same write, which the streamed wrap-up replaces once it has all arrived; wrong fires the Misconception pipeline from the reading Check. Checks never write Mastery.
- `POST /api/sessions/[id]/greeting` streams a fixed opening message with the Student's first name (`greetingMessage`, no model call) once (`tutoring_sessions.greeted_at`). The Canvas tutor's routes under `/api/sessions/[id]/` (other than `work`) 404 in production and reply in the NDJSON frames of `lib/ndjson.ts`; the Check, Thread and Final Answer routes share their guards in `activeSession.ts`.
- Retention is `RETENTION_POLICY` in `constants.ts`. A daily pg_cron job (migration 0011) calls `POST /api/cron/snapshot-cleanup` (bearer `CRON_SECRET`; uses the service-role client in `utils/supabase/admin.ts`), which runs `app/tutor/snapshotCleanup.ts`: snapshot images older than `snapshotDays` are deleted and their Check's `snapshot_path` nulled. Reducing Work logs after the school year is defined in the policy but not built.
- `app/canvas/[problemId]/workSync.ts` buffers unsent events in IndexedDB until the server has them (renumbering them if the log was also written elsewhere; one tab per Problem holds the writer lock); `pointerGate.ts` is palm rejection and two-finger scrolling. Both are node-tested; the Canvas UI itself is checked by hand.

### Session persistence (two stores, on purpose)
- **Durable** small state (phase, gaps, status) → `tutoring_sessions` Postgres row.
- **Ephemeral** conversation transcript → `lib/historyCache.ts` (`HistoryCache` interface; currently `InMemoryHistoryCache`, intended to swap to Redis with no caller change). A cache miss is expected in multi-instance/serverless deploys — callers treat a miss as an empty history and continue. Transcript is deleted on completion (TTL is the safety net for abandoned sessions). Full transcript archival is out of scope; the durable learning signal lives in masteries/weaknesses.

### Front end — `app/` (App Router, React 19)
Server-component pages under `app/dashboard`, `app/courses`, `app/login`, etc.; shared shadcn/Radix primitives in `app/components/ui/`; Recharts for mastery charts. The tutoring UI lives at `app/tutor/[problemId]/` (`page.tsx` is just the auth guard + chrome; `TutorShell.tsx` bootstraps the session client-side against `POST /api/sessions` and drives the turn loop against the message endpoint; `Composer.tsx` is the student input, including the final-answer toggle).

## Conventions worth knowing
- **Never reference ticket names/IDs (e.g. `FE-1`, `TS-3`) in code or comments.** Code comments should describe behavior, not roadmap provenance.
- **Branch naming:**
  - Feature: `feat/<TICKET-ID>-short-description` (e.g. `feat/FE-1-split-layout-shell`)
  - Bug fix: `fix/short-description`
  - Chore / setup: `chore/short-description`
- **Commit messages:** `type(scope): short description`
  - Types: `feat`, `fix`, `chore`, `docs`, `refactor`, `test`
  - Example: `feat(booking): add availability calendar component`
- The misconception pipeline (`app/queries/claude.ts::classifyMisconception` + `matchWeakness`, orchestrated by `runMisconceptionPipeline` in `app/tutor/misconceptionPipeline.ts`) runs on every wrong answer: classify → dedup against the student's existing weaknesses for the topic (`WEAKNESS_MATCH_CRITERION` in `constants.ts` is the qualitative match bar, since dedup is a Haiku classification, not embeddings) → insert if novel, increment if matched. The whole chain runs detached (fired without being awaited in `handleTurn`, handed to Next's `after()` in the route) so it never adds latency to the reply; failures anywhere in the chain are logged and swallowed, never surfacing to the student or failing the turn.
- When adding a query function, follow the existing shape: typed return, `console.error` + return empty/null on Supabase error, use the injected/SSR client — and add a colocated `*.test.ts`.
- Keep Claude models and thresholds in `app/tutor/constants.ts`, not inline.
- Supabase MCP server (`.mcp.json`) requires interactive auth before its tools are usable.

## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues for `Ashby-Core/math-mate` (via the `gh` CLI). See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-label vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.
