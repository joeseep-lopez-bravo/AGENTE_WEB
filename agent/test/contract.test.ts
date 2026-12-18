import { describe, expect, it } from "vitest";
import {
  CONTRACT_VERSION,
  FindingSchema,
  ReviewRequestSchema,
  ReviewResponseSchema,
  TestCaseSchema,
} from "../src/contract/index.js";

const validRequest = {
  title: "Transfer between own accounts",
  story:
    "As a customer, I want to transfer money between my accounts, so that I can manage my funds.",
  acceptanceCriteria: [
    { id: "AC-1", text: "The transfer amount must be greater than 0 and at most the available balance." },
  ],
  language: "en",
  dataAuthorization: { classification: "synthetic" },
};

const validCase = {
  id: "TC-001",
  title: "Transfer the minimum valid amount",
  sourceRefs: [{ kind: "acceptance_criterion", id: "AC-1" }],
  technique: "boundary_value_analysis",
  techniqueRationale: "AC-1 defines a numeric lower bound for the amount.",
  type: "boundary",
  priority: "high",
  preconditions: ["The customer has two accounts and a balance of 100."],
  testData: ["amount = 0.01"],
  steps: ["Open the transfer form", "Enter amount 0.01", "Confirm the transfer"],
  expectedResult: "The transfer is accepted.",
  missingInformation: [],
  assumptionIds: [],
  reviewStatus: "proposed",
};

describe("ReviewRequestSchema", () => {
  it("accepts a synthetic story with acceptance criteria", () => {
    expect(ReviewRequestSchema.safeParse(validRequest).success).toBe(true);
  });

  it("rejects an empty story", () => {
    const result = ReviewRequestSchema.safeParse({ ...validRequest, story: "  " });
    expect(result.success).toBe(false);
  });

  it("requires an authorization reference for authorized data", () => {
    const result = ReviewRequestSchema.safeParse({
      ...validRequest,
      dataAuthorization: { classification: "authorized" },
    });
    expect(result.success).toBe(false);
  });

  it("accepts authorized data that carries an authorization reference", () => {
    const result = ReviewRequestSchema.safeParse({
      ...validRequest,
      dataAuthorization: { classification: "authorized", authorizationRef: "SEC-123" },
    });
    expect(result.success).toBe(true);
  });

  it("rejects duplicated acceptance criterion ids", () => {
    const result = ReviewRequestSchema.safeParse({
      ...validRequest,
      acceptanceCriteria: [
        { id: "AC-1", text: "First" },
        { id: "AC-1", text: "Second" },
      ],
    });
    expect(result.success).toBe(false);
  });
});

describe("FindingSchema", () => {
  const base = {
    id: "F-001",
    severity: "major",
    category: "ambiguity",
    sourceRef: { kind: "acceptance_criterion", id: "AC-1" },
    quote: "at most the available balance",
    explanation: "It is unclear whether pending transactions count toward the balance.",
  };

  it("requires a question for ambiguity findings", () => {
    expect(FindingSchema.safeParse(base).success).toBe(false);
    expect(
      FindingSchema.safeParse({ ...base, question: "Do pending transactions reduce the balance?" })
        .success,
    ).toBe(true);
  });

  it("does not require a question for other categories", () => {
    expect(FindingSchema.safeParse({ ...base, category: "untestable" }).success).toBe(true);
  });
});

describe("TestCaseSchema", () => {
  it("accepts a complete proposed case", () => {
    expect(TestCaseSchema.safeParse(validCase).success).toBe(true);
  });

  it("requires at least one source reference", () => {
    expect(TestCaseSchema.safeParse({ ...validCase, sourceRefs: [] }).success).toBe(false);
  });

  it("rejects a case the agent marks as approved", () => {
    expect(TestCaseSchema.safeParse({ ...validCase, reviewStatus: "approved" }).success).toBe(false);
  });

  it("requires missing information when the expected result is unknown", () => {
    const unknown = { ...validCase, expectedResult: null };
    expect(TestCaseSchema.safeParse(unknown).success).toBe(false);
    expect(
      TestCaseSchema.safeParse({
        ...unknown,
        missingInformation: ["Expected behavior when the amount exceeds the balance"],
      }).success,
    ).toBe(true);
  });

  it("rejects an unknown technique", () => {
    expect(TestCaseSchema.safeParse({ ...validCase, technique: "magic" }).success).toBe(false);
  });
});

describe("ReviewResponseSchema", () => {
  const completed = {
    status: "completed",
    contractVersion: CONTRACT_VERSION,
    reviewStatus: "proposed",
    assessment: "needs_changes",
    findings: [],
    questions: [],
    assumptions: [],
    testCases: [validCase],
    coverageGaps: [],
    meta: { model: "claude-sonnet-5-5", attempts: 1 },
  };

  it("accepts a completed response", () => {
    expect(ReviewResponseSchema.safeParse(completed).success).toBe(true);
  });

  it("rejects the retired assessment value that collided with the blocked status", () => {
    expect(ReviewResponseSchema.safeParse({ ...completed, assessment: "blocked" }).success).toBe(false);
    expect(ReviewResponseSchema.safeParse({ ...completed, assessment: "not_testable" }).success).toBe(true);
  });

  it("requires the number of attempts in the metadata", () => {
    expect(
      ReviewResponseSchema.safeParse({ ...completed, meta: { model: "claude-sonnet-5-5" } }).success,
    ).toBe(false);
    expect(
      ReviewResponseSchema.safeParse({ ...completed, meta: { model: "claude-sonnet-5-5", attempts: 0 } })
        .success,
    ).toBe(false);
  });

  it("rejects a completed response that is not in proposed state", () => {
    expect(ReviewResponseSchema.safeParse({ ...completed, reviewStatus: "approved" }).success).toBe(
      false,
    );
  });

  it("accepts a failed response with an explicit error", () => {
    const failed = {
      status: "failed",
      contractVersion: CONTRACT_VERSION,
      error: { code: "ica_unavailable", message: "ICA did not respond.", retryable: true },
    };
    expect(ReviewResponseSchema.safeParse(failed).success).toBe(true);
  });

  it("accepts a blocked response that lists the required validation", () => {
    const blocked = {
      status: "blocked",
      contractVersion: CONTRACT_VERSION,
      reason: "authorization_missing",
      requiredValidation: ["Confirm with Security/IT that this data may be processed in ICA."],
    };
    expect(ReviewResponseSchema.safeParse(blocked).success).toBe(true);
  });

  it("rejects a test case that references an unknown assumption", () => {
    const dangling = { ...completed, testCases: [{ ...validCase, assumptionIds: ["A-001"] }] };
    expect(ReviewResponseSchema.safeParse(dangling).success).toBe(false);
  });

  it("does not let a failed response carry results", () => {
    const hybrid = {
      status: "failed",
      contractVersion: CONTRACT_VERSION,
      error: { code: "ica_unavailable", message: "x", retryable: true },
      testCases: [validCase],
    };
    expect(ReviewResponseSchema.safeParse(hybrid).success).toBe(false);
  });
});
