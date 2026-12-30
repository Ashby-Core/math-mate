import { SupabaseClient } from "@supabase/supabase-js";
import type { QuickReplyId } from "@/app/tutor/thread";
import type { Annotation } from "./annotations";

// `thread_messages` rows: the back-and-forth hanging off one Annotation.

export type ThreadAuthor = "student" | "tutor";

export type ThreadMessage = { id: string; author: ThreadAuthor; body: string };

/** An Annotation together with its Thread, oldest message first. */
export type AnnotationWithThread = Annotation & { thread: ThreadMessage[] };

/** The messages of the given Annotations' Threads, oldest first, or null on error. */
export async function getThreadMessages(
  supabase: SupabaseClient,
  annotationIds: string[],
): Promise<(ThreadMessage & { annotationId: string })[] | null> {
  const { data, error } = await supabase
    .from("thread_messages")
    .select("id, annotation_id, author, body")
    .in("annotation_id", annotationIds)
    .order("created_at", { ascending: true });

  if (error || !data) {
    console.error("Error fetching thread messages:", error?.message);
    return null;
  }
  return data.map((row) => ({
    id: row.id,
    annotationId: row.annotation_id,
    author: row.author as ThreadAuthor,
    body: row.body,
  }));
}

/** Typed by the Student, written by the Tutor, or the Quick Reply tapped. */
export type ThreadMessageKind = "text" | "tutor" | QuickReplyId;

/** Adds one message to a Thread; returns its id, or null. */
export async function insertThreadMessage(
  supabase: SupabaseClient,
  message: {
    annotationId: string;
    studentId: string;
    author: ThreadAuthor;
    kind: ThreadMessageKind;
    body: string;
  },
): Promise<string | null> {
  const { data, error } = await supabase
    .from("thread_messages")
    .insert({
      annotation_id: message.annotationId,
      student_id: message.studentId,
      author: message.author,
      kind: message.kind,
      body: message.body,
    })
    .select("id")
    .single();

  if (error || !data) {
    console.error("Error inserting thread message:", error?.message);
    return null;
  }
  return data.id;
}
