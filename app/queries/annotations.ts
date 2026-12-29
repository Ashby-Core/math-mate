import { SupabaseClient } from "@supabase/supabase-js";

// `annotations` rows: Tutor notes anchored to items of the Work.

export type Annotation = { id: string; anchoredItemIds: number[]; note: string };

/**
 * The Session's Annotations, oldest first, or null on error. One whose note
 * never finished arriving is left out.
 */
export async function getAnnotations(
  supabase: SupabaseClient,
  sessionId: string,
): Promise<Annotation[] | null> {
  const { data, error } = await supabase
    .from("annotations")
    .select("id, anchored_item_ids, note")
    .eq("session_id", sessionId)
    .order("created_at", { ascending: true });

  if (error || !data) {
    console.error("Error fetching annotations:", error?.message);
    return null;
  }
  return data.flatMap((row) =>
    row.note
      ? [{ id: row.id, anchoredItemIds: row.anchored_item_ids as number[], note: row.note }]
      : [],
  );
}

/** Inserts an Annotation whose note is still to come; returns its id, or null. */
export async function insertAnnotation(
  supabase: SupabaseClient,
  annotation: {
    checkId: string;
    sessionId: string;
    studentId: string;
    anchoredItemIds: number[];
  },
): Promise<string | null> {
  const { data, error } = await supabase
    .from("annotations")
    .insert({
      check_id: annotation.checkId,
      session_id: annotation.sessionId,
      student_id: annotation.studentId,
      anchored_item_ids: annotation.anchoredItemIds,
    })
    .select("id")
    .single();

  if (error || !data) {
    console.error("Error inserting annotation:", error?.message);
    return null;
  }
  return data.id;
}

export async function setAnnotationNote(
  supabase: SupabaseClient,
  annotationId: string,
  note: string,
): Promise<boolean> {
  const { error } = await supabase.from("annotations").update({ note }).eq("id", annotationId);

  if (error) {
    console.error("Error saving annotation note:", error.message);
    return false;
  }
  return true;
}
