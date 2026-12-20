import type { KnowledgeModule } from "../types.js";

export const NonFunctional: KnowledgeModule = {
  id: "non-functional",
  title: "Non-functional quality characteristics",
  appliesWhen: "The story or criteria mention speed, load, usability, security, compatibility, reliability, accessibility, maintainability or portability.",
  tokensEstimate: 465,
  content: [
    "Functional tests check WHAT the system does; non-functional tests check HOW WELL. Many derive from a functional case plus a constraint (the same action must finish within a time, or work on a platform).",
    "CHARACTERISTICS (ISO 25010): performance efficiency, compatibility, usability, reliability, security, maintainability, portability. Practice (not from the syllabus): check accessibility under usability.",
    "WHEN TO ADD. Only when the story or criteria mention the characteristic, after the positive and negative functional items. Never add a generic 'performance' or 'security' case from a keyword in the title.",
    "TURN A MENTION INTO A TEST CONDITION:",
    "1. Name the characteristic and the function it constrains.",
    "2. Find the measurable criterion in the text: a number with a unit (time, count, size, percentage, browser or device version).",
    "3. If it exists, write a case with that exact limit in the expected result, using the function's main flow as steps; technique `acceptance_criteria_based`.",
    "4. If the text only says 'fast', 'secure', 'easy', 'compatible', do NOT invent a limit: record a coverage gap and ask for the measure.",
    "IDEAS, only when stated in the text:",
    "- Performance: response time or throughput under a stated load.",
    "- Usability: task completion, clear error messages, stated accessibility needs.",
    "- Security: authentication, authorization and input handling named in the story; negative cases for rejected access and invalid input.",
    "- Compatibility: one case per stated browser, device or version.",
    "- Reliability: behavior on failure or recovery as described.",
    "Late discovery of a non-functional defect seriously threatens a project: ask early when a characteristic has no measure.",
    "MISTAKES TO AVOID:",
    "- Inventing thresholds (for example '2 seconds') the story does not give.",
    "- Counting a quality word as a covered criterion without a measurable check.",
  ].join("\n"),
  sources: ["2.2.2", "4.5.3", "5.2.2"],
};
