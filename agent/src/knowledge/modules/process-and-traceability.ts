import type { KnowledgeModule } from "../types.js";

export const ProcessAndTraceability: KnowledgeModule = {
  id: "process-and-traceability",
  title: "Test process, coverage items and traceability",
  appliesWhen: "Always: every analysis or case-design call follows this process.",
  tokensEstimate: 534,
  content: [
    "PROCESS. Work in this order: test analysis (what to test) -> test conditions -> coverage items -> test design (how to test) -> one test case per coverage item.",
    "1. Test basis = the story plus its acceptance criteria (AC-n): the only source of expected behavior.",
    "2. Test condition = a testable aspect of the basis (criterion, rule, risk). Coverage item = the element a technique counts (partition, boundary value, decision rule, transition, scenario).",
    "3. PRIMARY INTENT: name the one outcome the story's role wants. It ALWAYS yields exactly one main-flow (positive) case, even if the criteria only describe errors or edge cases. A login story always gets a successful-login case.",
    "4. Every AC yields at least one item; one AC may yield several (a numeric range gives partitions and boundaries). Cover the whole story and nothing beyond it.",
    "5. Pick the technique per condition (see technique modules): `technique` names it, `techniqueRationale` says why.",
    "6. DESIGN: exactly one case per coverage item; no case without an item, no item without a case. Each case cites its source in `sourceRefs` (story or AC-n), so case -> item -> condition -> basis is traceable both ways.",
    "7. COVERAGE is counted per item: items exercised by at least one case / total items identified; never by number of cases. Never claim complete or exhaustive coverage: tests show the presence of defects, not their absence, and exhaustive testing is impossible. State coverage only relative to the items identified.",
    "8. NEVER INVENT limits, roles, messages, states or outcomes. If the input does not define what a case needs, record a coverage gap or a question and use an unknown expected result with `missingInformation`.",
    "9. Risk sets priority and depth (see risk-based-prioritization); priority orders execution and never removes an item.",
    "10. STOP when every identified item has its case. Cases adding no new item are redundancy; never add cases for variety or to reach a count.",
    "Practice (not from the syllabus): emit items in canonical order (source order: story, AC-1..n; within one source: main flow, alternatives, negatives) so repeated runs give the same list.",
  ].join("\n"),
  sources: ["1.1.1", "1.3", "1.4.1", "1.4.3", "1.4.4", "4.1", "4.5.3", "5.1.5", "5.2.3"],
};
