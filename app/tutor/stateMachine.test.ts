import { describe, expect, it } from "vitest";
import type { UUID } from "crypto";
import { Problem, StudentProfile } from "@/app/types";
import {
  advance,
  canApply,
  computeGaps,
  currentGap,
  fromPersisted,
  initTutoringState,
  isComplete,
  isProblemUnlocked,
  toPersisted,
  type PersistedTutoringState,
  type TutoringState,
} from "./stateMachine";

const FRACTIONS = "11111111-1111-1111-1111-111111111111" as UUID;
const DIVISION = "22222222-2222-2222-2222-222222222222" as UUID;
const DECIMALS = "33333333-3333-3333-3333-333333333333" as UUID;
const MISSING = "44444444-4444-4444-4444-444444444444" as UUID;
const PROBLEM_ID = "99999999-9999-9999-9999-999999999999" as UUID;

function makeProblem(tops: UUID[]): Problem {
  return {
    id: PROBLEM_ID,
    questionContent: "What is 3/4 + 1/8?",
    correctAnswer: "7/8",
    orderIndex: 0,
    tops,
  };
}

// Two gaps (0.3, 0.5), one OK (0.9), one unassessed (null).
function fullProfile(): StudentProfile {
  return {
    courseName: "Intro to Fractions",
    student: { id: "student-1", firstName: "Ada" },
    topicMasteryScores: {
      [FRACTIONS]: { name: "Adding Fractions", mastery: 0.3 },
      [DIVISION]: { name: "Long Division", mastery: 0.9 },
      [DECIMALS]: { name: "Decimals", mastery: null },
    },
    weaknesses: {},
  };
}

describe("computeGaps", () => {
  it("keeps only below-threshold topics, in tops order", () => {
    const profile: StudentProfile = {
      ...fullProfile(),
      topicMasteryScores: {
        [DIVISION]: { name: "Long Division", mastery: 0.5 },
        [FRACTIONS]: { name: "Adding Fractions", mastery: 0.3 },
      },
    };
    // tops order is DIVISION, then FRACTIONS — gaps must preserve that.
    const gaps = computeGaps(profile, makeProblem([DIVISION, FRACTIONS]));
    expect(gaps.map((g) => g.topicId)).toEqual([DIVISION, FRACTIONS]);
    expect(gaps.every((g) => !g.resolved)).toBe(true);
  });

  it("excludes OK, unassessed (null), and missing-from-profile topics", () => {
    const gaps = computeGaps(
      fullProfile(),
      makeProblem([FRACTIONS, DIVISION, DECIMALS, MISSING]),
    );
    expect(gaps.map((g) => g.topicId)).toEqual([FRACTIONS]);
  });

  it("dedupes duplicate topic ids", () => {
    const gaps = computeGaps(fullProfile(), makeProblem([FRACTIONS, FRACTIONS]));
    expect(gaps).toHaveLength(1);
  });
});

