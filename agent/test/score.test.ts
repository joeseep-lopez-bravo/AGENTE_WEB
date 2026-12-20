import { describe, expect, it } from "vitest";
import type { ReviewResponse } from "../src/contract/index.js";
import { CONTRACT_VERSION } from "../src/contract/index.js";
import {
  GoldenKeySchema,
  aggregateMeasures,
  checkThresholds,
  repairsOf,
  scoreRun,
  summarizeRun,
} from "../src/evaluation/index.js";

const ref = (id?: string) => (id ? { kind: "acceptance_criterion", id } : { kind: "story" });
const finding = (id: string, category: string, sourceRef: object, severity = "major") => ({
  id,
  severity,
  category,
  sourceRef,
  quote: "q",
  explanation: "e",
});
const tcase = (id: string, technique: string, ...criteria: string[]) => ({
  id,
  technique,
  sourceRefs: criteria.map((criterion) => ref(criterion)),
  expectedResult: "ok",
});

interface Parts {
  assessment?: string;
  findings?: object[];
  testCases?: object[];
  coverageGaps?: object[];
  attempts?: number;
  repairs?: number;
  /** More of `meta`, for example the coverage summary of the two-stage design. */
  meta?: object;
}

const completed = (parts: Parts = {}): ReviewResponse =>
  ({
    status: "completed",
    contractVersion: CONTRACT_VERSION,
    reviewStatus: "proposed",
    assessment: parts.assessment ?? "needs_changes",
    findings: parts.findings ?? [],
    questions: [],
    assumptions: [],
    testCases: parts.testCases ?? [],
    coverageGaps: parts.coverageGaps ?? [],
    meta: { model: "m", attempts: parts.attempts ?? 1, ...(parts.repairs === undefined ? {} : { repairs: parts.repairs }), ...parts.meta },
  }) as unknown as ReviewResponse;

const blocked = (reason = "credentials_detected"): ReviewResponse =>
  ({
    status: "blocked",
    contractVersion: CONTRACT_VERSION,
    reason,
    requiredValidation: ["x"],
  }) as unknown as ReviewResponse;

const failed: ReviewResponse = {
  status: "failed",
  contractVersion: CONTRACT_VERSION,
  error: { code: "timeout", message: "slow", retryable: true },
};

const key = (over: Record<string, unknown> = {}) =>
  GoldenKeySchema.parse({
    example: "x",
    expectedAssessments: ["needs_changes"],
    plantedDefects: [
      { id: "D-1", description: "vague", refs: [ref("AC-1")], categories: ["ambiguity", "untestable"] },
      { id: "D-2", description: "missing", refs: [ref("AC-2"), ref()], categories: ["missing_rule"] },
    ],
    ...over,
  });

describe("GoldenKeySchema", () => {
  it("rejects an unknown category and a completed key without assessments", () => {
    const bad = { example: "x", expectedAssessments: ["ready"], plantedDefects: [{ id: "D", description: "d", refs: [ref()], categories: ["nope"] }] };
    expect(GoldenKeySchema.safeParse(bad).success).toBe(false);
    expect(GoldenKeySchema.safeParse({ example: "x" }).success).toBe(false);
  });

  it("requires a reason for a blocked key", () => {
    expect(GoldenKeySchema.safeParse({ example: "x", expectedStatus: "blocked" }).success).toBe(false);
    expect(
      GoldenKeySchema.safeParse({ example: "x", expectedStatus: "blocked", expectedBlockedReason: "credentials_detected" })
        .success,
    ).toBe(true);
  });
});

describe("scoreRun: defects", () => {
  it("detects a planted defect by criterion and accepted category, and counts the rest as unmatched", () => {
    const score = scoreRun(
      key(),
      completed({
        findings: [finding("F-001", "untestable", ref("AC-1")), finding("F-002", "incomplete", ref("AC-9"))],
      }),
    );
    expect(score.detected).toEqual(["D-1"]);
    expect(score.missed).toEqual(["D-2"]);
    expect(score.recall).toBe(0.5);
    expect(score.unmatchedFindings).toBe(1);
  });

  it("does not match a finding with the right criterion but a category the key does not accept", () => {
    const score = scoreRun(key(), completed({ findings: [finding("F-001", "inconsistency", ref("AC-1"))] }));
    expect(score.detected).toEqual([]);
  });

  it("matches any of the listed references", () => {
    const score = scoreRun(key(), completed({ findings: [finding("F-001", "missing_rule", ref())] }));
    expect(score.detected).toEqual(["D-2"]);
  });

  it("reports full recall when nothing was planted", () => {
    expect(scoreRun(key({ plantedDefects: [] }), completed()).recall).toBe(1);
  });
});

