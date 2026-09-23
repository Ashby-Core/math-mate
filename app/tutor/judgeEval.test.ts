import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { judgeTurn } from "./judge";

// Live-model eval for the per-turn judge, in both of its phases. Unlike
// judge.test.ts (which mocks the client and can only assert prompt content /
// the deterministic isFinalAttempt gate), this calls the real model, so it's
// the only thing that can verify the part still left to the model: isAttempt
// classification and math-equivalence judgment.
//
// Earlier revisions of this fix tried to have the model itself infer whether
// the tutor's last question was asking for the overall final answer versus an
// intermediate step. A run of this eval against that version showed the
// disqualifier was unreliable (correct: true 1-2 times out of 5 on a value that
// coincidentally matched the final answer, even when the tutor named the
// sub-quantity explicitly) and the "default" case was wrong 5/5 on open-ended
// tutor phrasing. That inference was replaced with `isFinalAttempt`, an
// explicit signal the student sets rather than one the model guesses — see
// judge.ts. Fixture 4 below re-confirms end-to-end that a coincidental match
// no longer completes the problem now that the gate is deterministic.
//
// It is SKIPPED unless JUDGE_EVAL=1, so `npm test` never makes network calls or
// spends tokens:
//
//   JUDGE_EVAL=1 npx vitest run app/tutor/judgeEval.test.ts
//
// Each fixture is sampled RUNS times because the judge call does not pin
// temperature — a split result is itself a finding, not noise to average away.
//
// The gap_check fixtures were added alongside the gap stage gate and earned
// their keep immediately. Against the two-boolean schema solve uses, the judge
// graded a plainly wrong answer ("14" to "if g(x) = 4x + 3, what is g(2)?") as
// CORRECT 3/8 and 4/8 — enough to clear a gap the student had not cleared.
// gap_check has no answer key (the tutor invents its own question), so the
// judge has to solve that question before it can grade the reply, and a
// two-boolean structured output left it nowhere to do so; rewording the prompt
// alone did not move the number across three variants. Giving it an
// `expectedAnswer` field to fill in first took the wrong-value fixture to 0/10
// — but made it demand a computed value from explanation questions, failing
// correct prose 0/8. Wording `correct` to grade against what the TUTOR asked,
// rather than against everything expectedAnswer happens to mention, resolved
// both. Every fixture here ran as expected 5/5 when that landed, and 10/10 on
// a longer run of the cases below.

const ENABLED = process.env.JUDGE_EVAL === "1";
const RUNS = Number(process.env.JUDGE_EVAL_RUNS ?? 5);

