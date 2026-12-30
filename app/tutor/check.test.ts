import { beforeEach, describe, expect, it, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Problem, StudentProfile } from "@/app/types";
import { getAnnotations, insertAnnotation, setAnnotationNote } from "@/app/queries/annotations";
import { insertCheck, uploadSnapshot } from "@/app/queries/checks";
import { setReadBack } from "@/app/queries/finalAnswers";
import { classifyMisconception, matchWeakness } from "@/app/queries/claude";
import {
  getGapExploration,
  saveGapExploration,
  type GapExploration,
} from "@/app/queries/gapExploration";
import { updateMasteryCounts } from "@/app/queries/masteries";
import {
  getWeaknessesForTopic,
  incrementWeakness,
  insertWeakness,
} from "@/app/queries/weaknesses";
import { RENDERER_VERSION } from "@/lib/work";
import { UNREADABLE_MESSAGE, handleCheck, type CheckJudgment } from "./check";

vi.mock("@/app/queries/annotations", () => ({
  getAnnotations: vi.fn(),
  insertAnnotation: vi.fn(),
  setAnnotationNote: vi.fn(),
}));
vi.mock("@/app/queries/checks", () => ({ insertCheck: vi.fn(), uploadSnapshot: vi.fn() }));
vi.mock("@/app/queries/claude", () => ({ classifyMisconception: vi.fn(), matchWeakness: vi.fn() }));
vi.mock("@/app/queries/finalAnswers", () => ({ setReadBack: vi.fn() }));
vi.mock("@/app/queries/masteries", () => ({ updateMasteryCounts: vi.fn() }));
vi.mock("@/app/queries/gapExploration", () => ({
  getGapExploration: vi.fn(),
  saveGapExploration: vi.fn(),
}));
vi.mock("@/app/queries/weaknesses", () => ({
  getWeaknessesForTopic: vi.fn(),
  incrementWeakness: vi.fn(),
  insertWeakness: vi.fn(),
}));

const TOPIC = "11111111-1111-1111-1111-111111111111";

const problem = {
  id: "p1",
  questionContent: "Solve 3x + 5 = 20",
  correctAnswer: "x = 5",
  orderIndex: 0,
  tops: [TOPIC],
} as unknown as Problem;

const profile: StudentProfile = {
  courseName: "Algebra",
  student: { id: "u1", firstName: "Ada" },
  topicMasteryScores: { [TOPIC]: { name: "Linear equations", mastery: 0.4 } },
  weaknesses: {},
};

const bounds = { x: 0, y: 0, w: 1, h: 1 };
const regions = [
  { number: 1, itemIds: [1, 2], bounds },
  { number: 2, itemIds: [3, 4], bounds },
  { number: 3, itemIds: [5], bounds },
];

const judgment = (over: Partial<CheckJudgment> = {}): CheckJudgment => ({
  transcription: [{ ref: "1", reads: "3x = 25", isMarkup: false }],
  understanding: null,
  verdict: "mistake",
  mistakeRefs: ["2"],
  mistakeExplanation: "added 5 instead of subtracting",
  annotationRef: "2",
  linkedTopicId: TOPIC,
  misconception: "moves terms without changing sign",
  finalAnswerRead: null,
  ...over,
});

const usage = { input_tokens: 10, output_tokens: 5 };

/** What the fake model does: the judgment call's response, then the reply's deltas. */
function makeDeps(
  response: { stop_reason?: string; text?: string } | CheckJudgment = judgment(),
  replyStop = "end_turn",
) {
  const message =
    "verdict" in response
      ? { stop_reason: "end_turn", text: JSON.stringify(response) }
      : response;
  const create = vi.fn(async () => ({
    model: "claude-sonnet-5-6",
    usage,
    stop_reason: message.stop_reason ?? "end_turn",
    content: [{ type: "text", text: message.text ?? "" }],
  }));
  const stream = vi.fn(() => ({
    async *[Symbol.asyncIterator]() {
      for (const text of ["What ", "happens to 5?"]) {
        yield { type: "content_block_delta", delta: { type: "text_delta", text } };
      }
    },
    finalMessage: async () => ({ stop_reason: replyStop }),
  }));
  const anthropic = { beta: { messages: { create, stream } } } as unknown as Anthropic;
  return { deps: { anthropic, supabase: {} as SupabaseClient }, create, stream };
}

