import type { ReviewResponse, SourceRef } from "../contract/index.js";

const ref = (source: SourceRef) => (source.id === undefined ? source.kind : `${source.kind} ${source.id}`);
const list = (items: readonly string[]) => items.map((item) => `  - ${item}`).join("\n");

/** Renders a response for a human reviewer. Results are always labelled as proposals. */
export function renderMarkdown(response: ReviewResponse): string {
  if (response.status === "blocked") {
    return [
      `# Blocked: ${response.reason}`,
      "",
      "Nothing was sent to ICA. Required validation:",
      list(response.requiredValidation),
    ].join("\n");
  }
  if (response.status === "failed") {
    return [
      `# Failed: ${response.error.code}`,
      "",
      response.error.message,
      "",
      `Retryable: ${response.error.retryable ? "yes" : "no"}. No review was produced.`,
    ].join("\n");
  }

  const lines: string[] = [
    `# Review: ${response.assessment}`,
    "",
    `Status: ${response.reviewStatus}. Findings and test cases are proposals pending human review.`,
    `Model: ${response.meta.model} (attempts: ${response.meta.attempts})`,
    "",
    "## Findings",
  ];
  if (response.findings.length === 0) lines.push("None.");
  for (const finding of response.findings) {
    lines.push(
      `- **${finding.id}** [${finding.severity} | ${finding.category}] ${ref(finding.sourceRef)}: "${finding.quote}"`,
      `  - ${finding.explanation}`,
    );
    if (finding.question) lines.push(`  - Question: ${finding.question}`);
  }

  lines.push("", "## Questions");
  if (response.questions.length === 0) lines.push("None.");
  for (const question of response.questions) {
    lines.push(`- **${question.id}** (${ref(question.sourceRef)}) ${question.text}`);
  }

  lines.push("", "## Assumptions");
  if (response.assumptions.length === 0) lines.push("None.");
  for (const assumption of response.assumptions) {
    lines.push(`- **${assumption.id}** (${ref(assumption.sourceRef)}) ${assumption.statement}`);
  }

  lines.push("", "## Test cases (proposed)");
  if (response.testCases.length === 0) lines.push("None.");
  for (const testCase of response.testCases) {
    lines.push(
      "",
      `### ${testCase.id}: ${testCase.title}`,
      `- Source: ${testCase.sourceRefs.map(ref).join(", ")}`,
      `- Technique: ${testCase.technique}. ${testCase.techniqueRationale}`,
      `- Type: ${testCase.type} | Priority: ${testCase.priority}`,
      `- Preconditions:\n${list(testCase.preconditions)}`,
      `- Test data:\n${list(testCase.testData)}`,
      "- Steps:",
      ...testCase.steps.map((step, index) => `  ${index + 1}. ${step}`),
      `- Expected: ${testCase.expectedResult ?? "UNKNOWN, see missing information"}`,
    );
    if (testCase.missingInformation.length > 0) {
      lines.push(`- Missing information:\n${list(testCase.missingInformation)}`);
    }
    if (testCase.assumptionIds.length > 0) lines.push(`- Assumptions: ${testCase.assumptionIds.join(", ")}`);
  }

  lines.push("", "## Coverage gaps");
  if (response.coverageGaps.length === 0) lines.push("None reported.");
  for (const gap of response.coverageGaps) lines.push(`- ${ref(gap.sourceRef)}: ${gap.reason}`);

  return lines.join("\n");
}
