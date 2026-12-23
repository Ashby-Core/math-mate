// PROTOTYPE — throwaway. Sample problems that invite different Work layouts.
// Plain-text math so it can be drawn straight onto the canvas.

export type PrototypeProblem = {
  id: string;
  text: string;
  correctAnswer: string;
  /** What layout this problem tends to produce: used to tag samples. */
  layoutHint: string;
};

export const PROTOTYPE_PROBLEMS: PrototypeProblem[] = [
  {
    id: "linear",
    text: "Solve for x:  3(x − 4) = 2x + 5",
    correctAnswer: "x = 17",
    layoutHint: "linear, line-by-line",
  },
  {
    id: "fractions",
    text: "Add and simplify:  2/3 + 5/6",
    correctAnswer: "3/2 (or 1 1/2)",
    layoutHint: "stacked fractions, common denominators",
  },
  {
    id: "word",
    text:
      "A phone plan costs $15 a month plus $0.10 per text. Maya's bill was $23.40. How many texts did she send?",
    correctAnswer: "84 texts",
    layoutHint: "Markup on the problem, side calculations",
  },
  {
    id: "long-mult",
    text: "Multiply:  47 × 36",
    correctAnswer: "1692",
    layoutHint: "vertical/column arithmetic",
  },
  {
    id: "system",
    text: "Solve the system:  x + y = 10  and  2x − y = 8",
    correctAnswer: "x = 6, y = 4",
    layoutHint: "two columns / elimination",
  },
  {
    id: "area",
    text:
      "A rectangle's length is 3 more than twice its width. Its perimeter is 36. Find its length and width.",
    correctAnswer: "width 5, length 13",
    layoutHint: "sketch + labels + equation",
  },
];
