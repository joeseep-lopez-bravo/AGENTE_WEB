import type { KnowledgeModule } from "../types.js";

export const ExperienceBased: KnowledgeModule = {
  id: "experience-based",
  title: "Experience-based techniques: error guessing, exploratory, checklist",
  appliesWhen: "Security or input-handling stories, vague or thin criteria, or to add a small number of complementary cases beyond the formal techniques.",
  tokensEstimate: 465,
  content: [
    "ROLE. These techniques complement black-box techniques and can find defects the formal ones miss, but their value depends on the tester's knowledge. NEVER use them as the only basis for a story: the main-flow case and the criteria come first.",
    "WHITE-BOX techniques (statement, branch) need the code structure; a story-level agent has none, so never use them or claim code coverage.",
    "ERROR GUESSING (`error_guessing`). Anticipate likely errors from typical developer mistakes and failures of similar features, by area: input (valid input rejected, missing parameter), output (wrong format or result), logic (missing case, wrong operator), calculation, interface, data. A fault attack goes through a list of such faults, one test each.",
    "EXPLORATORY (`exploratory`). Design, run and evaluate tests at once while learning the object; useful when specifications are thin or time is short. Give a charter (goal, area, time box), not steps. It cannot be listed as covering a criterion.",
    "CHECKLIST-BASED (`checklist_based`). Derive cases from a list of conditions, each a question checkable on its own and none too general. Less repeatable.",
    "USE SPARINGLY, after the formal items exist: add only a few cases where the story shows a plausible risk the techniques missed (empty or whitespace input, repeated submission, special characters, missing permission, expired session), citing the story sentence behind each. Practice (not from the syllabus): about one in five cases at most, with priority from the risk.",
    "LIMITS. They have no measurable coverage items: report no coverage from them. Never invent system behavior; if the expected result is not stated, use an unknown expected result with `missingInformation`.",
    "MISTAKES TO AVOID:",
    "- Replacing partitions, boundaries or the main flow with error guessing.",
    "- Generic cases ('test security') with no link to the story text.",
  ].join("\n"),
  sources: ["4.1", "4.3.3", "4.4.1", "4.4.2", "4.4.3"],
};
