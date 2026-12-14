import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UUID } from "crypto";
import Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Problem, StudentProfile } from "@/app/types";
import { updateMasteryCounts } from "@/app/queries/masteries";
import { classifyMisconception, matchWeakness } from "@/app/queries/claude";
import {
  getWeaknessesForTopic,
  incrementWeakness,
  insertWeakness,
} from "@/app/queries/weaknesses";
import { handleTurn, openSession } from "./conversation";
import {
  advance,
  initTutoringState,
  isProblemUnlocked,
  type TutoringState,
} from "./stateMachine";
import type { JudgeResult } from "./judge";

// updateMasteryCounts, classifyMisconception, matchWeakness, and the
// weaknesses writes are module-imported by the handler (not injected), so
// mock the modules to observe calls.
vi.mock("@/app/queries/masteries", () => ({ updateMasteryCounts: vi.fn() }));
vi.mock("@/app/queries/claude", () => ({
  classifyMisconception: vi.fn(async () => null),
  matchWeakness: vi.fn(async () => "novel"),
}));
vi.mock("@/app/queries/weaknesses", () => ({
  getWeaknessesForTopic: vi.fn(async () => []),
  insertWeakness: vi.fn(async () => null),
  incrementWeakness: vi.fn(async () => null),
}));
const mockUpdate = vi.mocked(updateMasteryCounts);
const mockClassify = vi.mocked(classifyMisconception);
const mockMatch = vi.mocked(matchWeakness);
const mockGetWeaknessesForTopic = vi.mocked(getWeaknessesForTopic);
const mockInsertWeakness = vi.mocked(insertWeakness);
const mockIncrementWeakness = vi.mocked(incrementWeakness);

const FRACTIONS = "11111111-1111-1111-1111-111111111111" as UUID;
const DIVISION = "22222222-2222-2222-2222-222222222222" as UUID;
const PROBLEM_ID = "99999999-9999-9999-9999-999999999999" as UUID;

function makeProfile(mastery: number | null): StudentProfile {
  return {
    courseName: "Intro to Fractions",
    student: { id: "student-1", firstName: "Ada" },
    topicMasteryScores: { [FRACTIONS]: { name: "Adding Fractions", mastery } },
    weaknesses: {},
  };
}

function makeProblem(tops: UUID[]): Problem {
  return {
    id: PROBLEM_ID,
    questionContent: "What is 3/4 + 1/8?",
    correctAnswer: "7/8",
    orderIndex: 0,
    tops,
  };
}

// Fake Anthropic client: messages.create returns the canned judge verdict;
// messages.stream returns a sentinel (tests never consume the stream).
function makeDeps(judge: JudgeResult = { isAttempt: false, correct: false }) {
  const create = vi.fn(async () => ({
    content: [{ type: "text", text: JSON.stringify(judge) }],
  }));
  const stream = vi.fn(() => ({ sentinel: "stream" }));
  const anthropic = { messages: { create, stream } } as unknown as Anthropic;
  const supabase = {} as unknown as SupabaseClient;
  return {
    deps: { anthropic, supabase },
    create,
    stream,
  };
}

const GAP_PROFILE = makeProfile(0.3); // below threshold → one gap
const OK_PROFILE = makeProfile(0.9); // no gap
const PROBLEM = makeProblem([FRACTIONS]);

const gapCheckState = () =>
  advance(initTutoringState(GAP_PROFILE, PROBLEM), { type: "ADVANCE" });
const solveState = () =>
  advance(gapCheckState(), { type: "GAP_ATTEMPT", correct: true });

beforeEach(() => vi.clearAllMocks());

describe("openSession", () => {
  it("streams the greeting without judging, transitioning, or writing", async () => {
    const { deps, create, stream } = makeDeps();
    const state = initTutoringState(GAP_PROFILE, PROBLEM);

    const result = await openSession(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state,
    });

    expect(result.state).toBe(state); // unchanged: still intro
    expect(create).not.toHaveBeenCalled(); // no judge
    expect(stream).toHaveBeenCalledTimes(1);
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});

describe("handleTurn — intro", () => {
  it("advances intro → gap_check on the first message (no judge)", async () => {
    const { deps, create } = makeDeps();
    const result = await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state: initTutoringState(GAP_PROFILE, PROBLEM),
      history: [],
      studentMessage: "hi!",
    });

    expect(result.event).toEqual({ type: "ADVANCE" });
    expect(result.state.phase).toBe("gap_check");
    expect(result.judged).toBeNull();
    expect(create).not.toHaveBeenCalled();
    expect(mockClassify).not.toHaveBeenCalled();
    expect(result.masteryUpdated).toBe(false);
  });

  it("advances intro → solve when there are no gaps", async () => {
    const { deps } = makeDeps();
    const result = await handleTurn(deps, {
      profile: OK_PROFILE,
      problem: PROBLEM,
      state: initTutoringState(OK_PROFILE, PROBLEM),
      history: [],
      studentMessage: "ready",
    });

    expect(result.state.phase).toBe("solve");
  });
});

