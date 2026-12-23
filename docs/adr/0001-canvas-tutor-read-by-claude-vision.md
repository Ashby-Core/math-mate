# Canvas tutor read by Claude vision, anchored to Regions

The chat tutor proved that personalised tutoring works, but it made students type paragraphs to show their reasoning. We are replacing it with a **Canvas**: the **Student** handwrites their **Work** (pen/touch first, with a typed-math fallback for mouse users), the **Problem** is rendered at the top so they can add **Markup**, and the **Tutor** responds only when the Student asks for a **Check**, plus once at **Session** open and once on a **Final Answer**. A Check sends a snapshot of the Work, cropped to where there is ink and tiled if tall, to Claude vision. Strokes are grouped client-side into numbered **Regions**, which are drawn on the snapshot (set-of-marks prompting). The Tutor refers to Regions by number, so each **Annotation** is anchored to real strokes rather than pixel coordinates. Checks run on `claude-sonnet-5-6`.

## Prototype result

A throwaway harness (branch `chore/handwriting-prototype`) ran 20 graded Checks on handwriting entered by mouse, across linear equations, stacked fractions, a word problem with **Markup**, a labeled sketch, a two-equation system and deliberately cramped long multiplication. Every reading, pointer and **Final Answer** read was graded correct, and 19/20 verdicts were. The one wrong verdict came from interpreting the Work, not misreading it: the same snapshot sent twice was diagnosed two different ways. Sonnet 5.6 answered in about 2 s, against 6–13 s for Sonnet 4.6, with the same grades. Cost was about $0.014 per Check.

The prototype also exposed two problems, and they shaped decisions below:
- **Cramped Work collapsed into a single Region**, so a correct diagnosis could only point at "the whole problem".
- **Generated reply options leaked the answer** (e.g. "6 + y = 10, so y = 4") even though the prompt forbade it.

Still untested: real pen and touch input, other students' handwriting, and very small writing. Validate on a tablet before students use it.

## Considered Options

- **Typed step list (MathLive rows):** cheaper and more reliable to judge, but it keeps the typing burden we are trying to remove.
- **Stroke-to-LaTeX recognition service (e.g. MathPix) before Claude:** more precise, but adds a vendor, a per-call cost, and another failure point. This is the fallback (recognised LaTeX *plus* the image) if the vision prototype shows poor accuracy.
- **Live intervention while writing (as Goblins does):** rejected. A model call on every pause is costly, and an unprompted tutor undercuts the Student's ownership of the Work. Checks are Student-initiated.
- **Line-based anchoring:** rejected because Students lay out Work in columns, margins and stacked fractions.
- **A lettered grid instead of Regions:** built as a fallback in the prototype, then dropped because Regions worked.
- **A fixed Region gap:** failed on cramped Work. Instead, the gap scales with the median stroke height, and any Region taller than about two lines is split into rows at horizontal gaps in the ink. A second, zoomed-in pass on a large Region is held in reserve if those two measures fall short.
- **Generated reply options, even with a server-side filter:** rejected after they leaked answers in both prototype rounds. **Quick Replies** are a fixed set.
- **Haiku judges, then Sonnet replies (the chat-era pattern):** rejected for Checks, because reading the image twice doubles the chances to misread. Instead, one Sonnet vision call returns a structured judgment (Regions, verdict, linked **Topic**, suspected **Misconception**), then a text-only call streams the reply from that judgment. State still settles before streaming. The separate judgment call also matters because the prototype's one wrong verdict was an interpretation error.
- **Sonnet 4.6, the chat tutor's model:** just as accurate in the prototype but 3–6× slower.

## Consequences

- **Moving to Sonnet 5.6 needs an Anthropic SDK upgrade** (for refusal fallbacks), and Anthropic's data-retention terms for this model must be checked against district agreements before real student Work is sent (Anthropic is a subcontractor under NY Education Law § 2-d; see ADR 0002).
- **The `intro → gap_check → solve → review` phase machine goes away.** The Problem is visible from the start. A **Gap** is explored inside an Annotation's **Thread** only when a Check links a mistake to a below-threshold Topic (one at a time; only the first practice answer per Gap counts toward **Mastery**). Review is dropped: a confirmed-correct Final Answer completes the Session.
- **Gating the Problem behind a phase no longer exists**, so `responseShape.ts` keeps only the job of keeping the correct answer off the wire.
- **Mastery stays tied to the Final Answer**, which the Tutor reads back for the Student to confirm before judging, so a misread can't corrupt Mastery.
- **The chat tutor is removed, not kept alongside.** Sessions still in progress at cutover are abandoned.
- **Voice, avatars and teacher views are out of scope** for this change.
