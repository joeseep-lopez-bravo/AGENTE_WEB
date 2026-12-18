import {
  CONTRACT_VERSION,
  type CompletedResponse,
  type ImproveCompleted,
  type ReviewRequest,
  type TestCase,
  type VerifyCompleted,
} from "@contract";

export function makeRequest(overrides: Partial<ReviewRequest> = {}): ReviewRequest {
  return {
    title: "Checkout discounts",
    story: "As a shopper, I want discounts applied at checkout.",
    acceptanceCriteria: [
      { id: "AC-1", text: "Gold members get 15% off." },
      { id: "AC-2", text: "Silver members get 5% off." },
    ],
    language: "en",
    dataAuthorization: { classification: "synthetic" },
    ...overrides,
  };
}

export function makeTestCase(id: string, overrides: Partial<TestCase> = {}): TestCase {
  return {
    id,
    title: `Case ${id}`,
    sourceRefs: [{ kind: "acceptance_criterion", id: "AC-1" }],
    technique: "equivalence_partitioning",
    techniqueRationale: "Representative valid partition.",
    type: "positive",
    priority: "medium",
    preconditions: ["A gold member exists."],
    testData: ["Order of 100.00"],
    steps: ["Add items.", "Pay."],
    expectedResult: "15% is deducted.",
    missingInformation: [],
    assumptionIds: [],
    reviewStatus: "proposed",
    ...overrides,
  };
}

export function makeCompleted(overrides: Partial<CompletedResponse> = {}): CompletedResponse {
  return {
    status: "completed",
    contractVersion: CONTRACT_VERSION,
    reviewStatus: "proposed",
    assessment: "needs_changes",
    findings: [
      {
        id: "F-001",
        severity: "major",
        category: "ambiguity",
        sourceRef: { kind: "acceptance_criterion", id: "AC-1" },
        quote: "Gold members get 15% off.",
        explanation: "Which orders qualify?",
        question: "Is there a minimum order?",
      },
      {
        id: "F-002",
        severity: "minor",
        category: "incomplete",
        sourceRef: { kind: "story" },
        quote: "discounts applied at checkout",
        explanation: "Rounding is not defined.",
      },
      {
        id: "F-003",
        severity: "blocker",
        category: "inconsistency",
        sourceRef: { kind: "acceptance_criterion", id: "AC-2" },
        quote: "Silver members get 5% off.",
        explanation: "Conflicts with the story.",
      },
    ],
    questions: [
      { id: "Q-001", text: "Is there a minimum order?", sourceRef: { kind: "acceptance_criterion", id: "AC-1" } },
    ],
    assumptions: [
      { id: "A-001", statement: "Discounts are rounded to cents.", sourceRef: { kind: "story" } },
    ],
    testCases: [
      makeTestCase("TC-001"),
      makeTestCase("TC-002", { priority: "high", type: "negative", assumptionIds: ["A-001"] }),
      makeTestCase("TC-003", {
        sourceRefs: [{ kind: "acceptance_criterion", id: "AC-1" }, { kind: "story" }],
        priority: "low",
      }),
    ],
    coverageGaps: [
      { sourceRef: { kind: "acceptance_criterion", id: "AC-2" }, reason: "Contradiction unresolved." },
    ],
    meta: { model: "test-model", attempts: 1 },
    ...overrides,
  };
}

/** An `analysis` response: the same findings, questions and assumptions as `makeCompleted`, with no test cases. */
export function makeAnalysis(overrides: Partial<CompletedResponse> = {}): CompletedResponse {
  return makeCompleted({ mode: "analysis", testCases: [], ...overrides });
}

/** An `improve` response for the default request: it applies the answer to Q-001 and leaves nothing open. */
export function makeImproved(overrides: Partial<ImproveCompleted> = {}): ImproveCompleted {
  return {
    status: "completed",
    contractVersion: CONTRACT_VERSION,
    reviewStatus: "proposed",
    title: "Checkout discounts",
    story: "As a shopper, I want discounts applied at checkout, with no minimum order.",
    acceptanceCriteria: [
      { id: "AC-1", text: "Gold members get 15% off, with no minimum order." },
      { id: "AC-2", text: "Silver members get 5% off." },
    ],
    changes: [
      {
        kind: "answer",
        sourceId: "Q-001",
        targetRef: "AC-1",
        before: "Gold members get 15% off.",
        after: "Gold members get 15% off, with no minimum order.",
        reason: "Applies the answer: there is no minimum order.",
      },
    ],
    openItems: [],
    meta: { model: "test-model", attempts: 1 },
    ...overrides,
  };
}

/** A `verify` response. By default F-001 is resolved and nothing else is judged. */
export function makeVerify(overrides: Partial<VerifyCompleted> = {}): VerifyCompleted {
  return {
    status: "completed",
    contractVersion: CONTRACT_VERSION,
    reviewStatus: "proposed",
    verdicts: [{ findingId: "F-001", status: "resolved", quote: "with no minimum order" }],
    newProblems: [],
    meta: { model: "test-model", attempts: 1 },
    ...overrides,
  };
}
