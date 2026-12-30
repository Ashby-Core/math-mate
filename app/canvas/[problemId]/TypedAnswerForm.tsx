import { useState, type FormEvent, type ReactElement } from "react";
import { Button } from "@/app/components/ui/button";
import { MAX_FINAL_ANSWER_CHARS } from "@/app/tutor/constants";

type TypedAnswerFormProps = {
  disabled: boolean;
  onSubmit: (value: string) => void;
};

type TypedAnswerFormOutput = ReactElement;

/** Where the Student types their Final Answer when it was misread. */
export default function TypedAnswerForm({
  disabled,
  onSubmit,
}: TypedAnswerFormProps): TypedAnswerFormOutput {
  const [draft, setDraft] = useState("");

  function send(event: FormEvent) {
    event.preventDefault();
    const value = draft.trim();
    if (value && !disabled) onSubmit(value);
  }

  return (
    <form className="flex gap-1" onSubmit={send}>
      <input
        aria-label="Your final answer"
        placeholder="Type your final answer"
        className="min-w-0 flex-1 rounded border border-gray-300 bg-white px-2 text-sm"
        maxLength={MAX_FINAL_ANSWER_CHARS}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        autoFocus
      />
      <Button type="submit" size="sm" disabled={disabled || !draft.trim()}>
        Send
      </Button>
    </form>
  );
}
