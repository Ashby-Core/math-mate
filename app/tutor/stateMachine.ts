import { Problem, StudentProfile } from "@/app/types";
import { resolvePrerequisites } from "./gaps";

// TS-2 — the deterministic, serializable phase state machine for a tutoring
// session. Pure functions only: no Claude calls, no DB access. TS-3 judges each
// turn with Claude, then dispatches an event here to advance the state; the
// persistence layer (Milestone 3) maps the state to/from a `tutoring_sessions`
// row via `toPersisted`/`fromPersisted`.
//
// A problem's prerequisites are exactly its tagged topics (`problem.tops`) — the
// schema has no separate topic→topic prerequisite graph. Gaps are those tagged
// topics with mastery below threshold.

export type Phase = "intro" | "gap_check" | "solve" | "review";

/**
 * The machine only ever produces `active` or `completed`. The DB column also
 * allows `abandoned`, which is set externally (e.g. on session timeout), never
 * by a transition here.
 */
export type SessionStatus = "active" | "completed";

/** One prerequisite gap the student must clear before the problem unlocks. */
export type GapEntry = { topicId: string; name: string; resolved: boolean };

/**
 * Where the tutor is within the current gap's mini-lesson loop. A correct answer
 * only resolves the gap at a stage where the tutor was asking about the gap AS A
 * WHOLE:
 * - `probe`:   the gap's first check-in question (one mini-lesson, one question).
 * - `reteach`: the student got that wrong, so the tutor is breaking the idea down
 *              with intermediate sub-questions. Getting a SUB-question right is
 *              not evidence the gap is cleared.
 * - `recheck`: the student followed the re-teach, so the tutor asks one fresh
 *              whole-gap question. That answer is what resolves the gap.
 *
 * `probe` and `recheck` deliberately share their transition behavior; they differ
 * only in the per-turn instruction `renderTurn` builds from them (a cold ask with
 * teaching vs. a confirmatory ask with none).
 */
export type GapStage = "probe" | "reteach" | "recheck";

/** The complete state of a tutoring session at a point in time. */
export type TutoringState = {
  phase: Phase;
  status: SessionStatus;
  gaps: GapEntry[]; // in probe order (problem.tops order, deduped)
  /**
   * The stage of the gap currently being probed. Session-level rather than
   * per-gap because it resets to `probe` whenever a gap resolves — that reset is
   * what makes one field behave as one-per-gap; do not remove it.
   */
  gapStage: GapStage;
  /**
   * Whether this session has already recorded its one live first-solve-attempt
   * mastery write (see TS-5). Gap-check attempts write on every check-in turn
   * regardless; this flag only guards the once-per-session `problem.tops` write.
   */
  solveAttemptRecorded: boolean;
};

/**
 * The transitions TS-3 can dispatch after judging a turn:
 * - `ADVANCE`: leave Intro (→ gap_check or solve), or finish Review (→ completed).
 * - `GAP_ATTEMPT`: a gap-check follow-up answer was judged.
 * - `SOLVE_ATTEMPT`: a problem answer was judged.
 */
export type TutoringEvent =
  | { type: "ADVANCE" }
  | { type: "GAP_ATTEMPT"; correct: boolean }
  | { type: "SOLVE_ATTEMPT"; correct: boolean };

/**
 * The prerequisite gaps for a problem, in probe order: every prerequisite topic
 * classified GAP (mastery below threshold). `null`/unassessed and
 * missing-from-profile topics are excluded, and duplicate ids are collapsed —
 * all handled by `resolvePrerequisites`.
 */
export function computeGaps(
  profile: StudentProfile,
  problem: Problem,
): GapEntry[] {
  return resolvePrerequisites(profile, problem)
    .filter((topic) => topic.status === "GAP")
    .map((topic) => ({
      topicId: topic.topicId,
      // GAP topics are always present in the profile, so name is non-null.
      name: topic.name ?? topic.topicId,
      resolved: false,
    }));
}

/** The starting state for a fresh session: Intro, active, with its gaps computed. */
export function initTutoringState(
  profile: StudentProfile,
  problem: Problem,
): TutoringState {
  return {
    phase: "intro",
    status: "active",
    gaps: computeGaps(profile, problem),
    gapStage: "probe",
    solveAttemptRecorded: false,
  };
}

/** The gap currently being probed: the first unresolved gap, only in gap_check. */
export function currentGap(state: TutoringState): GapEntry | null {
  if (state.phase !== "gap_check") return null;
  return state.gaps.find((g) => !g.resolved) ?? null;
}

/** Whether the problem is revealed/unlocked (true once gaps are cleared). */
export function isProblemUnlocked(state: TutoringState): boolean {
  return state.phase === "solve" || state.phase === "review";
}

/** Whether the session has finished. */
export function isComplete(state: TutoringState): boolean {
  return state.status === "completed";
}

/**
 * Marks the current gap resolved and starts the next one, or unlocks the problem
 * when it was the last.
 *
 * `resolvedOne` keeps the map to a single flip: `currentGap` picks the FIRST
 * unresolved gap, but the match below would otherwise flip every entry sharing
 * that topic id, resolving two gaps for one answer. `computeGaps` dedupes ids so
 * this shouldn't arise, but `gaps` is also rehydrated from the schemaless
 * `gap_state` jsonb, which carries no such guarantee.
 */