describe("handleTurn — gap_check", () => {
  it("resolves the gap and unlocks the problem on a correct answer, recording a correct attempt", async () => {
    const { deps } = makeDeps({ isAttempt: true, correct: true });
    const result = await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state: gapCheckState(),
      history: [],
      studentMessage: "3/8",
    });

    expect(result.event).toEqual({ type: "GAP_ATTEMPT", correct: true });
    expect(result.state.phase).toBe("solve"); // single gap resolved
    expect(mockClassify).not.toHaveBeenCalled();
    expect(result.masteryUpdated).toBe(true);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith({}, "student-1", FRACTIONS, true);
  });

  it("stays in gap_check, fires MI against the tutor's ad-hoc question (not the assignment problem), and records a wrong attempt", async () => {
    const { deps } = makeDeps({ isAttempt: true, correct: false });
    const state = gapCheckState();
    const gapCheckQuestion = "What is 1/2 + 1/4?";
    const result = await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state,
      history: [{ role: "assistant", content: gapCheckQuestion }],
      studentMessage: "1/4",
    });

    // The phase and the gap are untouched, but the wrong answer opens the
    // re-teach, so this is no longer a reference-identical no-op.
    expect(result.state.phase).toBe("gap_check");
    expect(result.state.gapStage).toBe("reteach");
    expect(result.state.gaps[0].resolved).toBe(false);
    expect(result.misconceptionFired).toBe(true);
    expect(mockClassify).toHaveBeenCalledTimes(1);
    // Regression guard: a gap-check attempt must be classified against the
    // tutor's own ad-hoc question, never the assignment problem's fixed
    // question/answer — the student wasn't answering PROBLEM here.
    expect(mockClassify).toHaveBeenCalledWith(
      expect.objectContaining({
        topicId: FRACTIONS,
        studentAnswer: "1/4",
        question: gapCheckQuestion,
        correctAnswer: null,
        topicName: "Adding Fractions",
      }),
      // Regression guard: must reuse the turn's injected client, not a fresh
      // one built internally (the exact bug fixed in an earlier commit).
      deps.anthropic,
    );
    expect(result.masteryUpdated).toBe(true);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith({}, "student-1", FRACTIONS, false);
  });

  it("skips MI on a wrong gap-check attempt when history is empty (a history-cache miss), instead of classifying a blank question", async () => {
    const { deps } = makeDeps({ isAttempt: true, correct: false });
    const state = gapCheckState();
    const result = await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state,
      history: [], // simulates historyCache.get() missing — route.ts falls back to []
      studentMessage: "1/4",
    });

    expect(result.misconceptionFired).toBe(false);
    expect(result.misconceptionPromise).toBeNull();
    expect(mockClassify).not.toHaveBeenCalled();
    expect(mockGetWeaknessesForTopic).not.toHaveBeenCalled();
    expect(mockMatch).not.toHaveBeenCalled();
    expect(mockInsertWeakness).not.toHaveBeenCalled();
    expect(mockIncrementWeakness).not.toHaveBeenCalled();
    // The mastery write is unaffected — it doesn't depend on the tutor's
    // question text, only on the judged correctness.
    expect(result.masteryUpdated).toBe(true);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  it("treats a clarifying question as not-an-attempt (no event, no MI, no mastery write)", async () => {
    const { deps } = makeDeps({ isAttempt: false, correct: false });
    const result = await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state: gapCheckState(),
      history: [],
      studentMessage: "what does numerator mean?",
    });

    expect(result.event).toBeNull();
    expect(result.judged).toEqual({ isAttempt: false, correct: false });
    expect(result.state.phase).toBe("gap_check");
    expect(mockClassify).not.toHaveBeenCalled();
    expect(result.masteryUpdated).toBe(false);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("requires a fresh whole-gap check-in before the gap resolves (issue #50)", async () => {
    // The reported bug: a wrong answer sends the tutor into a re-teach, and a
    // correct answer to one of its intermediate sub-questions used to resolve
    // the gap outright — unlocking the problem while the tutor's own reply was
    // still mid-scaffold. Now that correct sub-answer only earns a re-check.
    const turn = async (state: TutoringState, judge: JudgeResult, message: string) => {
      const { deps } = makeDeps(judge);
      return handleTurn(deps, {
        profile: GAP_PROFILE,
        problem: PROBLEM,
        state,
        history: [],
        studentMessage: message,
      });
    };

    // 1. Wrong answer to the gap's check-in question → re-teach opens.
    const afterWrong = await turn(gapCheckState(), { isAttempt: true, correct: false }, "1/4");
    expect(afterWrong.state.phase).toBe("gap_check");
    expect(afterWrong.state.gapStage).toBe("reteach");

    // 2. Correct answer to a re-teach SUB-question → no resolution, no unlock.
    const afterSubStep = await turn(afterWrong.state, { isAttempt: true, correct: true }, "4/8");
    expect(afterSubStep.state.phase).toBe("gap_check"); // was "solve" before the fix
    expect(afterSubStep.state.gapStage).toBe("recheck");
    expect(afterSubStep.state.gaps[0].resolved).toBe(false);
    expect(isProblemUnlocked(afterSubStep.state)).toBe(false);

    // 3. Correct answer to the re-check question → now the gap resolves.
    const afterRecheck = await turn(afterSubStep.state, { isAttempt: true, correct: true }, "3/8");
    expect(afterRecheck.state.phase).toBe("solve");
    expect(afterRecheck.state.gaps[0].resolved).toBe(true);

    // Mastery is recorded for the two check-in turns only. The sub-step in the
    // middle is a narrower question than the topic, so scoring it at topic
    // level would be noise — and recording it as WRONG would be worse still,
    // since the student's answer was in fact correct.
    expect(afterSubStep.masteryUpdated).toBe(false);
    expect(mockUpdate).toHaveBeenCalledTimes(2);
    expect(mockUpdate).toHaveBeenNthCalledWith(1, {}, "student-1", FRACTIONS, false);
    expect(mockUpdate).toHaveBeenNthCalledWith(2, {}, "student-1", FRACTIONS, true);
  });

  it("does not fire the misconception pipeline on a correct re-teach sub-answer", async () => {
    const { deps } = makeDeps({ isAttempt: true, correct: true });
    const result = await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state: { ...gapCheckState(), gapStage: "reteach" },
      history: [{ role: "assistant", content: "What is 2 x 2?" }],
      studentMessage: "4",
    });

    expect(result.state.gapStage).toBe("recheck");
    expect(result.misconceptionFired).toBe(false);
    expect(mockClassify).not.toHaveBeenCalled();
  });

  it("leaves the gap stage untouched when the message is not an attempt", async () => {
    // No event fires, so the stage holds and the tutor gets the same
    // instruction again on the next reply.
    const { deps, stream } = makeDeps({ isAttempt: false, correct: false });
    const state = { ...gapCheckState(), gapStage: "reteach" as const };
    const result = await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state,
      history: [],
      studentMessage: "wait, what does numerator mean?",
    });

    expect(result.event).toBeNull();
    expect(result.state).toBe(state);
    const [streamArgs] = stream.mock.calls[0] as unknown as [{ system: unknown }];
    expect(JSON.stringify(streamArgs.system)).toContain("RE-TEACHING");
  });
});