describe("advance — happy path", () => {
  it("runs intro → gap_check → solve → review → completed with one gap", () => {
    const profile: StudentProfile = {
      ...fullProfile(),
      topicMasteryScores: { [FRACTIONS]: { name: "Adding Fractions", mastery: 0.3 } },
    };
    let state = initTutoringState(profile, makeProblem([FRACTIONS]));
    expect(state.phase).toBe("intro");
    expect(isProblemUnlocked(state)).toBe(false);

    state = advance(state, { type: "ADVANCE" });
    expect(state.phase).toBe("gap_check");
    expect(currentGap(state)?.topicId).toBe(FRACTIONS);
    expect(isProblemUnlocked(state)).toBe(false);

    state = advance(state, { type: "GAP_ATTEMPT", correct: true });
    expect(state.phase).toBe("solve");
    expect(currentGap(state)).toBeNull();
    expect(isProblemUnlocked(state)).toBe(true);

    state = advance(state, { type: "SOLVE_ATTEMPT", correct: true });
    expect(state.phase).toBe("review");

    state = advance(state, { type: "ADVANCE" });
    expect(state.status).toBe("completed");
    expect(isComplete(state)).toBe(true);
  });

  it("skips gap_check straight to solve when there are no gaps", () => {
    const profile: StudentProfile = {
      ...fullProfile(),
      topicMasteryScores: { [DIVISION]: { name: "Long Division", mastery: 0.9 } },
    };
    let state = initTutoringState(profile, makeProblem([DIVISION]));
    expect(state.gaps).toHaveLength(0);

    state = advance(state, { type: "ADVANCE" });
    expect(state.phase).toBe("solve");
    expect(isProblemUnlocked(state)).toBe(true);
  });

  it("resolves multiple gaps one at a time, in order, before unlocking", () => {
    const profile: StudentProfile = {
      ...fullProfile(),
      topicMasteryScores: {
        [FRACTIONS]: { name: "Adding Fractions", mastery: 0.3 },
        [DIVISION]: { name: "Long Division", mastery: 0.5 },
      },
    };
    let state = initTutoringState(profile, makeProblem([FRACTIONS, DIVISION]));
    state = advance(state, { type: "ADVANCE" });
    expect(currentGap(state)?.topicId).toBe(FRACTIONS);

    state = advance(state, { type: "GAP_ATTEMPT", correct: true });
    expect(state.phase).toBe("gap_check"); // second gap still open
    expect(currentGap(state)?.topicId).toBe(DIVISION);

    state = advance(state, { type: "GAP_ATTEMPT", correct: true });
    expect(state.phase).toBe("solve"); // both resolved
  });
});

describe("advance — gap stage gate", () => {
  // A gap resolves only on a correct answer to a question about the gap as a
  // whole (the probe and recheck stages). A correct answer to one of the
  // tutor's intermediate re-teach sub-questions must not resolve it — issue #50.
  function gapCheckState(tops: UUID[] = [FRACTIONS]): TutoringState {
    const profile: StudentProfile = {
      ...fullProfile(),
      topicMasteryScores: {
        [FRACTIONS]: { name: "Adding Fractions", mastery: 0.3 },
        [DIVISION]: { name: "Long Division", mastery: 0.5 },
      },
    };
    return advance(initTutoringState(profile, makeProblem(tops)), {
      type: "ADVANCE",
    });
  }

  function atStage(stage: TutoringState["gapStage"]): TutoringState {
    return { ...gapCheckState(), gapStage: stage };
  }

  it("starts a session in the probe stage and stays there entering gap_check", () => {
    const profile: StudentProfile = {
      ...fullProfile(),
      topicMasteryScores: { [FRACTIONS]: { name: "Adding Fractions", mastery: 0.3 } },
    };
    const fresh = initTutoringState(profile, makeProblem([FRACTIONS]));
    expect(fresh.gapStage).toBe("probe");
    expect(advance(fresh, { type: "ADVANCE" }).gapStage).toBe("probe");
  });

  it("resolves the gap on a correct answer at the probe stage", () => {
    const next = advance(atStage("probe"), { type: "GAP_ATTEMPT", correct: true });
    expect(next.gaps[0].resolved).toBe(true);
    expect(next.phase).toBe("solve");
  });

  it("opens the re-teach on a wrong answer at the probe stage", () => {
    const next = advance(atStage("probe"), { type: "GAP_ATTEMPT", correct: false });
    expect(next.gapStage).toBe("reteach");
    expect(next.gaps[0].resolved).toBe(false);
  });

  it("does NOT resolve the gap when a re-teach sub-question is answered correctly (issue #50)", () => {
    const next = advance(atStage("reteach"), { type: "GAP_ATTEMPT", correct: true });
    expect(next.gapStage).toBe("recheck");
    expect(next.phase).toBe("gap_check"); // still gap_check, NOT solve
    expect(next.gaps[0].resolved).toBe(false);
    expect(isProblemUnlocked(next)).toBe(false); // the problem stays locked
  });

  it("stays in the re-teach on a wrong answer there", () => {
    const reteach = atStage("reteach");
    expect(advance(reteach, { type: "GAP_ATTEMPT", correct: false })).toBe(reteach);
  });

  it("resolves the gap on a correct answer at the recheck stage", () => {
    const next = advance(atStage("recheck"), { type: "GAP_ATTEMPT", correct: true });
    expect(next.gaps[0].resolved).toBe(true);
    expect(next.phase).toBe("solve");
  });

  it("reopens the re-teach on a wrong answer at the recheck stage", () => {
    const next = advance(atStage("recheck"), { type: "GAP_ATTEMPT", correct: false });
    expect(next.gapStage).toBe("reteach");
    expect(next.gaps[0].resolved).toBe(false);
  });

  // probe and recheck differ only in the per-turn instruction built from them;
  // this pins that their transitions stay identical, so a later refactor can't
  // let them drift apart unnoticed.
  it.each(["probe", "recheck"] as const)(
    "treats %s as a whole-gap question stage",
    (stage) => {
      const correct = advance(atStage(stage), { type: "GAP_ATTEMPT", correct: true });
      expect(correct.gaps[0].resolved).toBe(true);
      expect(correct.phase).toBe("solve");
      expect(correct.gapStage).toBe("probe");

      const wrong = advance(atStage(stage), { type: "GAP_ATTEMPT", correct: false });
      expect(wrong.gapStage).toBe("reteach");
      expect(wrong.gaps[0].resolved).toBe(false);
    },
  );

  it("resets the stage to probe when the next gap opens", () => {
    // The stage is session-level, so a re-taught gap must not hand its stage to
    // the next one — the next gap starts cold.
    const twoGaps = { ...gapCheckState([FRACTIONS, DIVISION]), gapStage: "recheck" as const };
    const next = advance(twoGaps, { type: "GAP_ATTEMPT", correct: true });
    expect(next.phase).toBe("gap_check"); // the second gap is still open
    expect(currentGap(next)?.topicId).toBe(DIVISION);
    expect(next.gapStage).toBe("probe");
  });

  it("does not touch the stage when there is no gap left to work on", () => {
    // Only reachable from a persisted row: gap_check with everything resolved.
    const stale: TutoringState = {
      phase: "gap_check",
      status: "active",
      gaps: [{ topicId: FRACTIONS, name: "Adding Fractions", resolved: true }],
      gapStage: "probe",
      solveAttemptRecorded: false,
    };
    expect(advance(stale, { type: "GAP_ATTEMPT", correct: false })).toBe(stale);
    expect(advance(stale, { type: "GAP_ATTEMPT", correct: true })).toBe(stale);
  });

  it("does not mutate its input across the stage transitions", () => {
    const reteach = atStage("reteach");
    const snapshot = JSON.parse(JSON.stringify(reteach));
    advance(reteach, { type: "GAP_ATTEMPT", correct: true });
    expect(reteach).toEqual(snapshot);
  });
});