function resolveCurrentGap(
  state: TutoringState,
  topicId: string,
): TutoringState {
  let resolvedOne = false;
  const gaps = state.gaps.map((g) => {
    if (!resolvedOne && g.topicId === topicId && !g.resolved) {
      resolvedOne = true;
      return { ...g, resolved: true };
    }
    return g;
  });
  const moreRemain = gaps.some((g) => !g.resolved);
  return {
    ...state,
    gaps,
    phase: moreRemain ? "gap_check" : "solve",
    gapStage: "probe", // the next gap starts cold; leave nothing stale behind
  };
}

/**
 * The gap_check transition. A gap resolves only on a correct answer to a
 * whole-gap question — the `probe` or `recheck` stages — never to one of the
 * tutor's intermediate re-teach sub-questions.
 */
function advanceGapCheck(
  state: TutoringState,
  correct: boolean,
): TutoringState {
  // Bail before any stage logic: with no gap to work on there is nothing to
  // re-teach or re-check. (Only reachable from a persisted row — resolving the
  // last gap moves the phase to solve.)
  const current = currentGap(state);
  if (!current) return state;

  // A wrong answer at any stage puts the tutor into (or keeps it in) re-teaching
  // and never resolves the gap.
  if (!correct) {
    return state.gapStage === "reteach"
      ? state // already re-teaching: a true no-op, same reference
      : { ...state, gapStage: "reteach" };
  }

  // Correct, but mid-re-teach: what the student got right was a sub-question the
  // tutor invented to break the idea down, not a check on the gap as a whole, so
  // it is not evidence the gap is cleared. Resolving here would end the phase
  // while the tutor's own reply was still mid-scaffold. Move to `recheck`
  // instead, where the next turn asks one fresh whole-gap question whose answer
  // does resolve.
  //
  // The gate lives here rather than in `judgeTurn` — where the mirror-image
  // solve-side gate lives — because the judge's raw verdict is still needed
  // downstream, both to pick this transition and for the per-turn mastery write.
  // Worst case this costs one extra turn; it can never clear a gap early.
  if (state.gapStage === "reteach") return { ...state, gapStage: "recheck" };

  return resolveCurrentGap(state, current.topicId);
}

/**
 * The pure transition reducer. Returns a NEW state per the transition table;
 * never mutates its input. Any event that doesn't apply to the current phase is
 * a no-op (returns the same state reference) — TS-3 can pre-check with
 * `canApply`.
 */
export function advance(
  state: TutoringState,
  event: TutoringEvent,
): TutoringState {
  if (state.status === "completed") return state;

  switch (state.phase) {
    case "intro":
      if (event.type !== "ADVANCE") return state;
      return {
        ...state,
        phase: state.gaps.length > 0 ? "gap_check" : "solve",
      };

    case "gap_check":
      if (event.type !== "GAP_ATTEMPT") return state;
      return advanceGapCheck(state, event.correct);

    case "solve":
      if (event.type !== "SOLVE_ATTEMPT") return state;
      if (!event.correct) return state; // tutor scaffolds; stay in solve
      return { ...state, phase: "review" };

    case "review":
      if (event.type !== "ADVANCE") return state;
      return { ...state, status: "completed" };

    default:
      return state;
  }
}

/** Whether `event` would actually change `state` (i.e. `advance` is not a no-op). */
export function canApply(state: TutoringState, event: TutoringEvent): boolean {
  return advance(state, event) !== state;
}

// --- Persistence mapping (pure object shaping; no DB code) -----------------
// Splits the state across the row's dedicated columns so each fact is stored
// once: `phase`, `status`, and `solveAttemptRecorded` are first-class session
// lifecycle columns; the probe-progress detail — `gaps` and the current gap's
// `stage` — goes in the schemaless `gap_state` jsonb, which stays
// forward-extensible for exactly that kind of detail (the stage needed no
// migration to add).

export type PersistedTutoringState = {
  phase: Phase;
  status: SessionStatus;
  /**
   * `stage` is optional because rows written before the gap stage existed carry
   * only `gaps`; `fromPersisted` normalizes that away.
   */
  gapState: { gaps: GapEntry[]; stage?: GapStage };
  solveAttemptRecorded: boolean;
};

export function toPersisted(state: TutoringState): PersistedTutoringState {
  return {
    phase: state.phase,
    status: state.status,
    gapState: { gaps: state.gaps, stage: state.gapStage },
    solveAttemptRecorded: state.solveAttemptRecorded,
  };
}

/**
 * Rehydrates state from a persisted row, normalizing a missing/empty jsonb, a
 * missing `gap_state.stage` (rows predating the gap stage), and a missing/legacy
 * `solveAttemptRecorded` (pre-TS-5 rows) to their empty/default values.
 *
 * A row that was mid-re-teach when the stage shipped resumes at `probe`, i.e.
 * the old behavior for that one gap. That can only under-gate, never break a
 * session, and there is no correct value to backfill it with.
 */
export function fromPersisted(p: PersistedTutoringState): TutoringState {
  return {
    phase: p.phase,
    status: p.status,
    gaps: p.gapState?.gaps ?? [],
    gapStage: p.gapState?.stage ?? "probe",
    solveAttemptRecorded: p.solveAttemptRecorded ?? false,
  };
}