const check = (deps: ReturnType<typeof makeDeps>["deps"], over = {}) =>
  handleCheck(deps, {
    sessionId: "s1",
    profile,
    problem,
    intent: "verify",
    uptoSeq: 7,
    regions,
    tiles: ["AAAA"],
    ...over,
  });

async function read(reply: AsyncIterable<string>) {
  let text = "";
  for await (const chunk of reply) text += chunk;
  return text;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getAnnotations).mockResolvedValue([]);
  vi.mocked(insertCheck).mockResolvedValue(true);
  vi.mocked(insertAnnotation).mockResolvedValue("ann-1");
  vi.mocked(setAnnotationNote).mockResolvedValue(true);
  vi.mocked(uploadSnapshot).mockResolvedValue(true);
  vi.mocked(setReadBack).mockResolvedValue(true);
  vi.mocked(getGapExploration).mockResolvedValue({ exploring: null, countedTopicIds: [] });
  vi.mocked(saveGapExploration).mockResolvedValue(true);
  vi.mocked(classifyMisconception).mockResolvedValue("keeps the sign when moving a term");
  vi.mocked(getWeaknessesForTopic).mockResolvedValue([]);
  vi.mocked(matchWeakness).mockResolvedValue("novel");
  vi.mocked(insertWeakness).mockResolvedValue({ id: "w1" } as never);
  vi.mocked(incrementWeakness).mockResolvedValue({ id: "w1" } as never);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("handleCheck — anchoring by verdict", () => {
  it.each(["mistake", "on_track", "incomplete"] as const)(
    "%s anchors an Annotation to the strokes of the Region the Tutor names",
    async (verdict) => {
      const { deps } = makeDeps(judgment({ verdict, annotationRef: "2", mistakeRefs: [] }));
      const result = await check(deps);
      expect(result.annotation).toEqual({ id: "ann-1", anchoredItemIds: [3, 4] });
      expect(insertAnnotation).toHaveBeenCalledWith(
        deps.supabase,
        expect.objectContaining({ sessionId: "s1", studentId: "u1", anchoredItemIds: [3, 4] }),
      );
    },
  );

  it("reads a Region ref written as words", async () => {
    const { deps } = makeDeps(judgment({ annotationRef: "Region 3" }));
    expect((await check(deps)).annotation?.anchoredItemIds).toEqual([5]);
  });

  it("falls back to the mistake's Regions when the named one doesn't exist", async () => {
    const { deps } = makeDeps(judgment({ annotationRef: "9", mistakeRefs: ["1", "2"] }));
    expect((await check(deps)).annotation?.anchoredItemIds).toEqual([1, 2, 3, 4]);
  });

  it("falls back to the last Region, where the Student stopped", async () => {
    const { deps } = makeDeps(judgment({ verdict: "incomplete", annotationRef: null, mistakeRefs: [] }));
    expect((await check(deps)).annotation?.anchoredItemIds).toEqual([5]);
  });

  it("leaves the Annotation unanchored on a blank Canvas", async () => {
    const { deps } = makeDeps(judgment({ verdict: "incomplete", annotationRef: null, mistakeRefs: [] }));
    const result = await check(deps, { regions: [], intent: "stuck" });
    expect(result.annotation).toEqual({ id: "ann-1", anchoredItemIds: [] });
  });

  it("records an unreadable Check but writes no Annotation", async () => {
    const { deps, stream } = makeDeps(judgment({ verdict: "unreadable" }));
    const result = await check(deps);
    expect(result.annotation).toBeNull();
    expect(await read(result.reply)).toBe(UNREADABLE_MESSAGE);
    expect(insertCheck).toHaveBeenCalled();
    expect(insertAnnotation).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
  });
});

