import { describe, expect, it } from "vitest";
import type { UUID } from "crypto";
import { Problem, StudentProfile } from "@/app/types";
import { buildSystemPrompt } from "./systemPrompt";

// Topic ids reused across fixtures. Cast through UUID for the typed maps; the
// builder treats them as opaque keys.
const FRACTIONS = "11111111-1111-1111-1111-111111111111" as UUID;
const DIVISION = "22222222-2222-2222-2222-222222222222" as UUID;
const DECIMALS = "33333333-3333-3333-3333-333333333333" as UUID;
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

/** The dynamic (per-session) context block — index 1 of the returned blocks. */
function contextText(blocks: ReturnType<typeof buildSystemPrompt>): string {
  return blocks[1].text;
}

describe("buildSystemPrompt", () => {
  it("returns a cacheable static block followed by the dynamic context", () => {
    const profile: StudentProfile = {
      courseName: "Intro to Fractions",
      student: { id: "student-1", firstName: "Ada" },
      topicMasteryScores: { [FRACTIONS]: { name: "Adding Fractions", mastery: 0.3 } },
      weaknesses: {},
    };

    const blocks = buildSystemPrompt(profile, makeProblem([FRACTIONS]));

    // Two blocks: only the first (static rules) carries a cache breakpoint.
    expect(blocks).toHaveLength(2);
    expect(blocks[0].cache_control).toEqual({ type: "ephemeral" });
    expect(blocks[1].cache_control).toBeUndefined();
    // The static prefix must not contain per-student data, or caching breaks.
    expect(blocks[0].text).not.toContain("Ada Lovelace");
    expect(blocks[0].text).not.toContain("3/4");
  });

  it("labels a below-threshold prerequisite as a gap with its misconception", () => {
    const profile: StudentProfile = {
      courseName: "Intro to Fractions",
      student: { id: "student-1", firstName: "Ada" },
      topicMasteryScores: {
        [FRACTIONS]: { name: "Adding Fractions", mastery: 0.3 },
      },
      weaknesses: {
        [FRACTIONS]: {
          name: "Adding Fractions",
          items: ["adds numerators and denominators directly"],
        },
      },
    };

    const blocks = buildSystemPrompt(profile, makeProblem([FRACTIONS]));
    const text = contextText(blocks);

    expect(text).toContain("Adding Fractions [GAP]");
    expect(text).toContain("adds numerators and denominators directly");
    // The correct answer is available to the tutor (system-only, never to UI).
    expect(text).toContain("7/8");
    expect(blocks).toMatchSnapshot();
  });

  it("classifies mixed gap / ok / unassessed prerequisites", () => {
    const profile: StudentProfile = {
      courseName: "Intro to Fractions",
      student: { id: "student-1", firstName: "Ada" },
      topicMasteryScores: {
        [FRACTIONS]: { name: "Adding Fractions", mastery: 0.3 },
        [DIVISION]: { name: "Long Division", mastery: 0.9 },
        [DECIMALS]: { name: "Decimals", mastery: null },
      },
      weaknesses: {},
    };

    const blocks = buildSystemPrompt(
      profile,
      makeProblem([FRACTIONS, DIVISION, DECIMALS]),
    );
    const text = contextText(blocks);

    expect(text).toContain("Adding Fractions [GAP]");
    expect(text).toContain("Long Division [OK]");
    // Unassessed mastery is null -> NOT a gap.
    expect(text).toContain("Decimals [UNASSESSED]");
    expect(blocks).toMatchSnapshot();
  });

  it("produces a stable shape for an empty profile", () => {
    const profile: StudentProfile = {
      courseName: "",
      student: { id: "student-1", firstName: "" },
      topicMasteryScores: {},
      weaknesses: {},
    };

    const blocks = buildSystemPrompt(profile, makeProblem([]));
    const text = contextText(blocks);

    expect(text).toContain("(unnamed course)");
    expect(text).toContain("no prerequisite topics");
    expect(blocks).toMatchSnapshot();
  });
});

