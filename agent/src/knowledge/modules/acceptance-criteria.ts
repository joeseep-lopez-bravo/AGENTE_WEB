import type { KnowledgeModule } from "../types.js";

export const AcceptanceCriteria: KnowledgeModule = {
  id: "acceptance-criteria",
  title: "User stories, acceptance criteria and Given/When/Then",
  appliesWhen: "Always: stories and acceptance criteria are the test basis of every call.",
  tokensEstimate: 438,
  content: [
    "STORY ANATOMY. Card ('As a role, I want a goal, so that value'), conversation (how it will be used), confirmation (the acceptance criteria). Good stories are independent, negotiable, valuable, estimable, small, testable.",
    "ACCEPTANCE CRITERIA are the conditions for accepting the story. Treat each as a test condition: they bound the scope and describe positive and negative scenarios.",
    "A GOOD CRITERION is testable (a trigger and an observable outcome), specific (concrete values, limits, messages), one behavior only, unambiguous, inside the story's scope.",
    "FORMATS: scenario-oriented (Given/When/Then) or rule-oriented (bullet list, input -> output table).",
    "GIVEN/WHEN/THEN MAPPING: Given -> `preconditions` and `testData`; When -> `steps` (the triggering action last); Then -> `expectedResult`. One scenario = one case.",
    "SCENARIOS. The main scenario is the sequence of actions when everything goes as expected, with no error: write it first, even when the criteria list only edge or error behavior. Then alternative (valid variations), then negative scenarios (errors, rejected input).",
    "ONE CRITERION, SEVERAL ITEMS. A numeric limit gives partitions and boundaries; several conditions give decision rules; status changes give transitions. Keep the criterion id in every derived item.",
    "ATDD IDEA. Tests are written from the criteria before the code; examples and tests are the same thing. Writing them exposes incompleteness and ambiguity: report those as findings, not as guessed cases.",
    "COVER THE STORY AND NOTHING BEYOND IT: never two cases for the same feature; a criterion that extends the story is a finding.",
    "Practice (not from the syllabus): write expected results as an observable fact ('the page shows X'), never as an intention ('works correctly').",
  ].join("\n"),
  sources: ["2.1.3", "4.5.1", "4.5.2", "4.5.3"],
};
