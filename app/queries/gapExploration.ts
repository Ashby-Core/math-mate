import { SupabaseClient } from "@supabase/supabase-js";

// A Session's Gap state, kept in `tutoring_sessions.gap_exploration`.

/** A Gap, and the Annotation whose Thread asks its practice question. */
export type ExploredGap = { topicId: string; topicName: string; annotationId: string };

export type GapExploration = {
  exploring: ExploredGap | null;
  /** Topics whose first practice answer has been counted toward Mastery. */
  countedTopicIds: string[];
};

/** Null if there is no such Session, or on error. */
export async function getGapExploration(
  supabase: SupabaseClient,
  sessionId: string,
): Promise<GapExploration | null> {
  const { data, error } = await supabase
    .from("tutoring_sessions")
    .select("gap_exploration")
    .eq("id", sessionId)
    .maybeSingle();

  if (error) {
    console.error("Error fetching Gap state:", error.message);
    return null;
  }
  return (data?.gap_exploration as GapExploration | undefined) ?? null;
}

/**
 * Replaces `previous` with `next`. False if the stored state is no longer
 * `previous`, so two requests can't both act on it, or on error.
 */
export async function saveGapExploration(
  supabase: SupabaseClient,
  sessionId: string,
  previous: GapExploration,
  next: GapExploration,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("tutoring_sessions")
    .update({ gap_exploration: next })
    .eq("id", sessionId)
    .eq("gap_exploration", JSON.stringify(previous))
    .select("id");

  if (error || !data) {
    console.error("Error saving Gap state:", error?.message);
    return false;
  }
  return data.length > 0;
}
