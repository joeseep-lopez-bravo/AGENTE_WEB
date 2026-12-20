import type { KnowledgeModule } from "../types.js";

export const StaticReview: KnowledgeModule = {
  id: "static-review",
  title: "Reviewing a test basis: typical defects and testability",
  appliesWhen: "Analysis (static review) of a story or its acceptance criteria before designing cases.",
  tokensEstimate: 488,
  content: [
    "REVIEW the story as a work product: reading it finds defects directly, with no execution. Report anomalies; one is a defect only after you check it against the text.",
    "DEFECT CHECKLIST:",
    "- Ambiguity: a word with two readings or no measure ('fast', 'appropriate', 'valid', 'etc.').",
    "- Omission: an input, role, error path, limit or outcome the behavior needs but the text never states.",
    "- Inconsistency or contradiction: two statements that cannot both hold (in the story, between criteria, or with the title).",
    "- Redundancy: the same rule twice, or two criteria describing one behavior.",
    "- Inaccuracy: a statement that conflicts with another stated fact.",
    "- Missing criterion: behavior in the story text with no criterion, or a criterion adding scope the story does not mention.",
    "- Unstated rule: a limit, order, default or precedence the tester would have to assume.",
    "- No primary intent: the role, goal or value ('As .. I want .. so that ..') is missing or unclear.",
    "TESTABILITY per criterion. It is testable only if all hold:",
    "1. Concrete trigger: a specific action or event starts it.",
    "2. Observable outcome: a visible result, message, state or stored data to compare against.",
    "3. Measurable limits: every threshold, time, size or count is a number with a unit; 'quickly' is not.",
    "4. One behavior only; no 'and/or' hiding two checks.",
    "If any point fails, the criterion is not testable as written: put it in coverage gaps with the reason; do not design a definitive case for the missing part.",
    "WHAT TO ASK. Short, closed questions that unblock a case: the exact limit or value, the exact message or state, what happens on the unstated path, which of two conflicting statements is right. One question per gap; never ask what the text already answers. A story nobody can test is unclear, not valuable, or needs a tester's help: say so.",
    "Practice (not from the syllabus): quote the exact words that triggered each finding and rank findings by how many cases they block.",
  ].join("\n"),
  sources: ["1.4.1", "3.1", "3.1.3", "3.2.2", "4.5.1", "4.5.2"],
};