describe("handleTurn — gap_check turn instruction", () => {
  // The gate in `advance` is what makes the fix correct; these pin that the
  // tutor's reply is framed for the stage the gate put it in, so the prose
  // can't keep scaffolding after a re-check is due (or vice versa).
  it.each([
    ["probe", "Probe this gap now"],
    ["reteach", "RE-TEACHING"],
    ["recheck", "RE-CHECKING"],
  ] as const)("frames the %s stage for the tutor", async (gapStage, phrase) => {
    const { deps, stream } = makeDeps({ isAttempt: false, correct: false });
    await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state: { ...gapCheckState(), gapStage },
      history: [],
      studentMessage: "hmm",
    });

    const [streamArgs] = stream.mock.calls[0] as unknown as [{ system: unknown }];
    expect(JSON.stringify(streamArgs.system)).toContain(phrase);
  });
});

describe("handleTurn — solve & completion", () => {
  it("completes the session and updates mastery on a correct final-answer attempt", async () => {
    const { deps } = makeDeps({ isAttempt: true, correct: true });
    const state = solveState();
    const result = await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state,
      history: [],
      studentMessage: "7/8",
      isFinalAttempt: true,
    });

    expect(result.event).toEqual({ type: "SOLVE_ATTEMPT", correct: true });
    expect(result.state.status).toBe("completed");
    expect(result.state.solveAttemptRecorded).toBe(true);
    expect(result.masteryUpdated).toBe(true);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith({}, "student-1", FRACTIONS, true);
    expect(mockClassify).not.toHaveBeenCalled();
  });

  it("does not complete on a matching value when isFinalAttempt is not set, but still records the first attempt", async () => {
    // Reproduces the reported bug at the conversation-handler level: the model
    // itself judges the value as correct, but without an explicit
    // isFinalAttempt signal that must never be treated as finishing the
    // problem — e.g. a scaffolding sub-step whose value coincidentally equals
    // the final answer.
    const { deps } = makeDeps({ isAttempt: true, correct: true });
    const state = solveState();
    const result = await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state,
      history: [],
      studentMessage: "7/8",
    });

    expect(result.event).toEqual({ type: "SOLVE_ATTEMPT", correct: false });
    expect(result.state).not.toBe(state); // solveAttemptRecorded flipped even though phase didn't change
    expect(result.state.phase).toBe("solve");
    expect(result.state.solveAttemptRecorded).toBe(true);
    // This is still the session's first judged SOLVE_ATTEMPT, so TS-5's
    // write-once rule fires with the gated (false) correctness — not the
    // model's raw (coincidentally-matching) verdict.
    expect(result.masteryUpdated).toBe(true);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith({}, "student-1", FRACTIONS, false);
    // Still an attempt, just not a final one — the MI pipeline fires the
    // same as any other non-final solve turn.
    expect(mockClassify).toHaveBeenCalledTimes(1);
    // The raw model verdict survives the gate on `judged`, distinct from the
    // gated `event.correct` above — this is what lets the tutor's prompt tell
    // the two "not done yet" cases apart (wrong vs. right-but-unflagged).
    expect(result.judged?.valueMatchesFinalAnswer).toBe(true);
  });

  it("tells the tutor to nudge toward the toggle, not scaffold or recap, when a value matches but isFinalAttempt is not set", async () => {
    const { deps, stream } = makeDeps({ isAttempt: true, correct: true });
    const state = solveState();

    await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state,
      history: [],
      studentMessage: "7/8",
    });

    const [streamArgs] = stream.mock.calls[0] as unknown as [{ system: unknown }];
    const system = JSON.stringify(streamArgs.system);
    expect(system).toContain("final-answer toggle");
    expect(system).not.toContain("ends the session");
  });

  it("stays in solve, fires MI, and records the first (wrong) attempt immediately", async () => {
    const { deps } = makeDeps({ isAttempt: true, correct: false });
    const state = solveState();
    const result = await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state,
      history: [],
      studentMessage: "1",
      isFinalAttempt: true,
    });

    expect(result.state.phase).toBe("solve"); // stays in solve
    expect(result.state.solveAttemptRecorded).toBe(true);
    expect(result.misconceptionFired).toBe(true);
    expect(mockClassify).toHaveBeenCalledTimes(1);
    // Unlike gap_check, a solve attempt is classified against the assignment
    // problem's own fixed question/answer.
    expect(mockClassify).toHaveBeenCalledWith(
      expect.objectContaining({
        question: PROBLEM.questionContent,
        correctAnswer: PROBLEM.correctAnswer,
      }),
      // Regression guard: must reuse the turn's injected client, not a fresh
      // one built internally (the exact bug fixed in an earlier commit).
      deps.anthropic,
    );
    // Not deferred to eventual completion — a wrong first attempt still
    // leaves a real mastery data point even if the session is abandoned here.
    expect(result.masteryUpdated).toBe(true);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith({}, "student-1", FRACTIONS, false);
  });

  it("skips MI on a wrong solve attempt when the problem has no tagged topics, instead of firing with an empty topicId", async () => {
    const { deps } = makeDeps({ isAttempt: true, correct: false });
    const untaggedProblem = makeProblem([]);
    const result = await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: untaggedProblem,
      state: advance(gapCheckState(), { type: "GAP_ATTEMPT", correct: true }),
      history: [],
      studentMessage: "1",
      isFinalAttempt: true,
    });

    expect(result.misconceptionFired).toBe(false);
    expect(result.misconceptionPromise).toBeNull();
    expect(mockClassify).not.toHaveBeenCalled();
    // The mastery write loops over problem.tops separately from the
    // misconception pipeline's topicId derivation — with no tagged topics,
    // that loop body never runs, so there's nothing to update either.
    expect(mockUpdate).toHaveBeenCalledTimes(0);
  });

  it("never writes problem.tops masteries again after the first solve attempt in a session", async () => {
    const { deps: firstDeps } = makeDeps({ isAttempt: true, correct: false });
    const afterFirst = await handleTurn(firstDeps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state: solveState(),
      history: [],
      studentMessage: "1",
      isFinalAttempt: true,
    });
    expect(mockUpdate).toHaveBeenCalledTimes(1);

    // A second wrong attempt in the same session...
    const { deps: secondDeps } = makeDeps({ isAttempt: true, correct: false });
    const afterSecond = await handleTurn(secondDeps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state: afterFirst.state,
      history: [],
      studentMessage: "2",
      isFinalAttempt: true,
    });
    expect(afterSecond.masteryUpdated).toBe(false);
    expect(mockUpdate).toHaveBeenCalledTimes(1); // still just the first write

    // ...and a third, this time correct/final, completes the session but
    // still doesn't write to problem.tops again.
    const { deps: thirdDeps } = makeDeps({ isAttempt: true, correct: true });
    const afterThird = await handleTurn(thirdDeps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state: afterSecond.state,
      history: [],
      studentMessage: "7/8",
      isFinalAttempt: true,
    });
    expect(afterThird.state.status).toBe("completed");
    expect(afterThird.masteryUpdated).toBe(false);
    expect(mockUpdate).toHaveBeenCalledTimes(1); // unchanged
  });

  it("dedupes mastery writes across duplicate problem topics", async () => {
    const dupProblem = makeProblem([FRACTIONS, FRACTIONS]);
    const profile = makeProfile(0.3);
    const state = advance(
      advance(initTutoringState(profile, dupProblem), { type: "ADVANCE" }),
      { type: "GAP_ATTEMPT", correct: true },
    ); // → solve
    const { deps } = makeDeps({ isAttempt: true, correct: true });

    await handleTurn(deps, {
      profile,
      problem: dupProblem,
      state,
      history: [],
      studentMessage: "7/8",
      isFinalAttempt: true,
    });

    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  it("does not re-run mastery when the session is already completed", async () => {
    const { deps } = makeDeps();
    const completed = {
      phase: "review" as const,
      status: "completed" as const,
      gaps: [{ topicId: DIVISION, name: "x", resolved: true }],
      gapStage: "probe" as const,
      solveAttemptRecorded: true,
    };
    const result = await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state: completed,
      history: [],
      studentMessage: "thanks!",
    });

    expect(result.state).toBe(completed); // ADVANCE is a no-op once completed
    expect(result.masteryUpdated).toBe(false);
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});

