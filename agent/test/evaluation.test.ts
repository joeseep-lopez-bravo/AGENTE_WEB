import { describe, expect, it } from "vitest";
import type { ReviewResponse } from "../src/contract/index.js";
import { CONTRACT_VERSION } from "../src/contract/index.js";
import { summarizeRun, summarizeByExample } from "../src/evaluation/index.js";

const testCase = (id: string, technique: string, expectedResult: string | null) => ({
  id,
  title: id,
  sourceRefs: [{ kind: "acceptance_criterion" as const, id: "AC-1" }],
  technique,
  techniqueRationale: "reason",
  type: "positive" as const,
  priority: "high" as const,
  preconditions: [],
  testData: [],
  steps: ["step"],
  expectedResult,
  missingInformation: expectedResult === null ? ["unknown"] : [],
  assumptionIds: [],
  reviewStatus: "proposed" as const,
});

const completed = (assessment: "ready" | "needs_changes" | "not_testable", cases = 2): ReviewResponse =>
  ({
    status: "completed",
    contractVersion: CONTRACT_VERSION,
    reviewStatus: "proposed",
    assessment,
    findings: [{ id: "F-001" }, { id: "F-002" }],
    questions: [{ id: "Q-001" }],
    assumptions: [],
    testCases: [
      testCase("TC-001", "boundary_value_analysis", "Accepted"),
      testCase("TC-002", "boundary_value_analysis", null),
    ].slice(0, cases),
    coverageGaps: [{}],
    meta: { model: "m", attempts: 2, usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } },
  }) as unknown as ReviewResponse;

describe("summarizeRun", () => {
  it("counts the parts of a completed review", () => {
    expect(summarizeRun("transfer", completed("needs_changes"), 1200)).toEqual({
      example: "transfer",
      status: "completed",
      assessment: "needs_changes",
      findings: 2,
      questions: 1,
      assumptions: 0,
      testCases: 2,
      unknownExpected: 1,
      coverageGaps: 1,
      techniques: { boundary_value_analysis: 2 },
      attempts: 2,
      totalTokens: 15,
      latencyMs: 1200,
    });
  });

  it("records the error code of a failed run", () => {
    const failed: ReviewResponse = {
      status: "failed",
      contractVersion: CONTRACT_VERSION,
      error: { code: "timeout", message: "slow", retryable: true },
    };
    expect(summarizeRun("x", failed, 500)).toMatchObject({ status: "failed", errorCode: "timeout" });
  });

  it("records the reason of a blocked run", () => {
    const blocked: ReviewResponse = {
      status: "blocked",
      contractVersion: CONTRACT_VERSION,
      reason: "credentials_detected",
      requiredValidation: ["Remove them."],
    };
    expect(summarizeRun("x", blocked, 5)).toMatchObject({
      status: "blocked",
      blockedReason: "credentials_detected",
    });
  });
});

describe("summarizeByExample", () => {
  it("reports whether the assessment and the case count are stable across runs", () => {
    const runs = [
      summarizeRun("a", completed("needs_changes", 2), 1000),
      summarizeRun("a", completed("needs_changes", 1), 3000),
      summarizeRun("b", completed("ready"), 2000),
      summarizeRun("b", completed("not_testable"), 2000),
    ];
    const [a, b] = summarizeByExample(runs);
    expect(a).toMatchObject({
      example: "a",
      runs: 2,
      completed: 2,
      assessmentStable: true,
      testCasesMin: 1,
      testCasesMax: 2,
      meanLatencyMs: 2000,
    });
    expect(b).toMatchObject({ example: "b", assessmentStable: false });
  });

  it("counts failures without letting them hide stability", () => {
    const failed: ReviewResponse = {
      status: "failed",
      contractVersion: CONTRACT_VERSION,
      error: { code: "timeout", message: "slow", retryable: true },
    };
    const [a] = summarizeByExample([
      summarizeRun("a", completed("needs_changes"), 1000),
      summarizeRun("a", failed, 60000),
    ]);
    expect(a).toMatchObject({ runs: 2, completed: 1, assessmentStable: true });
  });
});