describe("handleCheck — persistence", () => {
  it("records the Check with what was judged, the model, usage and an expiring snapshot", async () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
    const { deps } = makeDeps();
    await check(deps, { intent: "stuck" });
    vi.useRealTimers();

    const [, row] = vi.mocked(insertCheck).mock.calls[0];
    expect(row).toMatchObject({
      sessionId: "s1",
      studentId: "u1",
      seq: 7,
      rendererVersion: RENDERER_VERSION,
      intent: "stuck",
      judgment: judgment(),
      model: "claude-sonnet-5-6",
      usage,
      snapshotPath: `u1/s1/${row.id}`,
      snapshotExpiresAt: "2026-01-31T00:00:00.000Z",
    });
    expect(uploadSnapshot).toHaveBeenCalledWith(deps.supabase, `u1/s1/${row.id}`, ["AAAA"]);
  });

  it("still completes the Check when the snapshot can't be stored", async () => {
    vi.mocked(uploadSnapshot).mockResolvedValue(false);
    const { deps } = makeDeps();
    expect((await check(deps)).annotation).not.toBeNull();
  });

  it("stores no image without a Check row to expire it", async () => {
    vi.mocked(insertCheck).mockResolvedValue(false);
    await expect(check(makeDeps().deps)).rejects.toThrow();
    expect(uploadSnapshot).not.toHaveBeenCalled();
  });

  it("drops a linked Topic that isn't on the Problem", async () => {
    const { deps } = makeDeps(judgment({ linkedTopicId: "other" }));
    await check(deps);
    expect(vi.mocked(insertCheck).mock.calls[0][1].judgment.linkedTopicId).toBeNull();
  });

  it("settles state before the reply is consumed, then saves the note", async () => {
    const { deps, stream } = makeDeps();
    const { reply } = await check(deps);
    expect(insertCheck).toHaveBeenCalled();
    expect(insertAnnotation).toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
    expect(setAnnotationNote).not.toHaveBeenCalled();

    expect(await read(reply)).toBe("What happens to 5?");
    expect(setAnnotationNote).toHaveBeenCalledWith(deps.supabase, "ann-1", "What happens to 5?");
  });

  it("saves no note when the reply is refused mid-stream", async () => {
    const { deps } = makeDeps(judgment(), "refusal");
    const { reply } = await check(deps);
    await expect(read(reply)).rejects.toThrow();
    expect(setAnnotationNote).not.toHaveBeenCalled();
  });

  it.each([
    ["the Check", insertCheck],
    ["the Annotation", insertAnnotation],
  ])("fails when %s can't be saved", async (_, insert) => {
    vi.mocked(insert).mockResolvedValue(null as never);
    await expect(check(makeDeps().deps)).rejects.toThrow();
  });
});

describe("handleCheck — unusable judgments write nothing", () => {
  it.each([
    ["a refusal", { stop_reason: "refusal", text: JSON.stringify(judgment()) }],
    ["a schema failure", { stop_reason: "schema_enforcement_failed", text: "{}" }],
    ["unparseable output", { text: "{not json" }],
    ["the wrong shape", { text: JSON.stringify({ verdict: "maybe" }) }],
    ["a cut-off response", { stop_reason: "max_tokens", text: JSON.stringify(judgment()) }],
  ])("%s", async (_, response) => {
    const { deps, stream } = makeDeps(response);
    const result = await check(deps);
    expect(result.annotation).toBeNull();
    expect(await read(result.reply)).toBe(UNREADABLE_MESSAGE);
    expect(insertCheck).not.toHaveBeenCalled();
    expect(insertAnnotation).not.toHaveBeenCalled();
    expect(uploadSnapshot).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
  });
});