describe("advance — no-op behavior", () => {
  function gapCheckState(): TutoringState {
    const profile: StudentProfile = {
      ...fullProfile(),
      topicMasteryScores: { [FRACTIONS]: { name: "Adding Fractions", mastery: 0.3 } },
    };
    return advance(initTutoringState(profile, makeProblem([FRACTIONS])), {
      type: "ADVANCE",
    });
  }

  it("moves a wrong first gap answer into the reteach stage without resolving it", () => {
    const state = gapCheckState();
    const next = advance(state, { type: "GAP_ATTEMPT", correct: false });
    expect(next).not.toBe(state); // the stage changed, so this is not a no-op
    expect(next.phase).toBe("gap_check");
    expect(next.gapStage).toBe("reteach");
    expect(currentGap(next)?.resolved).toBe(false);
  });

  it("treats a second wrong answer while already re-teaching as a no-op", () => {
    const reteach = advance(gapCheckState(), { type: "GAP_ATTEMPT", correct: false });
    const next = advance(reteach, { type: "GAP_ATTEMPT", correct: false });
    expect(next).toBe(reteach); // same reference — nothing left to change
  });

  it("treats an incorrect solve answer as a no-op (stays in solve)", () => {
    const solveState = advance(gapCheckState(), {
      type: "GAP_ATTEMPT",
      correct: true,
    });
    expect(solveState.phase).toBe("solve");
    const next = advance(solveState, { type: "SOLVE_ATTEMPT", correct: false });
    expect(next).toBe(solveState);
  });

  it("ignores events that don't match the current phase", () => {
    const state = gapCheckState();
    // SOLVE_ATTEMPT in gap_check, ADVANCE in gap_check — both no-ops.
    expect(advance(state, { type: "SOLVE_ATTEMPT", correct: true })).toBe(state);
    expect(advance(state, { type: "ADVANCE" })).toBe(state);
    expect(canApply(state, { type: "SOLVE_ATTEMPT", correct: true })).toBe(false);
    expect(canApply(state, { type: "GAP_ATTEMPT", correct: true })).toBe(true);
    // A wrong answer now opens the re-teach, so it applies at probe but not
    // once the re-teach is already open.
    expect(canApply(state, { type: "GAP_ATTEMPT", correct: false })).toBe(true);
    const reteach = advance(state, { type: "GAP_ATTEMPT", correct: false });
    expect(canApply(reteach, { type: "GAP_ATTEMPT", correct: false })).toBe(false);
  });

  it("ignores all events once completed", () => {
    const completed: TutoringState = {
      phase: "review",
      status: "completed",
      gaps: [],
      gapStage: "probe",
      solveAttemptRecorded: true,
    };
    expect(advance(completed, { type: "ADVANCE" })).toBe(completed);
    expect(advance(completed, { type: "SOLVE_ATTEMPT", correct: true })).toBe(
      completed,
    );
    expect(canApply(completed, { type: "ADVANCE" })).toBe(false);
  });
});