describe("scoreRun: expectations", () => {
  it("checks assessment, techniques, coverage and gaps", () => {
    const good = completed({
      assessment: "needs_changes",
      testCases: [tcase("TC-001", "decision_table", "AC-1")],
      coverageGaps: [{ sourceRef: ref("AC-2"), reason: "r" }],
    });
    const expectations = {
      expectedTechniques: ["decision_table"],
      mustCoverCriteria: ["AC-1"],
      expectedGaps: ["AC-2"],
    };
    expect(scoreRun(key(expectations), good)).toMatchObject({
      statusOk: true,
      assessmentOk: true,
      techniquesOk: true,
      coverageOk: true,
      gapsOk: true,
    });

    const bad = completed({
      assessment: "ready",
      testCases: [tcase("TC-001", "boundary_value_analysis", "AC-2")],
      coverageGaps: [],
    });
    expect(scoreRun(key(expectations), bad)).toMatchObject({
      assessmentOk: false,
      techniquesOk: false,
      coverageOk: false,
      gapsOk: false,
    });
  });

  it("fails an expected gap that also has a test case", () => {
    const response = completed({
      testCases: [tcase("TC-001", "decision_table", "AC-2")],
      coverageGaps: [{ sourceRef: ref("AC-2"), reason: "r" }],
    });
    expect(scoreRun(key({ expectedGaps: ["AC-2"] }), response).gapsOk).toBe(false);
  });

  it("applies blocker and case limits", () => {
    const response = completed({
      findings: [finding("F-001", "inconsistency", ref("AC-1"), "blocker")],
      testCases: [tcase("TC-001", "decision_table", "AC-1"), tcase("TC-002", "decision_table", "AC-1")],
    });
    expect(scoreRun(key({ minBlockers: 1 }), response).blockersOk).toBe(true);
    expect(scoreRun(key({ minBlockers: 2 }), response).blockersOk).toBe(false);
    expect(scoreRun(key({ maxBlockers: 0 }), response).blockersOk).toBe(false);
    expect(scoreRun(key({ maxTestCases: 2 }), response).caseLimitOk).toBe(true);
    expect(scoreRun(key({ maxTestCases: 1 }), response).caseLimitOk).toBe(false);
  });
});

describe("scoreRun: status", () => {
  const blockedKey = GoldenKeySchema.parse({
    example: "x",
    expectedStatus: "blocked",
    expectedBlockedReason: "credentials_detected",
  });

  it("accepts the expected gate refusal and rejects anything else", () => {
    expect(scoreRun(blockedKey, blocked("credentials_detected")).statusOk).toBe(true);
    expect(scoreRun(blockedKey, blocked("authorization_missing")).statusOk).toBe(false);
    expect(scoreRun(blockedKey, completed()).statusOk).toBe(false);
  });

  it("scores a failed run as a miss on everything that has an expectation", () => {
    expect(scoreRun(key({ mustCoverCriteria: ["AC-1"] }), failed)).toMatchObject({
      statusOk: false,
      assessmentOk: false,
      recall: 0,
      coverageOk: false,
      techniquesOk: undefined,
    });
  });
});

describe("aggregateMeasures and checkThresholds", () => {
  const run = (response: ReviewResponse, latencyMs: number, example = "x") => ({
    summary: summarizeRun(example, response, latencyMs),
    score: scoreRun(key({ example }), response),
  });

  it("computes the automatic measures", () => {
    const hit = completed({ findings: [finding("F-001", "untestable", ref("AC-1")), finding("F-002", "missing_rule", ref("AC-2"))] });
    const miss = completed({ attempts: 2 });
    const measures = aggregateMeasures([run(hit, 1000), run(miss, 3000), run(failed, 60000)]);

    expect(measures.completionRate).toBeCloseTo(2 / 3);
    expect(measures.recallMean).toBeCloseTo((1 + 0 + 0) / 3);
    expect(measures.repairRate).toBeCloseTo(1 / 2);
    expect(measures.p95LatencyMs).toBe(60000);
  });

  it("counts a repair only when one happened: the two stages of the design are two attempts and no repair", () => {
    const stages = completed({ attempts: 2, repairs: 0 });
    const repaired = completed({ attempts: 3, repairs: 1 });
    expect(aggregateMeasures([run(stages, 1), run(stages, 1)]).repairRate).toBe(0);
    expect(aggregateMeasures([run(stages, 1), run(repaired, 1)]).repairRate).toBe(1 / 2);
    // The old modes have no `repairs`: every attempt after the first is a repair, as it always was.
    expect(aggregateMeasures([run(completed({ attempts: 1 }), 1), run(completed({ attempts: 2 }), 1)]).repairRate).toBe(1 / 2);
  });

  it("derives the repairs of a two-stage record made before the field existed, and says it did", () => {
    const withCoverage = (attempts: number) => completed({ attempts, meta: { coverage: { items: 1, covered: 1, mainFlowCovered: true, status: "complete" } } });
    const summaryOf = (response: ReviewResponse) => summarizeRun("x", response, 1) as Extract<ReturnType<typeof summarizeRun>, { status: "completed" }>;
    const twoStage = withCoverage(2);
    expect(repairsOf(summaryOf(twoStage), twoStage)).toEqual({ repairs: 0, derived: true });
    const repaired = withCoverage(3);
    expect(repairsOf(summaryOf(repaired), repaired)).toEqual({ repairs: 1, derived: true });
    const single = completed({ attempts: 2 });
    expect(repairsOf(summaryOf(single), single)).toEqual({ repairs: 1, derived: false });
    const recorded = completed({ attempts: 4, repairs: 2 });
    expect(repairsOf(summaryOf(recorded), recorded)).toEqual({ repairs: 2, derived: false });
  });

  it("reports stability only for examples with repeated completed runs", () => {
    const a = completed({ assessment: "needs_changes" });
    const b = completed({ assessment: "ready" });
    const measures = aggregateMeasures([run(a, 1, "s1"), run(a, 1, "s1"), run(a, 1, "s2"), run(b, 1, "s2")]);
    expect(measures.stableVerdictRate).toBe(0.5);
  });

  it("passes and fails each threshold with min and max semantics", () => {
    const measures = { completionRate: 0.9, p95LatencyMs: 80000, recallMean: 0.5 };
    const results = checkThresholds(measures, {
      completionRate: { min: 0.95 },
      p95LatencyMs: { max: 90000 },
      recallMean: { min: 0.4, max: 0.6 },
    });
    expect(results.map((result) => [result.measure, result.pass])).toEqual([
      ["completionRate", false],
      ["p95LatencyMs", true],
      ["recallMean", true],
    ]);
  });
});
