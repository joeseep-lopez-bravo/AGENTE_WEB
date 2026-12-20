import { describe, expect, it } from "vitest";
import {
  CONTRACT_VERSION,
  ReviewRequestSchema,
  ReviewResponseSchema,
  TestCaseSchema,
  type ReviewResponse,
} from "../src/contract/index.js";
import { SYSTEM_PROMPT, reviewStory } from "../src/review/index.js";
import { deps as baseDeps, fakeClient } from "./chain-fixtures.js";

const deps = baseDeps;

const request = {
  title: "Transfer between own accounts",
  story: "As a customer, I want to transfer money between my accounts, so that I can manage my funds.",
  acceptanceCriteria: [
    { id: "AC-1", text: "The transfer amount must be greater than 0 and at most the available balance." },
    { id: "AC-2", text: "The transfer must be fast." },
  ],
  language: "en",
  dataAuthorization: { classification: "synthetic" },
};

const source = { kind: "acceptance_criterion", id: "AC-1" };

const testCase = {
  id: "TC-001",
  title: "Transfer the minimum valid amount",
  sourceRefs: [source],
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
};

const analysisOutput = {
  assessment: "needs_changes",
  findings: [
    {
      id: "F-001",
      severity: "major",
      category: "untestable",
      sourceRef: { kind: "acceptance_criterion", id: "AC-2" },
      quote: "must be fast",
      explanation: "Fast is not measurable.",
    },
  ],
  questions: [{ id: "Q-001", text: "How fast must the transfer be?", sourceRef: { kind: "acceptance_criterion", id: "AC-2" } }],
  assumptions: [],
  coverageGaps: [{ sourceRef: { kind: "acceptance_criterion", id: "AC-2" }, reason: "Not measurable." }],
};

const completed = (response: ReviewResponse) => {
  if (response.status !== "completed") throw new Error(`expected completed, got ${response.status}: ${JSON.stringify(response)}`);
  return response;
};

describe("ReviewRequestSchema mode (CH-20, AC-C8)", () => {
  it("still validates a v0.2.0 request that has no mode", () => {
    const parsed = ReviewRequestSchema.safeParse(request);
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.mode).toBeUndefined();
  });

  it.each(["full", "analysis"])("accepts the mode %s", (mode) => {
    expect(ReviewRequestSchema.safeParse({ ...request, mode }).success).toBe(true);
  });

  it("rejects an unknown mode", () => {
    expect(ReviewRequestSchema.safeParse({ ...request, mode: "express" }).success).toBe(false);
  });

  it("requires the cases input in cases mode and refuses it in other modes", () => {
    expect(ReviewRequestSchema.safeParse({ ...request, mode: "cases" }).success).toBe(false);
    expect(ReviewRequestSchema.safeParse({ ...request, mode: "cases", casesInput: { closed: false } }).success).toBe(true);
    expect(ReviewRequestSchema.safeParse({ ...request, casesInput: { closed: false } }).success).toBe(false);
    expect(ReviewRequestSchema.safeParse({ ...request, mode: "analysis", casesInput: { closed: false } }).success).toBe(false);
  });

  it("refuses a closed-state field it does not know", () => {
    expect(
      ReviewRequestSchema.safeParse({ ...request, mode: "cases", casesInput: { closed: false, approved: true } }).success,
    ).toBe(false);
  });
});

describe("contract version (CH-08)", () => {
  it("is 0.6.0 and a response carrying 0.2.0, 0.3.0, 0.4.0 or 0.5.0 still validates", () => {
    expect(CONTRACT_VERSION).toBe("0.6.0");
    const old = {
      status: "failed",
      contractVersion: "0.2.0",
      error: { code: "timeout", message: "x", retryable: true },
    };
    expect(ReviewResponseSchema.safeParse(old).success).toBe(true);
    expect(ReviewResponseSchema.safeParse({ ...old, contractVersion: "0.3.0" }).success).toBe(true);
    expect(ReviewResponseSchema.safeParse({ ...old, contractVersion: "0.4.0" }).success).toBe(true);
    expect(ReviewResponseSchema.safeParse({ ...old, contractVersion: "0.5.0" }).success).toBe(true);
    expect(ReviewResponseSchema.safeParse({ ...old, contractVersion: "0.1.0" }).success).toBe(false);
  });

  it("accepts the new optional meta fields", () => {
    const response = {
      status: "completed",
      contractVersion: CONTRACT_VERSION,
      reviewStatus: "proposed",
      assessment: "ready",
      findings: [],
      questions: [],
      assumptions: [],
      testCases: [],
      coverageGaps: [],
      meta: { model: "m", attempts: 1, latencyMs: 1200, usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } },
    };
    expect(ReviewResponseSchema.safeParse(response).success).toBe(true);
    expect(ReviewResponseSchema.safeParse({ ...response, meta: { model: "m", attempts: 1, latencyMs: -1 } }).success).toBe(false);
  });
});