describe("advance — purity", () => {
  it("does not mutate its input state", () => {
    const profile: StudentProfile = {
      ...fullProfile(),
      topicMasteryScores: { [FRACTIONS]: { name: "Adding Fractions", mastery: 0.3 } },
    };
    const gapCheck = advance(initTutoringState(profile, makeProblem([FRACTIONS])), {
      type: "ADVANCE",
    });
    const snapshot = JSON.parse(JSON.stringify(gapCheck));
    advance(gapCheck, { type: "GAP_ATTEMPT", correct: true });
    expect(gapCheck).toEqual(snapshot); // original untouched
  });
});

describe("persistence mapping", () => {
  it("round-trips through toPersisted / fromPersisted, gap stage included", () => {
    const state: TutoringState = {
      phase: "gap_check",
      status: "active",
      gapStage: "recheck",
      gaps: [{ topicId: FRACTIONS, name: "Adding Fractions", resolved: false }],
      solveAttemptRecorded: true,
    };
    expect(fromPersisted(toPersisted(state))).toEqual(state);
  });

  it("nests the gap stage inside gap_state rather than adding a column", () => {
    const state: TutoringState = {
      phase: "gap_check",
      status: "active",
      gapStage: "reteach",
      gaps: [],
      solveAttemptRecorded: false,
    };
    expect(toPersisted(state).gapState).toEqual({ gaps: [], stage: "reteach" });
  });

  it("normalizes a row predating the gap stage to probe", () => {
    const rehydrated = fromPersisted({
      phase: "gap_check",
      status: "active",
      // a pre-stage jsonb: gaps only, no stage key
      gapState: { gaps: [{ topicId: FRACTIONS, name: "Adding Fractions", resolved: false }] },
      solveAttemptRecorded: false,
    });
    expect(rehydrated.gapStage).toBe("probe");
  });

  it("normalizes a persisted row with missing gap_state", () => {
    const rehydrated = fromPersisted({
      phase: "intro",
      status: "active",
      // simulate an empty/legacy jsonb where gaps is absent
      gapState: {} as { gaps: [] },
      solveAttemptRecorded: false,
    });
    expect(rehydrated.gaps).toEqual([]);
    expect(rehydrated.gapStage).toBe("probe");
  });

  it("normalizes a persisted row with a missing solveAttemptRecorded (pre-TS-5 row)", () => {
    const rehydrated = fromPersisted({
      phase: "solve",
      status: "active",
      gapState: { gaps: [] },
      solveAttemptRecorded: undefined,
    } as unknown as PersistedTutoringState);
    expect(rehydrated.solveAttemptRecorded).toBe(false);
  });
});