describe("handleCheck — model requests", () => {
  it("sends the tiles and the Region numbers to one vision call", async () => {
    const { deps, create } = makeDeps();
    await check(deps);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]).toMatchObject([
      {
        model: "claude-sonnet-5-6",
        thinking: { type: "adaptive" },
        output_config: { effort: "low", format: { type: "json_schema" } },
        messages: [
          {
            role: "user",
            content: [{ type: "image", source: { data: "AAAA" } }, { type: "text" }],
          },
        ],
      },
    ]);
  });

  it("gives the reply call no image and not the correct answer", async () => {
    const { deps, stream } = makeDeps();
    await read((await check(deps)).reply);
    const request = JSON.stringify(stream.mock.calls[0]);
    expect(request).not.toContain('"image"');
    expect(request).not.toContain("x = 5");
  });
});

describe("handleCheck — Misconception pipeline", () => {
  const savedCheckId = () => vi.mocked(insertCheck).mock.calls[0][1].id;

  it("inserts a new Weakness linked to the Check", async () => {
    const { deps } = makeDeps();
    await (await check(deps)).misconceptionPromise;
    expect(insertWeakness).toHaveBeenCalledWith(
      deps.supabase,
      "u1",
      TOPIC,
      "keeps the sign when moving a term",
      savedCheckId(),
    );
  });

  it("increments a matching Weakness and links it to the Check", async () => {
    vi.mocked(matchWeakness).mockResolvedValue({ id: "w9" });
    const { deps } = makeDeps();
    await (await check(deps)).misconceptionPromise;
    expect(incrementWeakness).toHaveBeenCalledWith(deps.supabase, "w9", savedCheckId());
    expect(insertWeakness).not.toHaveBeenCalled();
  });

  it("classifies the suspected Misconception against the Regions around the mistake", async () => {
    const transcription = [
      { ref: "1", reads: "3x + 5 = 20", isMarkup: false },
      { ref: "2", reads: "3x = 25", isMarkup: false },
    ];
    const { deps } = makeDeps(judgment({ transcription, mistakeRefs: ["Region 2"] }));
    await (await check(deps)).misconceptionPromise;
    expect(classifyMisconception).toHaveBeenCalledWith(
      {
        topicId: TOPIC,
        topicName: "Linear equations",
        question: "Solve 3x + 5 = 20",
        correctAnswer: "x = 5",
        studentAnswer: "3x = 25",
        suspectedMisconception: "moves terms without changing sign",
      },
      deps.anthropic,
    );
  });

  it("gives the classifier all of the Work when no mistake Region matches", async () => {
    const transcription = [
      { ref: "1", reads: "3x + 5 = 20", isMarkup: false },
      { ref: "2", reads: "3x = 25", isMarkup: false },
    ];
    const { deps } = makeDeps(judgment({ transcription, mistakeRefs: [] }));
    await (await check(deps)).misconceptionPromise;
    expect(vi.mocked(classifyMisconception).mock.calls[0][0].studentAnswer).toBe(
      "3x + 5 = 20\n3x = 25",
    );
  });

  it("does not hold up the Check", async () => {
    vi.mocked(classifyMisconception).mockReturnValue(new Promise(() => {}));
    const { deps } = makeDeps();
    const result = await check(deps);
    expect(await read(result.reply)).toBe("What happens to 5?");
    expect(result.misconceptionPromise).toBeInstanceOf(Promise);
  });

  it.each([
    ["on_track", { verdict: "on_track" as const }],
    ["incomplete", { verdict: "incomplete" as const }],
    ["unreadable", { verdict: "unreadable" as const }],
    ["a mistake with no linked Topic", { linkedTopicId: null }],
    ["a mistake with a Topic not on the Problem", { linkedTopicId: "other" }],
    ["a mistake with no suspected Misconception", { misconception: null }],
  ])("does not fire on %s", async (_, over) => {
    const { deps } = makeDeps(judgment(over));
    const result = await check(deps);
    expect(result.misconceptionPromise).toBeNull();
    expect(classifyMisconception).not.toHaveBeenCalled();
  });

  it.each([
    ["classifying", classifyMisconception],
    ["reading Weaknesses", getWeaknessesForTopic],
    ["matching", matchWeakness],
    ["inserting", insertWeakness],
  ])("swallows a failure while %s", async (_, step) => {
    vi.mocked(step).mockRejectedValue(new Error("boom"));
    const { deps } = makeDeps();
    const result = await check(deps);
    await expect(result.misconceptionPromise).resolves.toBeUndefined();
    expect(result.annotation).not.toBeNull();
    expect(await read(result.reply)).toBe("What happens to 5?");
  });
});

