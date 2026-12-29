import { SupabaseClient } from "@supabase/supabase-js";
import { WRAP_UP_FALLBACK } from "@/app/tutor/constants";

// The Final Answer state on the `tutoring_sessions` row.

/** An answer the Tutor read in the Work, and the Check that read it. */
export type ReadBack = { checkId: string; value: string };

export type FinalAnswerState = {
  /** Awaiting the Student's confirmation, or null. */
  readBack: ReadBack | null;
  judged: boolean;
  /** The Tutor's closing words on a completed Session. */
  wrapUp: string | null;
};

export async function getFinalAnswerState(
  supabase: SupabaseClient,
  sessionId: string,
): Promise<FinalAnswerState | null> {
  const { data, error } = await supabase
    .from("tutoring_sessions")
    .select("final_answer_read_back, final_answer_judged, completion_summary")
    .eq("id", sessionId)
    .maybeSingle();

  if (error || !data) {
    console.error("Error fetching Final Answer state:", error?.message);
    return null;
  }
  return {
    readBack: (data.final_answer_read_back as ReadBack | null) ?? null,
    judged: data.final_answer_judged ?? false,
    wrapUp: data.completion_summary ?? null,
  };
}

/** Replaces the read-back awaiting confirmation on an active Session. */
export async function setReadBack(
  supabase: SupabaseClient,
  sessionId: string,
  readBack: ReadBack | null,
): Promise<boolean> {
  const { error } = await supabase
    .from("tutoring_sessions")
    .update({ final_answer_read_back: readBack, updated_at: new Date().toISOString() })
    .eq("id", sessionId)
    .eq("status", "active");

  if (error) console.error("Error saving the read-back:", error.message);
  return !error;
}

/**
 * Records that the read-back from `checkId` was judged, completing the Session
 * if the answer was correct. True for exactly one caller, false if that
 * read-back is no longer awaiting confirmation, null on error.
 */
export async function settleFinalAnswer(
  supabase: SupabaseClient,
  sessionId: string,
  { checkId, correct }: { checkId: string; correct: boolean },
): Promise<boolean | null> {
  const { data, error } = await supabase
    .from("tutoring_sessions")
    .update({
      final_answer_read_back: null,
      final_answer_judged: true,
      // The phase is what the chat tutor, which shares the row, shows as finished.
      // The wrap-up starts as the fallback, so one is there however the reply goes.
      ...(correct && {
        status: "completed",
        phase: "review",
        completion_summary: WRAP_UP_FALLBACK,
      }),
      updated_at: new Date().toISOString(),
    })
    .eq("id", sessionId)
    .eq("status", "active")
    .eq("final_answer_read_back->>checkId", checkId)
    .select("id");

  if (error || !data) {
    console.error("Error settling the Final Answer:", error?.message);
    return null;
  }
  return data.length > 0;
}

/**
 * Claims the Session's one first-attempt Mastery write, which the chat tutor
 * shares. True for exactly one caller, false if already claimed, null on error.
 */
export async function claimFirstAttempt(
  supabase: SupabaseClient,
  sessionId: string,
): Promise<boolean | null> {
  const { data, error } = await supabase
    .from("tutoring_sessions")
    .update({ solve_attempt_recorded: true })
    .eq("id", sessionId)
    .eq("solve_attempt_recorded", false)
    .select("id");

  if (error || !data) {
    console.error("Error claiming the first attempt:", error?.message);
    return null;
  }
  return data.length > 0;
}
