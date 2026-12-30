# Math Mate

An AI math tutor that works one-on-one with a **Student** on assignment **Problems**, reading the **Work** they write on a **Canvas** and discussing their reasoning with them, without ever handing over the answer.

## Language

### Learning content

**Problem**:
A single assignment question a **Student** solves, tagged with the **Topics** it exercises.
_Avoid_: Question, exercise

**Topic**:
A unit of math knowledge that **Problems** are tagged with; a **Problem**'s Topics are its prerequisites.
_Avoid_: Skill, concept, standard

### The student's knowledge

**Mastery**:
How reliably a **Student** gets **Problems** on a **Topic** right, as the share of attempts that were correct; a Topic with no attempts is unassessed, not weak.
_Avoid_: Score, proficiency

**Gap**:
A **Topic** on a **Problem** where the **Student**'s **Mastery** is below the threshold, explored only when the Student's **Work** points to it.
_Avoid_: Weak prerequisite, deficiency

**Misconception**:
A specific wrong belief inferred from a mistake in a **Student**'s **Work**.
_Avoid_: Error, mistake (a mistake is the evidence; the Misconception is the cause)

**Weakness**:
A recorded, recurring **Misconception** on a **Topic** for a **Student**, counted each time it recurs.
_Avoid_: Gap (a Gap is about Mastery; a Weakness is about a specific belief)

### Tutoring

**Student**:
The learner working a **Problem** with the **Tutor**.

**Tutor**:
The AI that discusses a **Problem** with one **Student**, reacting to their **Work** and asking about their reasoning instead of giving answers.
_Avoid_: Assistant, chatbot, bot

**Session**:
One **Student**'s attempt at one **Problem** with the **Tutor**, from first look to completion.
_Avoid_: Conversation, chat

**Canvas**:
The handwriting surface where the **Student** writes their **Work** for a **Problem**.
_Avoid_: Whiteboard, scratchpad, workspace

**Work**:
Everything the **Student** writes on the **Canvas** for a **Problem**; it is the primary evidence of their reasoning.
_Avoid_: Answer (the answer is only the end of the Work), submission

**Region**:
A group of nearby strokes in the **Work** that the **Tutor** can point to; the unit an **Annotation** is anchored to, whatever the layout of the Work.
_Avoid_: Line, step, chunk

**Markup**:
The **Student**'s marks on the **Problem** itself (circling what is given, underlining what is asked) that show how they understand it; encouraged, never required.
_Avoid_: Annotation (that is the **Tutor**'s), highlighting

**Annotation**:
A **Tutor** note anchored to a **Region** of the **Student**'s **Work**, produced by a **Check**. It is _resolved_ once every stroke it is anchored to has been erased.
_Avoid_: Comment, feedback, hint

**Thread**:
The short back-and-forth between **Student** and **Tutor** that hangs off one **Annotation**.
_Avoid_: Chat, conversation

**Quick Reply**:
One of a fixed set of replies the **Student** can tap in a **Thread** instead of typing; never generated per **Problem**, so it can never carry part of the answer.
_Avoid_: Chip, suggested reply

**Check**:
A **Student**'s request for the **Tutor** to look at their current **Work**: to verify it, because they are stuck, or to have their **Final Answer** read from it (the `final_answer` intent); apart from opening the **Session** and responding to a **Final Answer**, the Tutor speaks only in response to a Check.
_Avoid_: Submit, help request, hint request

**Final Answer**:
The answer the **Student** identifies at the end of their **Work**, judged only after the **Tutor** reads it back and the Student confirms it; it alone determines whether the **Problem** was solved correctly.
_Avoid_: Submission, solution
