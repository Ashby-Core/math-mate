import type { SupabaseClient } from "@supabase/supabase-js";
import type { Problem, StudentProfile } from "@/app/types";
import type { Annotation } from "@/app/queries/annotations";
import {
  getGapExploration,
  saveGapExploration,
  type ExploredGap,
  type GapExploration,
} from "@/app/queries/gapExploration";
import type { Region } from "@/lib/work";
import { updateMasteryCounts } from "@/app/queries/masteries";
import type { CheckJudgment } from "./check";
import { resolvePrerequisites } from "./gaps";

// The life of a Gap: opened by a Check, answered in its Thread, closed by a
// correct answer or by the Thread moving on. At most one is explored at a time.

type CheckOutcome = {
  judgment: CheckJudgment;
  regions: Region[];
  /** The Session's earlier Annotations, or null if they couldn't be read. */
  notes: Annotation[] | null;
};

/** Whether this Check shows the Student has left the Gap's Thread behind. */
function threadMovedOn(state: GapExploration, gap: ExploredGap, check: CheckOutcome): boolean {
  const { judgment, regions, notes } = check;
  if (judgment.verdict === "on_track") return true;
  if (state.countedTopicIds.includes(gap.topicId)) return true;
  if (!notes) return false;
  const note = notes.find(({ id }) => id === gap.annotationId);
  // A note that never arrived has no Thread to answer in.
  if (!note) return true;
  const inWork = new Set(regions.flatMap((region) => region.itemIds));
  return note.anchoredItemIds.length > 0 && !note.anchoredItemIds.some((id) => inWork.has(id));
}

/**
 * Closes a Gap the Student has moved on from, and opens one if the mistake
 * traces to a Topic they're weak in and none is open. Returns the Gap opened,
 * whose practice question the new Annotation should ask.
 */
export async function settleGapAfterCheck(
  supabase: SupabaseClient,
  input: CheckOutcome & {
    sessionId: string;
    annotationId: string;
    profile: StudentProfile;
    problem: Problem;
  },
): Promise<ExploredGap | null> {
  const { sessionId, annotationId, profile, problem, judgment } = input;
  const state = await getGapExploration(supabase, sessionId);
  if (!state) return null;

  const { exploring } = state;
  const stillExploring = exploring && !threadMovedOn(state, exploring, input) ? exploring : null;

  let opened: ExploredGap | null = null;
  if (!stillExploring && judgment.verdict === "mistake") {
    const topic = resolvePrerequisites(profile, problem).find(
      ({ topicId }) => topicId === judgment.linkedTopicId,
    );
    if (topic?.status === "GAP") {
      opened = { topicId: topic.topicId, topicName: topic.name ?? "", annotationId };
    }
  }

  const next = opened ?? stillExploring;
  if (next === exploring) return null;
  const saved = await saveGapExploration(supabase, sessionId, state, { ...state, exploring: next });
  return saved ? opened : null;
}

/**
 * Closes or keeps the Gap being explored after a Thread reply, and counts the
 * Student's first answer to its practice question toward Mastery.
 */
export async function settleGapAfterReply(
  supabase: SupabaseClient,
  input: {
    sessionId: string;
    studentId: string;
    annotationId: string;
    state: GapExploration;
    /** The judgment of the reply, if it was judged. */
    answer: { isAttempt: boolean; correct: boolean } | null;
    goingToFixWork: boolean;
  },
): Promise<void> {
  const { sessionId, studentId, annotationId, state, answer, goingToFixWork } = input;
  const gap = state.exploring;
  if (!gap) return;

  if (gap.annotationId !== annotationId || goingToFixWork) {
    await saveGapExploration(supabase, sessionId, state, { ...state, exploring: null });
    return;
  }
  if (!answer?.isAttempt) return;

  const first = !state.countedTopicIds.includes(gap.topicId);
  if (!first && !answer.correct) return;
  const saved = await saveGapExploration(supabase, sessionId, state, {
    exploring: answer.correct ? null : gap,
    countedTopicIds: first ? [...state.countedTopicIds, gap.topicId] : state.countedTopicIds,
  });
  // Marked as counted before the write, so a failure can't count it twice.
  if (saved && first) {
    await updateMasteryCounts(supabase, studentId, gap.topicId, answer.correct);
  }
}
