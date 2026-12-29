import { useState, type FormEvent, type ReactElement } from "react";
import { Button } from "@/app/components/ui/button";
import { MAX_THREAD_TEXT_CHARS, QUICK_REPLIES } from "@/app/tutor/constants";
import type { StudentReply } from "@/app/tutor/thread";

type ReplyControlsProps = {
  disabled: boolean;
  onReply: (reply: StudentReply) => Promise<boolean>;
};

type ReplyControlsOutput = ReactElement;

/** The fixed Quick Replies, and a box for a short reply of the Student's own. */
export default function ReplyControls({
  disabled,
  onReply,
}: ReplyControlsProps): ReplyControlsOutput {
  const [draft, setDraft] = useState("");

  async function send(event: FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || disabled) return;
    // A reply that wasn't stored stays in the box to send again.
    if (await onReply({ text })) setDraft("");
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1">
        {QUICK_REPLIES.map(({ id, label }) => (
          <Button
            key={id}
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => void onReply({ quickReplyId: id })}
          >
            {label}
          </Button>
        ))}
      </div>
      <form className="flex gap-1" onSubmit={send}>
        <input
          aria-label="Your reply"
          placeholder="Type a short reply"
          className="min-w-0 flex-1 rounded border border-gray-300 bg-white px-2 text-sm"
          maxLength={MAX_THREAD_TEXT_CHARS}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <Button type="submit" size="sm" disabled={disabled || !draft.trim()}>
          Send
        </Button>
      </form>
    </div>
  );
}
