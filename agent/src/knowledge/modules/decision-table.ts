import type { KnowledgeModule } from "../types.js";

export const DecisionTable: KnowledgeModule = {
  id: "decision-table",
  title: "Decision table testing",
  appliesWhen: "Several conditions together decide the outcome: eligibility, pricing or permission rules, if/and/or/unless combinations, different results for different combinations.",
  tokensEstimate: 444,
  content: [
    "IDEA. A decision table records how combinations of conditions lead to actions. Rows are conditions and actions; each column is one decision rule (a unique combination of condition values and its actions).",
    "NOTATION. Conditions: T (holds), F (does not hold), '-' (irrelevant to the outcome), N/A (infeasible for that rule). Actions: X (must happen), blank (must not happen). Extended-entry tables let a condition take several values (ranges, partitions).",
    "DERIVE from the story/ACs:",
    "1. List the conditions and actions the text states, nothing else.",
    "2. Build the columns: a full table has one per combination of conditions.",
    "3. Remove infeasible combinations; merge columns where a condition does not change the outcome ('-').",
    "4. Each remaining feasible column is one coverage item (kind: decision_rule), cited to its ACs.",
    "COVERAGE = columns exercised / total feasible columns.",
    "MINIMUM CASES. One per feasible column after merging. n independent boolean conditions give 2^n columns before merging; say when merging or a risk-based choice reduced the count. Practice (not from the syllabus): if still too many, keep the main-flow column, each single failing condition and the highest-risk combinations, and report the dropped columns as a coverage gap, never as covered.",
    "A combination with no stated outcome is a gap or contradiction: ask, do not invent a result.",
    "RECORD: technique `decision_table`; techniqueRationale lists the rule's values ('rule 3: member=T, coupon=F'). Rules with the expected action are positive; rejections are negative.",
    "MISTAKES TO AVOID:",
    "- Merging columns without checking the condition truly cannot change the outcome.",
    "- Filling in outcomes for combinations the text does not define.",
    "- Using it for a single input range (that is partitions and boundaries).",
  ].join("\n"),
  sources: ["4.1", "4.2.3"],
};