describe("buildSystemPrompt — turn context (TS-3)", () => {
  const profile: StudentProfile = {
    courseName: "Intro to Fractions",
    student: { id: "student-1", firstName: "Ada" },
    topicMasteryScores: { [FRACTIONS]: { name: "Adding Fractions", mastery: 0.3 } },
    weaknesses: {},
  };

  it("omits the turn block when no turn context is given", () => {
    expect(buildSystemPrompt(profile, makeProblem([FRACTIONS]))).toHaveLength(2);
  });

  it("appends an uncached gap_check turn block naming the current gap", () => {
    const blocks = buildSystemPrompt(profile, makeProblem([FRACTIONS]), {
      phase: "gap_check",
      currentGap: { topicId: FRACTIONS, name: "Adding Fractions", resolved: false },
      resolvedCount: 0,
      totalGaps: 2,
      gapStage: "probe",
    });

    expect(blocks).toHaveLength(3);
    expect(blocks[2].cache_control).toBeUndefined();
    expect(blocks[2].text).toContain("gap_check");
    expect(blocks[2].text).toContain('Probe this gap now: "Adding Fractions"');
    expect(blocks[2].text).toContain("0 of 2 gaps resolved");
  });

  it("frames a re-teach turn as teaching, not as a fresh probe", () => {
    const blocks = buildSystemPrompt(profile, makeProblem([FRACTIONS]), {
      phase: "gap_check",
      currentGap: { topicId: FRACTIONS, name: "Adding Fractions", resolved: false },
      resolvedCount: 0,
      totalGaps: 1,
      gapStage: "reteach",
    });

    expect(blocks[2].text).toContain("RE-TEACHING");
    expect(blocks[2].text).toContain('"Adding Fractions"');
    // The gap is not cleared, so the tutor must not act as though it is.
    expect(blocks[2].text).toContain("NOT cleared");
    // A re-teach turn must not ask for another opening mini-lesson.
    expect(blocks[2].text).not.toContain("Give ONE mini-lesson");
  });

  it("frames a re-check turn as a whole-gap question with no new teaching", () => {
    const blocks = buildSystemPrompt(profile, makeProblem([FRACTIONS]), {
      phase: "gap_check",
      currentGap: { topicId: FRACTIONS, name: "Adding Fractions", resolved: false },
      resolvedCount: 0,
      totalGaps: 1,
      gapStage: "recheck",
    });

    expect(blocks[2].text).toContain("RE-CHECKING");
    expect(blocks[2].text).toContain("AS A WHOLE");
    expect(blocks[2].text).toContain("not a sub-step");
    expect(blocks[2].text).toContain("NO new teaching");
    expect(blocks[2].text).not.toContain("mini-lesson");
  });

  it("uses the all-resolved gap_check line regardless of stage", () => {
    // Only reachable from a persisted row; the stage is meaningless with no
    // gap left to work on, so it must not leak a re-teach instruction.
    const blocks = buildSystemPrompt(profile, makeProblem([FRACTIONS]), {
      phase: "gap_check",
      currentGap: null,
      resolvedCount: 1,
      totalGaps: 1,
      gapStage: "recheck",
    });

    expect(blocks[2].text).toContain("All gaps are resolved.");
    expect(blocks[2].text).not.toContain("RE-CHECKING");
  });

  it("frames the review turn as a session-ending recap", () => {
    const blocks = buildSystemPrompt(profile, makeProblem([FRACTIONS]), {
      phase: "review",
      currentGap: null,
      resolvedCount: 1,
      totalGaps: 1,
      gapStage: "probe",
    });

    expect(blocks[2].text).toContain("recap");
    expect(blocks[2].text).toContain("ends the session");
  });

  it("tells the tutor to acknowledge skipping the gap check when a problem has no gaps", () => {
    const blocks = buildSystemPrompt(profile, makeProblem([FRACTIONS]), {
      phase: "solve",
      currentGap: null,
      resolvedCount: 0,
      totalGaps: 0,
      gapStage: "probe",
    });

    expect(blocks[2].text).toContain("no prerequisite gaps to check");
    expect(blocks[2].text).toContain("briefly acknowledge that");
  });

  it("frames the solve turn as normal once gaps were actually resolved", () => {
    const blocks = buildSystemPrompt(profile, makeProblem([FRACTIONS]), {
      phase: "solve",
      currentGap: null,
      resolvedCount: 1,
      totalGaps: 1,
      gapStage: "probe",
    });

    expect(blocks[2].text).toContain("All gaps are resolved");
    expect(blocks[2].text).not.toContain("no prerequisite gaps to check");
  });

  it("nudges toward the final-answer toggle instead of scaffolding, when the value matched but wasn't flagged final", () => {
    const blocks = buildSystemPrompt(profile, makeProblem([FRACTIONS]), {
      phase: "solve",
      currentGap: null,
      resolvedCount: 1,
      totalGaps: 1,
      gapStage: "probe",
      valueMatchesFinalAnswer: true,
    });

    expect(blocks[2].text).toContain(
      "they have not flagged it as their final-answer attempt yet",
    );
    expect(blocks[2].text).toContain("final-answer toggle");
    // Tells the tutor explicitly not to decide the session is over itself —
    // the earlier reported bug was the tutor treating an unflagged match as
    // if it were a completed recap.
    expect(blocks[2].text).toContain("do not write a recap");
    // Must not fall back to the normal scaffold instruction either.
    expect(blocks[2].text).not.toContain("Scaffold the student through it step by step");
  });

  it("does not nudge toward the toggle when the value didn't match (normal scaffold continues)", () => {
    const blocks = buildSystemPrompt(profile, makeProblem([FRACTIONS]), {
      phase: "solve",
      currentGap: null,
      resolvedCount: 1,
      totalGaps: 1,
      gapStage: "probe",
      valueMatchesFinalAnswer: false,
    });

    expect(blocks[2].text).toContain("All gaps are resolved");
    expect(blocks[2].text).not.toContain("final-answer toggle");
  });
});