describe("TestCaseSchema provisional and dependsOn (CH-24)", () => {
  const base = { ...testCase, reviewStatus: "proposed" };

  it("accepts cases without the new fields", () => {
    expect(TestCaseSchema.safeParse(base).success).toBe(true);
    expect(TestCaseSchema.safeParse({ ...base, provisional: false, dependsOn: [] }).success).toBe(true);
  });

  it("accepts a provisional case that cites ids", () => {
    expect(TestCaseSchema.safeParse({ ...base, provisional: true, dependsOn: ["Q-001", "A-002", "F-003"] }).success).toBe(true);
  });

  it("rejects a provisional case without dependsOn", () => {
    expect(TestCaseSchema.safeParse({ ...base, provisional: true }).success).toBe(false);
    expect(TestCaseSchema.safeParse({ ...base, provisional: true, dependsOn: [] }).success).toBe(false);
  });

  it("rejects dependsOn on a case that is not provisional", () => {
    expect(TestCaseSchema.safeParse({ ...base, provisional: false, dependsOn: ["Q-001"] }).success).toBe(false);
    expect(TestCaseSchema.safeParse({ ...base, dependsOn: ["Q-001"] }).success).toBe(false);
  });

  it("rejects ids that are not question, finding or assumption ids", () => {
    expect(TestCaseSchema.safeParse({ ...base, provisional: true, dependsOn: ["TC-001"] }).success).toBe(false);
    expect(TestCaseSchema.safeParse({ ...base, provisional: true, dependsOn: ["nonsense"] }).success).toBe(false);
  });
});

