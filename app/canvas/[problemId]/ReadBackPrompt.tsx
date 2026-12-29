import { useState, type ReactElement } from "react";
import { Button } from "@/app/components/ui/button";
import { FINAL_ANSWER_REPLIES, readBackQuestion } from "@/app/tutor/constants";
import TypedAnswerForm from "./TypedAnswerForm";

type ReadBackPromptProps = {
  value: string;
  disabled: boolean;
  onConfirm: () => void;
  onTyped: (value: string) => void;
};

type ReadBackPromptOutput = ReactElement;

/** The Tutor's read-back of the Final Answer, with its two Quick Replies. */
export default function ReadBackPrompt({
  value,
  disabled,
  onConfirm,
  onTyped,
}: ReadBackPromptProps): ReadBackPromptOutput {
  const [typing, setTyping] = useState(false);

  return (
    <div className="space-y-2 rounded border border-amber-300 bg-amber-50 p-2">
      <p>{readBackQuestion(value)}</p>
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant="outline" disabled={disabled} onClick={onConfirm}>
          {FINAL_ANSWER_REPLIES.confirm}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          aria-expanded={typing}
          onClick={() => setTyping(true)}
        >
          {FINAL_ANSWER_REPLIES.correct}
        </Button>
      </div>
      {typing && <TypedAnswerForm disabled={disabled} onSubmit={onTyped} />}
    </div>
  );
}