describe("handleCheck — reading back a Final Answer", () => {
  const asFinal = { intent: "final_answer" as const };
  const answered = (over: Partial<CheckJudgment> = {}) =>
    judgment({ finalAnswerRead: "x = 7", ...over });

  it("asks the Student to confirm what was read, pinning no note and judging nothing", async () => {
    const { deps, stream } = makeDeps(answered());
    const result = await check(deps, asFinal);
    const checkId = vi.mocked(insertCheck).mock.calls[0][1].id;
    expect(result).toMatchObject({
      annotation: null,
      readBack: { checkId, value: "x = 7" },
      misconceptionPromise: null,
    });
    expect(await read(result.reply)).toBe("I read your answer as x = 7, is that right?");
    expect(setReadBack).toHaveBeenCalledWith(deps.supabase, "s1", {
      checkId: vi.mocked(insertCheck).mock.calls[0][1].id,
      value: "x = 7",
    });
    expect(insertAnnotation).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
  });

  it.each([
    ["no answer is in the Work", { finalAnswerRead: null }],
    ["the answer can't be read", { finalAnswerRead: "[unreadable]" }],
    ["the Work can't be read", { verdict: "unreadable" as const }],
  ])("drops any earlier read-back when %s", async (_, over) => {
    const { deps } = makeDeps(answered(over));
    expect((await check(deps, asFinal)).readBack).toBeNull();
    expect(setReadBack).toHaveBeenCalledWith(deps.supabase, "s1", null);
  });

  it.each([
    ["refused", { stop_reason: "refusal" }],
    ["unparseable", { text: "not json" }],
  ])("drops any earlier read-back when the judgment is %s", async (_, response) => {
    const { deps } = makeDeps(response);
    const result = await check(deps, asFinal);
    expect(result.readBack).toBeNull();
    expect(setReadBack).toHaveBeenCalledWith(deps.supabase, "s1", null);
  });

  it("keeps the read-back when an ordinary Check's judgment is refused", async () => {
    await check(makeDeps({ stop_reason: "refusal" }).deps);
    expect(setReadBack).not.toHaveBeenCalled();
  });

  it("leaves the read-back alone on an ordinary Check", async () => {
    const result = await check(makeDeps(answered()).deps);
    expect(result.readBack).toBeNull();
    expect(setReadBack).not.toHaveBeenCalled();
  });

  it.each(["verify", "stuck", "final_answer"] as const)("a %s Check never writes Mastery", async (intent) => {
    const { deps } = makeDeps(answered());
    await read((await check(deps, { intent })).reply);
    expect(updateMasteryCounts).not.toHaveBeenCalled();
  });
});

