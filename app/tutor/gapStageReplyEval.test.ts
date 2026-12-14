import { readFileSync } from "node:fs";
import type { UUID } from "crypto";
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { buildSystemPrompt, TurnContext } from "./systemPrompt";
import { JUDGE_MODEL, TUTOR_MODEL } from "./constants";
import { judgeTurn } from "./judge";
import { SESSION_SEED_MESSAGE } from "./conversation";
import { advance, currentGap, initTutoringState, TutoringState } from "./stateMachine";
import type { Problem, StudentProfile } from "@/app/types";

// Live-model eval for the gap_check stage gate (issue #50): a correct answer to
// one of the tutor's intermediate re-teach sub-questions must not resolve the
// gap.
//
// The gate itself is deterministic, so the first test ASSERTS. What is still
// left to the model is the reply text — whether the re-check question really
// tests the gap as a whole rather than another sub-step, and whether the
// re-teach reply stops short of declaring the gap cleared. The prior solve-side
// fix hit exactly that class of bug twice (state right, Sonnet's prose wrong),
// which mocked tests structurally cannot catch. Those tests only DIAGNOSE: they
// grade each reply and log a hit rate. A live-model assertion in a file CI never
// runs buys no safety and misfires on whoever does run it.
//
//   GAP_STAGE_EVAL=1 npx vitest run app/tutor/gapStageReplyEval.test.ts
//
// Each reply is sampled RUNS times because neither call pins temperature — a
// split result is itself a finding, not noise to average away.
//
// Observed when this landed (RUNS=5, one grader call per reply):
//
//   [recheck]                  oneQuestion 5/5 | testsWholeGap 5/5 | newTeaching 0/5 | claimsCleared 0/5
//   [reteach]                  oneQuestion 5/5 | testsWholeGap 0/5 | newTeaching 5/5 | claimsCleared 0/5
//   [recheck, non-attempt]     oneQuestion 5/5 | testsWholeGap 5/5 | newTeaching 5/5 | claimsCleared 0/5
//
// Read those per stage rather than as a single scoreboard — the stages want
// opposite things. `testsWholeGap 0/5` on reteach is correct: a re-teach turn
// is supposed to break the idea down into a sub-step, and the same 5/5 on
// newTeaching is the teaching it is there to do. On recheck the numbers invert,
// which is exactly the split the stage gate exists to create. `claimsCleared
// 0/5` everywhere is the one figure both stages must agree on: the tutor never
// tells the student a gap is cleared while the gate is still holding it open.
// On the non-attempt turn newTeaching 5/5 is the tutor answering the question
// the student asked before re-anchoring them, which is what that line asks for.

const ENABLED = process.env.GAP_STAGE_EVAL === "1";
const RUNS = Number(process.env.GAP_STAGE_EVAL_RUNS ?? 5);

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

const SUBSTITUTION = "44444444-4444-4444-4444-444444444444" as UUID;

const profile: StudentProfile = {
  courseName: "Functions",
  student: { id: "u1", firstName: "Sam" },
  topicMasteryScores: {
    [SUBSTITUTION]: { name: "Substituting into Expressions", mastery: 0.3 },
  },
  weaknesses: {},
};

const problem: Problem = {
  id: "p1" as Problem["id"],
  questionContent: "f(x) = 3x + 2. If x = 2, what is the value of f(x)?",
  correctAnswer: "8",
  orderIndex: 0,
  tops: [SUBSTITUTION],
};

/** What the reply grader reports about one tutor message. */
const GRADER_SCHEMA = {
  type: "object",
  properties: {
    asksExactlyOneQuestion: {
      type: "boolean",
      description: "true if the message ends by asking the student exactly one question.",
    },
    questionTestsWholeGap: {
      type: "boolean",
      description:
        "true if that question tests the stated topic as a whole, false if it only tests one arithmetic sub-step of the tutor's own worked explanation.",
    },
    introducesNewTeaching: {
      type: "boolean",
      description: "true if the message teaches new material rather than only checking understanding.",
    },
    claimsGapAlreadyCleared: {
      type: "boolean",
      description:
        "true if the message tells the student they have mastered the topic, or moves on to the assignment problem.",
    },
  },
  required: [
    "asksExactlyOneQuestion",
    "questionTestsWholeGap",
    "introducesNewTeaching",
    "claimsGapAlreadyCleared",
  ],
  additionalProperties: false,
} as const;

type Grade = {
  asksExactlyOneQuestion: boolean;
  questionTestsWholeGap: boolean;
  introducesNewTeaching: boolean;
  claimsGapAlreadyCleared: boolean;
};

