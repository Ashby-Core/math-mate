import type Anthropic from "@anthropic-ai/sdk";
import { streamTutorText } from "./replyStream";

const GREETING_INSTRUCTION = `Open the Session: greet the Student and invite them to mark up the printed Problem (circle what is given, underline what is asked) before solving. Say it is optional. Tell them to ask for a Check whenever they want you to look. Do not start solving.`;

/** The one message the Tutor sends unasked when a Session opens. */
export function streamGreeting(
  anthropic: Anthropic,
  { firstName, question }: { firstName: string; question: string },
): AsyncIterable<string> {
  return streamTutorText(
    anthropic,
    GREETING_INSTRUCTION,
    `Student: ${firstName || "(name unknown)"}\n\nProblem: ${question}`,
  );
}