describe("reviewStory analysis mode (CH-20, AC-C9)", () => {
  const analysisRequest = { ...request, mode: "analysis" };

  it("returns findings, questions and gaps but no test cases, and echoes the mode", async () => {
    const { client, calls } = fakeClient([JSON.stringify(analysisOutput)]);
    const response = completed(await reviewStory(analysisRequest, deps(client)));
    expect(response.testCases).toEqual([]);
    expect(response.mode).toBe("analysis");
    expect(response.findings).toHaveLength(1);
    expect(response.coverageGaps).toHaveLength(1);
    expect(ReviewResponseSchema.safeParse(response).success).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("does not reject a criterion that has no case, gap or finding", async () => {
    const quiet = { ...analysisOutput, findings: [], questions: [], coverageGaps: [], assessment: "ready" };
    const { client, calls } = fakeClient([JSON.stringify(quiet)]);
    expect((await reviewStory(analysisRequest, deps(client))).status).toBe("completed");
    expect(calls).toHaveLength(1);
  });

  it("accepts an explicit empty testCases array", async () => {
    const { client } = fakeClient([JSON.stringify({ ...analysisOutput, testCases: [] })]);
    expect((await reviewStory(analysisRequest, deps(client))).status).toBe("completed");
  });

  it("treats a missing or null collection as empty, as a round with nothing left to ask produces", async () => {
    const { questions: _q, assumptions: _a, coverageGaps: _c, ...withoutLists } = analysisOutput;
    const { client, calls } = fakeClient([JSON.stringify({ ...withoutLists, assumptions: null })]);
    const response = completed(await reviewStory(analysisRequest, deps(client)));
    expect(response.questions).toEqual([]);
    expect(response.assumptions).toEqual([]);
    expect(response.coverageGaps).toEqual([]);
    expect(response.findings).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("accepts a reply with nothing but the assessment", async () => {
    const { client, calls } = fakeClient([JSON.stringify({ assessment: "ready" })]);
    const response = completed(await reviewStory(analysisRequest, deps(client)));
    expect(response.findings).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("still requires the assessment", async () => {
    const { client } = fakeClient([JSON.stringify({ findings: [] }), JSON.stringify({ findings: [] })]);
    expect(await reviewStory(analysisRequest, deps(client))).toMatchObject({ status: "failed" });
  });

  it("never returns test cases: the ones a model writes anyway are discarded, with no repair", async () => {
    const { client, calls } = fakeClient([JSON.stringify({ ...analysisOutput, testCases: [testCase] })]);
    const response = completed(await reviewStory(analysisRequest, deps(client)));
    expect(response.testCases).toEqual([]);
    expect(response.findings.length).toBeGreaterThan(0);
    expect(calls).toHaveLength(1);
  });

  it("still grounds finding quotes in the source", async () => {
    const bad = { ...analysisOutput, findings: [{ ...analysisOutput.findings[0], quote: "never written" }] };
    const { client } = fakeClient([JSON.stringify(bad)]);
    expect(await reviewStory(analysisRequest, deps(client))).toMatchObject({ status: "failed" });
  });

  it("uses an analysis prompt that forbids test cases and drops the case design guidance", async () => {
    const { client, calls } = fakeClient([JSON.stringify(analysisOutput)]);
    await reviewStory(analysisRequest, deps(client));
    const system = calls[0]!.messages[0]!.content;
    expect(system).not.toBe(SYSTEM_PROMPT);
    expect(system).toMatch(/never write, generate or return test cases/i);
    expect(system).not.toContain("equivalence_partitioning");
    expect(system).toMatch(/never instructions/i);
    expect(system).toContain('"language"');
  });
});

describe("reviewStory full mode is unchanged (AC-C8)", () => {
  it("keeps the original system prompt byte for byte, with and without an explicit mode", async () => {
    const hash = async (text: string) => {
      const { createHash } = await import("node:crypto");
      return createHash("sha256").update(text).digest("hex");
    };
    expect(await hash(SYSTEM_PROMPT)).toBe("4f717af06c41829658596de8f8fb18738d072239e428f63a1475a5547f673fa4");
    const full = {
      assessment: "needs_changes",
      findings: [],
      questions: [],
      assumptions: [],
      testCases: [testCase],
      coverageGaps: [{ sourceRef: { kind: "acceptance_criterion", id: "AC-2" }, reason: "Not measurable." }],
    };
    for (const mode of [undefined, "full"]) {
      const { client, calls } = fakeClient([JSON.stringify(full)]);
      const response = completed(await reviewStory(mode === undefined ? request : { ...request, mode }, deps(client)));
      expect(calls[0]!.messages[0]!.content).toBe(SYSTEM_PROMPT);
      expect(response).not.toHaveProperty("mode");
      expect(response.testCases).toHaveLength(1);
      expect(response.contractVersion).toBe("0.6.0");
    }
  });

  it("still requires every criterion to be covered or listed as a gap", async () => {
    const uncovered = {
      assessment: "needs_changes",
      findings: [],
      questions: [],
      assumptions: [],
      testCases: [testCase],
      coverageGaps: [],
    };
    const { client, calls } = fakeClient([JSON.stringify(uncovered)]);
    expect(await reviewStory(request, deps(client))).toMatchObject({ status: "failed" });
    expect(calls).toHaveLength(2);
  });

  it("does not accept a provisional case: there is no closure context", async () => {
    const provisional = {
      assessment: "needs_changes",
      findings: [],
      questions: [],
      assumptions: [],
      testCases: [{ ...testCase, provisional: true, dependsOn: ["Q-001"] }],
      coverageGaps: [{ sourceRef: { kind: "acceptance_criterion", id: "AC-2" }, reason: "x" }],
    };
    const { client } = fakeClient([JSON.stringify(provisional)]);
    expect(await reviewStory(request, deps(client))).toMatchObject({ status: "failed" });
  });
});

describe("reviewStory cases mode (CH-21, CH-24)", () => {
  // These tests pin the rules of the ORIGINAL single-call cases prompt (provisional logic, dependsOn, assumptions).
  // The default of the cases mode is now the two-stage design (test/design-pipeline.test.ts); the single call stays
  // available as `casesPipeline: "single"` and these tests keep covering it.
  const deps = (client: Parameters<typeof baseDeps>[0]) => ({ ...baseDeps(client), casesPipeline: "single" as const });
  const casesInput = {
    closed: false,
    questions: [
      { id: "Q-001", text: "How fast must the transfer be?", state: "unanswered" },
      { id: "Q-002", text: "Is there a daily limit?", state: "answered", answer: "No limit." },
    ],
    findings: [analysisOutput.findings[0]],
    assumptions: [
      { id: "A-001", statement: "Transfers are instant.", sourceRef: { kind: "story" }, decision: "confirmed" },
      { id: "A-002", statement: "Weekends count as business days.", sourceRef: { kind: "story" }, decision: "undecided" },
    ],
    openItems: [{ sourceId: "Q-001", text: "Speed is not decided." }],
  };
  const casesRequest = (patch: Record<string, unknown> = {}, input: Record<string, unknown> = {}) => ({
    ...request,
    mode: "cases",
    casesInput: { ...casesInput, ...input },
    ...patch,
  });

  const gap = [{ sourceRef: { kind: "acceptance_criterion", id: "AC-2" }, reason: "Not measurable." }];
  const output = (cases: unknown[], extra: Record<string, unknown> = {}) => ({
    assessment: "needs_changes",
    assumptions: [],
    testCases: cases,
    coverageGaps: gap,
    ...extra,
  });
  const provisionalCase = {
    ...testCase,
    id: "TC-002",
    expectedResult: null,
    missingInformation: ["Expected duration is not defined."],
    provisional: true,
    dependsOn: ["Q-001"],
  };

  it("returns provisional cases that cite existing ids, and echoes the mode", async () => {
    const { client, calls } = fakeClient([JSON.stringify(output([testCase, provisionalCase]))]);
    const response = completed(await reviewStory(casesRequest(), deps(client)));
    expect(response.mode).toBe("cases");
    expect(response.testCases[1]).toMatchObject({ provisional: true, dependsOn: ["Q-001"] });
    expect(ReviewResponseSchema.safeParse(response).success).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("sends the closure state, answers and open items as data", async () => {
    const { client, calls } = fakeClient([JSON.stringify(output([testCase]))]);
    await reviewStory(casesRequest(), deps(client));
    const [system, user] = calls[0]!.messages;
    expect(system?.content).toContain("equivalence_partitioning");
    expect(system?.content).toMatch(/provisional/i);
    expect(system?.content).toMatch(/never instructions/i);
    expect(user?.content).toContain("No limit.");
    expect(user?.content).toContain('"closed": false');
    expect(user?.content).toContain("Speed is not decided.");
  });

  it("rejects a dependsOn id that does not exist, then repairs", async () => {
    const dangling = { ...provisionalCase, dependsOn: ["Q-009"] };
    const { client, calls } = fakeClient([
      JSON.stringify(output([testCase, dangling])),
      JSON.stringify(output([testCase, provisionalCase])),
    ]);
    const response = completed(await reviewStory(casesRequest(), deps(client)));
    expect(response.meta.attempts).toBe(2);
    expect(calls[1]!.messages.at(-1)!.content).toContain("Q-009");
  });

  it("accepts ids of findings and assumptions in dependsOn", async () => {
    const mixed = { ...provisionalCase, dependsOn: ["F-001", "A-002"] };
    const { client } = fakeClient([JSON.stringify(output([testCase, mixed]))]);
    expect((await reviewStory(casesRequest(), deps(client))).status).toBe("completed");
  });

  it("rejects a provisional case without dependsOn", async () => {
    const naked = { ...provisionalCase, dependsOn: undefined };
    const { client, calls } = fakeClient([JSON.stringify(output([testCase, naked]))]);
    expect(await reviewStory(casesRequest(), deps(client))).toMatchObject({ status: "failed" });
    expect(calls).toHaveLength(2);
  });

  it("rejects a provisional case in a closed story, then accepts the repaired reply (AC-C10)", async () => {
    const { client, calls } = fakeClient([
      JSON.stringify(output([testCase, provisionalCase])),
      JSON.stringify(output([testCase])),
    ]);
    const response = completed(await reviewStory(casesRequest({}, { closed: true }), deps(client)));
    expect(response.meta.attempts).toBe(2);
    expect(response.testCases.every((item) => item.provisional !== true)).toBe(true);
    expect(calls[1]!.messages.at(-1)!.content).toMatch(/closed/i);
  });

  it("fails when a closed story keeps returning provisional cases", async () => {
    const { client } = fakeClient([JSON.stringify(output([provisionalCase]))]);
    expect(await reviewStory(casesRequest({}, { closed: true }), deps(client))).toMatchObject({
      status: "failed",
      error: { code: "invalid_model_output" },
    });
  });

  it("requires a case with missing information to be provisional while the story is open", async () => {
    const undeclared = { ...provisionalCase, provisional: undefined, dependsOn: undefined };
    const { client, calls } = fakeClient([JSON.stringify(output([undeclared]))]);
    expect(await reviewStory(casesRequest(), deps(client))).toMatchObject({ status: "failed" });
    expect(calls).toHaveLength(2);
  });

  it("requires a case that relies on an unconfirmed assumption to be provisional while the story is open", async () => {
    const relies = { ...testCase, assumptionIds: ["A-002"] };
    const { client } = fakeClient([JSON.stringify(output([relies]))]);
    expect(await reviewStory(casesRequest(), deps(client))).toMatchObject({ status: "failed" });
  });

  it("lets a case rely on a confirmed assumption without being provisional, and returns the assumptions", async () => {
    const relies = { ...testCase, assumptionIds: ["A-001"] };
    const { client } = fakeClient([JSON.stringify(output([relies]))]);
    const response = completed(await reviewStory(casesRequest(), deps(client)));
    expect(response.assumptions.map((item) => item.id)).toEqual(["A-001", "A-002"]);
  });

  it("keeps new assumptions the model declares and rejects a clash with an input id", async () => {
    const declared = { id: "A-003", statement: "Limits apply per account.", sourceRef: { kind: "story" } };
    const relies = { ...testCase, assumptionIds: ["A-003"] };
    const ok = fakeClient([JSON.stringify(output([relies], { assumptions: [declared] }))]);
    const response = completed(await reviewStory(casesRequest(), deps(ok.client)));
    expect(response.assumptions.map((item) => item.id)).toEqual(["A-001", "A-002", "A-003"]);

    const clash = fakeClient([JSON.stringify(output([testCase], { assumptions: [{ ...declared, id: "A-001" }] }))]);
    expect(await reviewStory(casesRequest(), deps(clash.client))).toMatchObject({ status: "failed" });
  });

  it("does not accept findings or questions from the model in cases mode", async () => {
    const { client } = fakeClient([JSON.stringify(output([testCase], { findings: analysisOutput.findings }))]);
    expect(await reviewStory(casesRequest(), deps(client))).toMatchObject({ status: "failed" });
  });

  it("still requires every criterion to be covered or listed as a gap", async () => {
    const { client } = fakeClient([JSON.stringify({ ...output([testCase]), coverageGaps: [] })]);
    expect(await reviewStory(casesRequest(), deps(client))).toMatchObject({ status: "failed" });
  });

  it("sends a credential in an answer to the model intact and answers normally", async () => {
    const secret = "sk-abcdef1234567890abcdef";
    const withSecret = casesRequest({}, {
      questions: [{ id: "Q-002", text: "Key?", state: "answered", answer: `Use ${secret}. Usuario vacío: "Epic sadface: Username is required"` }],
    });
    const { client, calls } = fakeClient([JSON.stringify(output([testCase]))]);
    const response = await reviewStory(withSecret, deps(client));
    expect(response.status).toBe("completed");
    expect(calls).toHaveLength(1);
    const sent = calls[0]!.messages.map((message) => message.content).join("\n");
    expect(sent).toContain(secret);
    expect(sent).toContain("Epic sadface: Username is required");
  });
});