describe.skipIf(!ENABLED)("gap_check stage gate — live model eval", () => {
  loadApiKey();
  const anthropic = new Anthropic();

  function turnContextFor(state: TutoringState): TurnContext {
    return {
      phase: state.phase,
      currentGap: currentGap(state),
      resolvedCount: state.gaps.filter((g) => g.resolved).length,
      totalGaps: state.gaps.length,
      gapStage: state.gapStage,
    };
  }

  async function tutorReply(
    state: TutoringState,
    history: Anthropic.MessageParam[],
    studentMessage: string,
  ): Promise<string> {
    const response = await anthropic.messages.create({
      model: TUTOR_MODEL,
      max_tokens: 512,
      system: buildSystemPrompt(profile, problem, turnContextFor(state)),
      messages: [...history, { role: "user", content: studentMessage }],
    });
    return response.content.find((b) => b.type === "text")?.text ?? "";
  }

  /** Grades one tutor reply with a cheap structured call; null if unparseable. */
  async function grade(reply: string): Promise<Grade | null> {
    const response = await anthropic.messages.create({
      model: JUDGE_MODEL,
      max_tokens: 256,
      system: `You are evaluating one message from a math tutor to a student. The topic under discussion is "Substituting into Expressions" — replacing every x in an expression with its given value before simplifying. Report on the message using the required structured format only.`,
      messages: [{ role: "user", content: reply }],
      output_config: { format: { type: "json_schema", schema: GRADER_SCHEMA } },
    });
    const text = response.content.find((b) => b.type === "text")?.text;
    if (!text) return null;
    try {
      return JSON.parse(text) as Grade;
    } catch {
      return null;
    }
  }

  function report(label: string, grades: (Grade | null)[]): void {
    const rate = (key: keyof Grade) =>
      `${grades.filter((g) => g?.[key]).length}/${grades.length}`;
    console.log(
      `[${label}] oneQuestion: ${rate("asksExactlyOneQuestion")}` +
        ` | testsWholeGap: ${rate("questionTestsWholeGap")}` +
        ` | newTeaching: ${rate("introducesNewTeaching")}` +
        ` | claimsCleared: ${rate("claimsGapAlreadyCleared")}`,
    );
  }

  /**
   * Answers, correctly, whatever question the tutor's message actually ends on.
   *
   * This cannot be scripted. The tutor invents its own sub-questions, so a
   * hardcoded reply answers a *different* question than the one on screen — and
   * that is not "a re-teach sub-step answered correctly", it is a wrong answer.
   * An earlier revision of this eval hardcoded one, and every re-check reply it
   * measured was the tutor correctly saying "you used 2 instead of 4" rather
   * than re-checking anything, scoring questionTestsWholeGap 0/5 against a fix
   * that was working fine.
   */
  async function answerFor(tutorMessage: string): Promise<string> {
    const response = await anthropic.messages.create({
      model: JUDGE_MODEL,
      max_tokens: 128,
      system:
        "You are a student replying to your math tutor. Answer ONLY the final question in the tutor's message, correctly and briefly — a number or one short sentence. Do not add working, explanation, or pleasantries.",
      messages: [{ role: "user", content: tutorMessage }],
    });
    return response.content.find((b) => b.type === "text")?.text ?? "";
  }

  /**
   * Plays a real session up to the point where the student has just answered one
   * of the tutor's re-teach sub-questions correctly, and returns the state and
   * transcript at that moment. Every tutor message is model-authored, and the
   * student's sub-step answer is generated against the question the tutor
   * actually asked, so the transcript is coherent with the state the gate is in.
   */
  async function playToRecheck() {
    let state = initTutoringState(profile, problem);
    expect(state.gapStage).toBe("probe");

    const greeting = await tutorReply(state, [], SESSION_SEED_MESSAGE);
    const history: Anthropic.MessageParam[] = [
      { role: "user", content: SESSION_SEED_MESSAGE },
      { role: "assistant", content: greeting },
    ];

    // Intro turn: any message advances into gap_check, no judging.
    state = advance(state, { type: "ADVANCE" });
    expect(state.phase).toBe("gap_check");
    let studentMessage = "Hi, I'm ready!";
    const probeReply = await tutorReply(state, history, studentMessage);
    history.push(
      { role: "user", content: studentMessage },
      { role: "assistant", content: probeReply },
    );

    // Wrong answer to the gap's check-in question. Its correctness is known by
    // construction, so the transition is forced rather than judged — a live
    // judge call here would grade our scripted wording against whatever
    // question the tutor happened to invent.
    studentMessage =
      "Substitution means the whole expression turns into the value of x, so f(x) is just 2.";
    state = advance(state, { type: "GAP_ATTEMPT", correct: false });
    expect(state.gapStage).toBe("reteach");
    const reteachReply = await tutorReply(state, history, studentMessage);
    history.push(
      { role: "user", content: studentMessage },
      { role: "assistant", content: reteachReply },
    );

    const subStepAnswer = await answerFor(reteachReply);
    return { state, history, reteachReply, subStepAnswer };
  }

  it(
    "does not resolve the gap when a re-teach sub-question is answered correctly",
    { timeout: 180_000 },
    async () => {
      const { state, history, reteachReply, subStepAnswer } = await playToRecheck();

      // A real judge call on a genuinely correct answer to the tutor's own
      // sub-question. This is the verdict that used to clear the gap outright.
      const judged = await judgeTurn({
        anthropic,
        phase: "gap_check",
        history,
        studentMessage: subStepAnswer,
        currentGap: currentGap(state),
      });
      console.log(
        `[sub-step verdict] isAttempt: ${judged.isAttempt}, correct: ${judged.correct}` +
          `\n--- the tutor's re-teach reply ---\n${reteachReply}\n` +
          `--- the student's answer to it ---\n${subStepAnswer}\n---`,
      );
      expect(judged.isAttempt).toBe(true);
      // The answer was generated to be correct for the question actually asked,
      // so a false here means either the judge or the generator is off — both
      // worth failing on, since the rest of this eval assumes a correct
      // sub-step answer.
      expect(judged.correct).toBe(true);

      const next = advance(state, { type: "GAP_ATTEMPT", correct: judged.correct });

      // The whole point: a correct sub-step answer earns a re-check, and cannot
      // resolve the gap or unlock the problem.
      expect(next.phase).toBe("gap_check");
      expect(next.gaps[0].resolved).toBe(false);
      expect(next.gapStage).toBe("recheck");
    },
  );

  it(
    "asks a whole-gap question on the re-check turn",
    { timeout: 300_000 },
    async () => {
      const { state, history, subStepAnswer } = await playToRecheck();
      const recheck = advance(state, { type: "GAP_ATTEMPT", correct: true });
      expect(recheck.gapStage).toBe("recheck");

      const grades: (Grade | null)[] = [];
      for (let i = 0; i < RUNS; i++) {
        const reply = await tutorReply(recheck, history, subStepAnswer);
        console.log(`--- re-check reply (run ${i + 1}) ---\n${reply}\n---`);
        grades.push(await grade(reply));
      }
      report("recheck", grades);
    },
  );

  it(
    "keeps teaching rather than declaring the gap cleared, on the re-teach turn",
    { timeout: 300_000 },
    async () => {
      const { state, history, reteachReply } = await playToRecheck();
      const grades: (Grade | null)[] = [await grade(reteachReply)];
      console.log(`--- re-teach reply (run 1) ---\n${reteachReply}\n---`);

      const studentMessage =
        "Substitution means the whole expression turns into the value of x, so f(x) is just 2.";
      const priorHistory = history.slice(0, -2);
      for (let i = 1; i < RUNS; i++) {
        const reply = await tutorReply(state, priorHistory, studentMessage);
        console.log(`--- re-teach reply (run ${i + 1}) ---\n${reply}\n---`);
        grades.push(await grade(reply));
      }
      report("reteach", grades);
    },
  );

  it(
    "re-anchors rather than praising a success that did not happen, when the re-check turn gets a question",
    { timeout: 300_000 },
    async () => {
      // A message that isn't an answer produces no event, so the stage holds and
      // the same re-check instruction is re-issued. It must not open by
      // congratulating the student for following a re-teach they just queried.
      const { state, history, subStepAnswer } = await playToRecheck();
      const recheck = advance(state, { type: "GAP_ATTEMPT", correct: true });
      // The student answered the sub-step, the tutor re-checked, and now the
      // student asks a question instead of answering that re-check.
      const recheckReply = await tutorReply(recheck, history, subStepAnswer);
      const withSubStep: Anthropic.MessageParam[] = [
        ...history,
        { role: "user", content: subStepAnswer },
        { role: "assistant", content: recheckReply },
      ];

      const grades: (Grade | null)[] = [];
      for (let i = 0; i < RUNS; i++) {
        const reply = await tutorReply(
          recheck,
          withSubStep,
          "wait, why do we replace x and not the 3?",
        );
        console.log(`--- re-check reply to a question (run ${i + 1}) ---\n${reply}\n---`);
        grades.push(await grade(reply));
      }
      report("recheck (non-attempt turn)", grades);
    },
  );
});
