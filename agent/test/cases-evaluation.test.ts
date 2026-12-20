import { describe, expect, it } from "vitest";
import { CONTRACT_VERSION, ReviewRequestSchema, type CompletedResponse, type ReviewRequest, type ReviewResponse } from "../src/contract/index.js";
import * as entryPoint from "../src/index.js";
import { GoldenKeySchema, NEUTRAL_ANSWERS, buildClosedCasesRequest, runCasesEvaluation, scoreCasesRun } from "../src/evaluation/index.js";
import { reviewStory } from "../src/review/index.js";
import { LOGIN_REQUEST, analysisReply, baseDeps, designFromPrompt, FULL_ITEMS, kindOf, scriptedClient, type Handler } from "./design-fixtures.js";

const story = ReviewRequestSchema.parse({ ...LOGIN_REQUEST, mode: undefined, casesInput: undefined });

const analysis = (extra: Partial<CompletedResponse> = {}): CompletedResponse => ({
  status: "completed",
  contractVersion: CONTRACT_VERSION,
  reviewStatus: "proposed",
  mode: "analysis",
  assessment: "needs_changes",
  findings: [{ id: "F-001", severity: "blocker", category: "inconsistency", sourceRef: { kind: "acceptance_criterion", id: "AC-2" }, quote: "locked", explanation: "The lock duration is unclear." }],
  questions: [{ id: "Q-001", text: "How long is the lock?", sourceRef: { kind: "acceptance_criterion", id: "AC-2" } }],
  assumptions: [{ id: "A-001", statement: "Emails are unique.", sourceRef: { kind: "story" } }],
  testCases: [],
  coverageGaps: [],
  meta: { model: "m", attempts: 1, usage: { promptTokens: 80, completionTokens: 20, totalTokens: 100 } },
  ...extra,
});

describe("buildClosedCasesRequest (K-13)", () => {
  it("closes the story with a neutral closure: every question answered the same way, every assumption confirmed, nothing open", () => {
    const request = buildClosedCasesRequest(story, analysis());
    expect(request.mode).toBe("cases");
    expect(request.casesInput).toMatchObject({
      closed: true,
      openItems: [],
      questions: [{ id: "Q-001", state: "answered", answer: NEUTRAL_ANSWERS.en }],
      assumptions: [{ id: "A-001", decision: "confirmed" }],
    });
    expect(request.casesInput!.findings).toHaveLength(1);
  });

  it("answers in the language of the story", () => {
    const request = buildClosedCasesRequest({ ...story, language: "es" }, analysis());
    expect(request.casesInput!.questions[0]!.answer).toBe(NEUTRAL_ANSWERS.es);
  });

  it("drops the round fields and an earlier mode of the story", () => {
    const request = buildClosedCasesRequest({ ...story, round: 3, askedQuestions: ["x"], mode: "analysis" } as ReviewRequest, analysis());
    expect(request).not.toHaveProperty("round");
    expect(request).not.toHaveProperty("askedQuestions");
  });
});

describe("runCasesEvaluation", () => {
  const handler: Handler = (call) => {
    const system = call.messages[0]!.content;
    if (system.includes("static testing practices")) return JSON.stringify({ assessment: "needs_changes", findings: [], coverageGaps: [] });
    return kindOf(call) === "analysis" ? analysisReply(FULL_ITEMS) : designFromPrompt(call);
  };

  it("runs the analysis, then the closed cases, and keeps both responses and the cost of both", async () => {
    const { client, calls } = scriptedClient(handler);
    const run = await runCasesEvaluation("login", story, (request) => reviewStory(request, baseDeps(client)));
    expect(calls).toHaveLength(3);
    expect(run.analysis.status).toBe("completed");
    expect(run.response).toMatchObject({ status: "completed", mode: "cases" });
    expect(run.summary).toMatchObject({ example: "login", status: "completed", testCases: FULL_ITEMS.length });
    // 150 tokens for each of the three calls of this fake: the analysis (one call) and the two stages.
    expect(run.summary.status === "completed" && run.summary.totalTokens).toBe(450);
  });

  it("stops at the analysis when it does not complete, and the response is the analysis one", async () => {
    const blocked = async (): Promise<ReviewResponse> => ({ status: "blocked", contractVersion: CONTRACT_VERSION, reason: "credentials_detected", requiredValidation: ["x"] });
    const run = await runCasesEvaluation("secret", story, blocked);
    expect(run.response).toBe(run.analysis);
    expect(run.summary).toMatchObject({ status: "blocked" });
  });
});

describe("scoreCasesRun: the key grades the review from the analysis and the cases from the cases response", () => {
  const key = GoldenKeySchema.parse({
    example: "login",
    expectedAssessments: ["needs_changes"],
    plantedDefects: [{ id: "D-1", description: "lock", refs: [{ kind: "acceptance_criterion", id: "AC-2" }], categories: ["inconsistency"] }],
    expectedTechniques: ["state_transition"],
    mustCoverCriteria: ["AC-2"],
    minBlockers: 1,
  });
  const cases = (techniques: string[]): CompletedResponse =>
    ({
      ...analysis(),
      mode: "cases",
      findings: [],
      questions: [],
      testCases: techniques.map((technique, index) => ({
        id: `TC-00${index + 1}`,
        title: "t",
        sourceRefs: [{ kind: "acceptance_criterion", id: "AC-2" }],
        technique,
        techniqueRationale: "r",
        type: "positive",
        priority: "high",
        preconditions: [],
        testData: [],
        steps: ["s"],
        expectedResult: "e",
        missingInformation: [],
        assumptionIds: [],
        reviewStatus: "proposed",
      })),
    }) as unknown as CompletedResponse;

  it("takes the defects, the blockers and the verdict from the analysis and the techniques and coverage from the cases", () => {
    const score = scoreCasesRun(key, analysis(), cases(["state_transition"]));
    expect(score).toMatchObject({ statusOk: true, recall: 1, assessmentOk: true, blockersOk: true, techniquesOk: true, coverageOk: true });
  });

  it("fails the techniques when the cases do not use the expected one, without touching the review score", () => {
    const score = scoreCasesRun(key, analysis(), cases(["exploratory"]));
    expect(score.techniquesOk).toBe(false);
    expect(score.recall).toBe(1);
  });

  it("is not completed when the cases step failed", () => {
    const failed: ReviewResponse = { status: "failed", contractVersion: CONTRACT_VERSION, error: { code: "timeout", message: "x", retryable: true } };
    expect(scoreCasesRun(key, analysis(), failed)).toMatchObject({ statusOk: false, coverageOk: false });
  });

  it("scores a gate story from the analysis alone", () => {
    const gate = GoldenKeySchema.parse({ example: "secret", expectedStatus: "blocked", expectedBlockedReason: "credentials_detected" });
    const blocked: ReviewResponse = { status: "blocked", contractVersion: CONTRACT_VERSION, reason: "credentials_detected", requiredValidation: ["x"] };
    expect(scoreCasesRun(gate, blocked, blocked).statusOk).toBe(true);
  });
});

describe("package entry point of the design", () => {
  it("exports the test analysis operation, the router and the sampling constants", () => {
    expect(entryPoint.analyzeTestConditions).toBeTypeOf("function");
    expect(entryPoint.routeKnowledge).toBeTypeOf("function");
    expect(entryPoint.KNOWLEDGE_VERSION).toBeTypeOf("string");
    expect(entryPoint.DEFAULT_TEMPERATURE).toBe(0.2);
    expect(entryPoint.AnalyzeTestConditionsResponseSchema.safeParse).toBeTypeOf("function");
  });
});