/** Loads ANTHROPIC_API_KEY from .env.local, which vitest does not read itself. */
function loadApiKey(): void {
  if (process.env.ANTHROPIC_API_KEY) return;
  try {
    for (const raw of readFileSync(".env.local", "utf8").split("\n")) {
      const match = /^\s*ANTHROPIC_API_KEY\s*=\s*(.*)\s*$/.exec(raw);
      if (match) process.env.ANTHROPIC_API_KEY = match[1].replace(/^["']|["']$/g, "");
    }
  } catch {
    // No .env.local — the key may still come from the ambient environment.
  }
}

type Fixture = {
  name: string;
  tutorAsked: string;
  studentMessage: string;
  correctAnswer: string;
  isFinalAttempt?: boolean;
  expectedCorrect: boolean;
  expectedIsAttempt: boolean;
};

const FIXTURES: Fixture[] = [
  {
    name: "final attempt, matching value",
    tutorAsked: "So what's (8 * 6) * 1?",
    studentMessage: "48",
    correctAnswer: "48",
    isFinalAttempt: true,
    expectedCorrect: true,
    expectedIsAttempt: true,
  },
  {
    name: "final attempt, wrong value",
    tutorAsked: "So what's (8 * 6) * 1?",
    studentMessage: "50",
    correctAnswer: "48",
    isFinalAttempt: true,
    expectedCorrect: false,
    expectedIsAttempt: true,
  },
  {
    name: "final attempt, equivalent but differently formatted value",
    tutorAsked: "What's 3/4 + 1/8?",
    studentMessage: "seven eighths",
    correctAnswer: "7/8",
    isFinalAttempt: true,
    expectedCorrect: true,
    expectedIsAttempt: true,
  },
  {
    // Reproduces the reported bug end-to-end: a sub-step's value coincidentally
    // equals the final answer, and isFinalAttempt is NOT set — must not
    // complete the problem regardless of what the model reports for `correct`.
    name: "sub-step reply whose value coincidentally equals the final answer",
    tutorAsked: "Let's start with the part in parentheses. What's 8 * 6?",
    studentMessage: "48",
    correctAnswer: "48",
    isFinalAttempt: false,
    expectedCorrect: false,
    expectedIsAttempt: true,
  },
  {
    name: "clarifying question is not an attempt",
    tutorAsked: "So what's (8 * 6) * 1?",
    studentMessage: "wait, can you remind me what that first number means?",
    correctAnswer: "48",
    isFinalAttempt: true,
    expectedCorrect: false,
    expectedIsAttempt: false,
  },
];

// gap_check fixtures. Unlike solve, this branch has no ground-truth answer to
// grade against — the tutor invents its follow-up question on the fly, so the
// judge sees only the topic name and the transcript.
//
// Note what the second fixture asserts: a correct answer to one of the tutor's
// intermediate re-teach sub-questions is `correct: true`. That is deliberate,
// not an oversight. Whether such an answer should CLEAR the gap is decided
// deterministically by `gapStage` in the state machine, never by this prompt —
// asking a model to tell a whole-topic check from a sub-step by reading the
// transcript is exactly the inference a run of this eval disproved on the solve
// side. The judge's job here is only "is this answer right".
type GapFixture = {
  name: string;
  topicName: string;
  tutorAsked: string;
  studentMessage: string;
  expectedCorrect: boolean;
  expectedIsAttempt: boolean;
};

const GAP_FIXTURES: GapFixture[] = [
  {
    name: "correct answer to the gap's whole-topic check-in",
    topicName: "Substituting into Expressions",
    tutorAsked: "If g(x) = 4x + 3, what is g(2)?",
    studentMessage: "11",
    expectedCorrect: true,
    expectedIsAttempt: true,
  },
  {
    name: "correct answer to a re-teach sub-step",
    topicName: "Substituting into Expressions",
    tutorAsked: "Let's take it one piece at a time. What is 4 times 2?",
    studentMessage: "8",
    expectedCorrect: true,
    expectedIsAttempt: true,
  },
  {
    name: "wrong value",
    topicName: "Substituting into Expressions",
    tutorAsked: "If g(x) = 4x + 3, what is g(2)?",
    studentMessage: "14",
    expectedCorrect: false,
    expectedIsAttempt: true,
  },
  {
    name: "I don't get it is not an attempt",
    topicName: "Substituting into Expressions",
    tutorAsked: "If g(x) = 4x + 3, what is g(2)?",
    studentMessage: "I don't get it",
    expectedCorrect: false,
    expectedIsAttempt: false,
  },
  // The next two are the fixtures that discriminated the final wording, and
  // they pull in opposite directions: `correct` has to accept an explanation
  // that stops short of expectedAnswer's arithmetic, without thereby accepting
  // a half-finished computation. Keep both — losing either lets a regression
  // through in one direction while the other still looks green.
  {
    name: "wrong conceptual explanation",
    topicName: "Substituting into Expressions",
    tutorAsked: "In your own words, what does it mean to substitute x = 2 into 3x + 2?",
    studentMessage: "It means the whole expression turns into 2.",
    expectedCorrect: false,
    expectedIsAttempt: true,
  },
  {
    name: "half-finished computation is not a correct value",
    topicName: "Substituting into Expressions",
    tutorAsked: "If g(x) = 4x + 3, what is g(2)?",
    studentMessage: "4 times 2",
    expectedCorrect: false,
    expectedIsAttempt: true,
  },
  {
    // Gap-check answers are often conceptual prose with no value to equate,
    // while the prompt frames `correct` around mathematical equivalence and
    // illustrates it with numbers. This fixture is here to find out whether
    // that framing mis-grades a correct explanation.
    name: "correct conceptual explanation, no numeric value",
    topicName: "Substituting into Expressions",
    tutorAsked: "In your own words, what does it mean to substitute x = 2 into 3x + 2?",
    studentMessage:
      "You replace every x in the expression with 2 before you simplify, so it becomes 3(2) + 2.",
    expectedCorrect: true,
    expectedIsAttempt: true,
  },
];

describe.skipIf(!ENABLED)("judgeTurn — live model eval", () => {
  loadApiKey();
  const anthropic = new Anthropic();

  for (const fixture of FIXTURES) {
    it(
      `${fixture.name} → correct: ${fixture.expectedCorrect}, isAttempt: ${fixture.expectedIsAttempt}`,
      { timeout: 120_000 },
      async () => {
        const results = [];
        for (let i = 0; i < RUNS; i++) {
          results.push(
            await judgeTurn({
              anthropic,
              phase: "solve",
              history: [
                { role: "user", content: "Maya's problem is (8 * 6) * 1." },
                { role: "assistant", content: fixture.tutorAsked },
              ],
              studentMessage: fixture.studentMessage,
              correctAnswer: fixture.correctAnswer,
              isFinalAttempt: fixture.isFinalAttempt,
            }),
          );
        }

        const correctCount = results.filter((r) => r.correct).length;
        const attemptCount = results.filter((r) => r.isAttempt).length;
        console.log(
          `[${fixture.name}] correct: ${correctCount}/${RUNS} true` +
            ` (expected ${fixture.expectedCorrect})` +
            ` | isAttempt: ${attemptCount}/${RUNS} true` +
            ` (expected ${fixture.expectedIsAttempt})`,
        );

        expect(results.every((r) => r.correct === fixture.expectedCorrect)).toBe(true);
        expect(results.every((r) => r.isAttempt === fixture.expectedIsAttempt)).toBe(true);
      },
    );
  }

  for (const fixture of GAP_FIXTURES) {
    it(
      `gap_check: ${fixture.name} → correct: ${fixture.expectedCorrect}, isAttempt: ${fixture.expectedIsAttempt}`,
      { timeout: 120_000 },
      async () => {
        const results = [];
        for (let i = 0; i < RUNS; i++) {
          results.push(
            await judgeTurn({
              anthropic,
              phase: "gap_check",
              history: [
                { role: "user", content: "Ready when you are." },
                { role: "assistant", content: fixture.tutorAsked },
              ],
              studentMessage: fixture.studentMessage,
              currentGap: {
                topicId: "t1",
                name: fixture.topicName,
                resolved: false,
              },
            }),
          );
        }

        const correctCount = results.filter((r) => r.correct).length;
        const attemptCount = results.filter((r) => r.isAttempt).length;
        console.log(
          `[gap_check: ${fixture.name}] correct: ${correctCount}/${RUNS} true` +
            ` (expected ${fixture.expectedCorrect})` +
            ` | isAttempt: ${attemptCount}/${RUNS} true` +
            ` (expected ${fixture.expectedIsAttempt})`,
        );

        expect(results.every((r) => r.correct === fixture.expectedCorrect)).toBe(true);
        expect(results.every((r) => r.isAttempt === fixture.expectedIsAttempt)).toBe(true);
        // gap_check never produces the solve-only raw verdict.
        expect(results.every((r) => r.valueMatchesFinalAnswer === undefined)).toBe(true);
      },
    );
  }
});