describe("handleTurn — misconception pipeline (dedup + write)", () => {
  it("never blocks the reply stream on the misconception pipeline", async () => {
    let resolveClassify: (value: string | null) => void = () => {};
    mockClassify.mockImplementation(
      () => new Promise((resolve) => { resolveClassify = resolve; }),
    );
    const { deps, stream } = makeDeps({ isAttempt: true, correct: false });
    const gapCheckQuestion = "What is 1/2 + 1/4?";

    const result = await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state: gapCheckState(),
      history: [{ role: "assistant", content: gapCheckQuestion }],
      studentMessage: "1/4",
    });

    // The reply stream is already available even though classifyMisconception
    // hasn't resolved yet — proves the reply never waits on the pipeline.
    expect(stream).toHaveBeenCalledTimes(1);
    expect(result.stream).toEqual({ sentinel: "stream" });
    expect(result.misconceptionPromise).not.toBeNull();

    resolveClassify(null);
    await result.misconceptionPromise;
  });

  it("inserts a novel misconception: classify → description, match → novel", async () => {
    mockClassify.mockResolvedValue("adds numerators and denominators separately");
    mockMatch.mockResolvedValue("novel");
    const { deps } = makeDeps({ isAttempt: true, correct: false });
    const gapCheckQuestion = "What is 1/2 + 1/4?";

    const result = await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state: gapCheckState(),
      history: [{ role: "assistant", content: gapCheckQuestion }],
      studentMessage: "1/4",
    });
    await result.misconceptionPromise;

    expect(mockGetWeaknessesForTopic).toHaveBeenCalledWith({}, "student-1", FRACTIONS);
    expect(mockMatch).toHaveBeenCalledWith(
      [],
      "adds numerators and denominators separately",
      deps.anthropic,
    );
    expect(mockInsertWeakness).toHaveBeenCalledWith(
      {},
      "student-1",
      FRACTIONS,
      "adds numerators and denominators separately",
    );
    expect(mockIncrementWeakness).not.toHaveBeenCalled();
  });

  it("increments a matched misconception: classify → description, match → existing id", async () => {
    mockClassify.mockResolvedValue("adds numerators and denominators separately");
    mockMatch.mockResolvedValue({ id: "w1" });
    const { deps } = makeDeps({ isAttempt: true, correct: false });
    const gapCheckQuestion = "What is 1/2 + 1/4?";

    const result = await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state: gapCheckState(),
      history: [{ role: "assistant", content: gapCheckQuestion }],
      studentMessage: "1/4",
    });
    await result.misconceptionPromise;

    expect(mockIncrementWeakness).toHaveBeenCalledWith({}, "w1");
    expect(mockInsertWeakness).not.toHaveBeenCalled();
  });

  it("logs result=failed, not a false success, when insertWeakness's write itself fails", async () => {
    mockClassify.mockResolvedValue("adds numerators and denominators separately");
    mockMatch.mockResolvedValue("novel");
    // insertWeakness already logs+swallows its own DB error and resolves
    // null on failure (the module mock's default) — the pipeline's own
    // summary log must reflect that, not unconditionally claim "inserted".
    mockInsertWeakness.mockResolvedValue(null);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const { deps } = makeDeps({ isAttempt: true, correct: false });
    const gapCheckQuestion = "What is 1/2 + 1/4?";

    const result = await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state: gapCheckState(),
      history: [{ role: "assistant", content: gapCheckQuestion }],
      studentMessage: "1/4",
    });
    await result.misconceptionPromise;

    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("result=failed"));
    logSpy.mockRestore();
  });

  it("logs result=inserted when the write actually succeeds", async () => {
    mockClassify.mockResolvedValue("adds numerators and denominators separately");
    mockMatch.mockResolvedValue("novel");
    mockInsertWeakness.mockResolvedValue({
      id: "33333333-3333-3333-3333-333333333333" as UUID,
      topicId: FRACTIONS,
      name: "Adding Fractions",
      description: "adds numerators and denominators separately",
      observedCount: 1,
      lastObserved: Date.now(),
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const { deps } = makeDeps({ isAttempt: true, correct: false });
    const gapCheckQuestion = "What is 1/2 + 1/4?";

    const result = await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state: gapCheckState(),
      history: [{ role: "assistant", content: gapCheckQuestion }],
      studentMessage: "1/4",
    });
    await result.misconceptionPromise;

    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("result=inserted"));
    logSpy.mockRestore();
  });

  it("skips dedup + write entirely when classification finds no misconception", async () => {
    mockClassify.mockResolvedValue(null);
    const { deps } = makeDeps({ isAttempt: true, correct: false });
    const gapCheckQuestion = "What is 1/2 + 1/4?";

    const result = await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state: gapCheckState(),
      history: [{ role: "assistant", content: gapCheckQuestion }],
      studentMessage: "1/4",
    });
    await result.misconceptionPromise;

    expect(mockGetWeaknessesForTopic).not.toHaveBeenCalled();
    expect(mockMatch).not.toHaveBeenCalled();
    expect(mockInsertWeakness).not.toHaveBeenCalled();
    expect(mockIncrementWeakness).not.toHaveBeenCalled();
  });

  it("swallows a pipeline failure instead of rejecting, and logs it", async () => {
    mockClassify.mockRejectedValue(new Error("Haiku is down"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps } = makeDeps({ isAttempt: true, correct: false });
    const gapCheckQuestion = "What is 1/2 + 1/4?";

    const result = await handleTurn(deps, {
      profile: GAP_PROFILE,
      problem: PROBLEM,
      state: gapCheckState(),
      history: [{ role: "assistant", content: gapCheckQuestion }],
      studentMessage: "1/4",
    });

    await expect(result.misconceptionPromise).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalled();

    errorSpy.mockRestore();
  });
});