describe("handleCheck — Gaps", () => {
  const OTHER = "22222222-2222-2222-2222-222222222222";
  const twoTopics = { ...problem, tops: [TOPIC, OTHER] };
  const withMastery = (mastery: number | null, other: number | null = 0.2): StudentProfile => ({
    ...profile,
    topicMasteryScores: {
      [TOPIC]: { name: "Linear equations", mastery },
      [OTHER]: { name: "Fractions", mastery: other },
    },
  });
  const open = { topicId: OTHER, topicName: "Fractions", annotationId: "ann-0" };
  const exploring = (state: Partial<GapExploration> = {}) => {
    vi.mocked(getGapExploration).mockResolvedValue({
      exploring: open,
      countedTopicIds: [],
      ...state,
    });
    vi.mocked(getAnnotations).mockResolvedValue([
      { id: "ann-0", anchoredItemIds: [1], note: "What is a half of a half?" },
    ]);
  };
  const run = async (over: Partial<CheckJudgment> = {}, input = {}) => {
    const fakes = makeDeps(judgment(over));
    const result = await check(fakes.deps, { problem: twoTopics, profile: withMastery(0.4), ...input });
    await read(result.reply);
    return { ...fakes, result };
  };
  const savedState = () => vi.mocked(saveGapExploration).mock.calls[0]?.[3];
  const replyRequest = (stream: ReturnType<typeof makeDeps>["stream"]) =>
    JSON.stringify(stream.mock.calls[0]);

  it("opens a Gap on a below-threshold linked Topic and asks a practice question", async () => {
    const { stream } = await run();
    expect(savedState()).toEqual({
      exploring: { topicId: TOPIC, topicName: "Linear equations", annotationId: "ann-1" },
      countedTopicIds: [],
    });
    expect(replyRequest(stream)).toContain("practice question on Linear equations");
  });

  it("settles the Gap before the reply is consumed", async () => {
    const { deps } = makeDeps();
    await check(deps);
    expect(saveGapExploration).toHaveBeenCalled();
  });

  it.each([
    ["an unassessed Topic", null],
    ["a Topic at the threshold", 0.6],
    ["a Topic above the threshold", 0.9],
  ])("never opens a Gap on %s", async (_, mastery) => {
    const { stream } = await run({}, { profile: withMastery(mastery) });
    expect(saveGapExploration).not.toHaveBeenCalled();
    expect(replyRequest(stream)).not.toContain("practice question");
  });

  it.each([
    ["without a mistake", { verdict: "incomplete" as const }],
    ["without a linked Topic", { linkedTopicId: null }],
  ])("opens no Gap %s", async (_, over) => {
    await run(over);
    expect(saveGapExploration).not.toHaveBeenCalled();
  });

  it("explores only one Gap at a time", async () => {
    exploring();
    const { stream } = await run();
    expect(saveGapExploration).not.toHaveBeenCalled();
    expect(replyRequest(stream)).not.toContain("practice question");
  });

  it.each([
    ["its note's strokes are erased", {}, {}, { regions: regions.slice(1) }],
    [
      "its note never arrived",
      { exploring: { ...open, annotationId: "lost" } },
      {},
      {},
    ],
  ])("opens a different Gap once %s", async (_, state, over, input) => {
    exploring(state);
    await run(over, input);
    expect(savedState()?.exploring).toMatchObject({ topicId: TOPIC, annotationId: "ann-1" });
  });

  it("keeps a Gap reopened on an already counted Topic open until it is answered", async () => {
    exploring({ countedTopicIds: [OTHER] });
    await run();
    expect(saveGapExploration).not.toHaveBeenCalled();
  });

  it("closes the Gap once the Work is back on track", async () => {
    exploring();
    await run({ verdict: "on_track" });
    expect(savedState()).toEqual({ exploring: null, countedTopicIds: [] });
  });

  it("writes no Mastery", async () => {
    await run();
    expect(updateMasteryCounts).not.toHaveBeenCalled();
  });

  it.each([
    ["can't be read", () => vi.mocked(getGapExploration).mockResolvedValue(null)],
    ["can't be saved", () => vi.mocked(saveGapExploration).mockResolvedValue(false)],
  ])("writes an ordinary note when the Gap state %s", async (_, arrange) => {
    arrange();
    const { stream, result } = await run();
    expect(result.annotation).not.toBeNull();
    expect(replyRequest(stream)).not.toContain("practice question");
  });
});
