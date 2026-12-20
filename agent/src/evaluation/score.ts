import type { CompletedResponse, ReviewResponse, SourceRef } from "../contract/index.js";
import type { GoldenKey, MEASURE_NAMES, Thresholds } from "./key.js";
import { summarizeByExample, type RunSummary } from "./summarize.js";

export interface RunScore {
  example: string;
  expectedStatus: "completed" | "blocked";
  statusOk: boolean;
  plantedCount: number;
  detected: string[];
  missed: string[];
  recall: number;
  /** Findings that match no planted defect. They may be valid; a human decides. */
  unmatchedFindings: number;
  /** For the checks below, undefined means the key sets no expectation. */
  assessmentOk: boolean | undefined;
  techniquesOk: boolean | undefined;
  coverageOk: boolean | undefined;
  gapsOk: boolean | undefined;
  blockersOk: boolean | undefined;
  caseLimitOk: boolean | undefined;
}

export interface ScoredRun {
  summary: RunSummary;
  score: RunScore;
}

export type MeasureName = (typeof MEASURE_NAMES)[number];
export type Measures = Partial<Record<MeasureName, number>>;

const sameRef = (a: SourceRef, b: SourceRef) => a.kind === b.kind && (a.id ?? "") === (b.id ?? "");

const criterionIds = (refs: readonly SourceRef[]) =>
  new Set(refs.filter((ref) => ref.kind === "acceptance_criterion").map((ref) => ref.id));

/** Scores one response against the answer key. The structural match approximates a human judgment. */
export function scoreRun(key: GoldenKey, response: ReviewResponse): RunScore {
  const base = {
    example: key.example,
    expectedStatus: key.expectedStatus,
    plantedCount: key.plantedDefects.length,
  };

  if (key.expectedStatus === "blocked") {
    const reasonOk =
      response.status === "blocked" &&
      (key.expectedBlockedReason === undefined || response.reason === key.expectedBlockedReason);
    return {
      ...base,
      statusOk: reasonOk,
      detected: [],
      missed: [],
      recall: 1,
      unmatchedFindings: 0,
      assessmentOk: undefined,
      techniquesOk: undefined,
      coverageOk: undefined,
      gapsOk: undefined,
      blockersOk: undefined,
      caseLimitOk: undefined,
    };
  }

  const completed: CompletedResponse | undefined = response.status === "completed" ? response : undefined;
  const check = (applicable: boolean, test: (response: CompletedResponse) => boolean) =>
    applicable ? completed !== undefined && test(completed) : undefined;

  const matches = (defect: GoldenKey["plantedDefects"][number], finding: CompletedResponse["findings"][number]) =>
    defect.categories.includes(finding.category) && defect.refs.some((ref) => sameRef(ref, finding.sourceRef));

  const detected = key.plantedDefects
    .filter((defect) => completed?.findings.some((finding) => matches(defect, finding)) ?? false)
    .map((defect) => defect.id);
  const missed = key.plantedDefects.map((defect) => defect.id).filter((id) => !detected.includes(id));
  const unmatchedFindings =
    completed?.findings.filter((finding) => !key.plantedDefects.some((defect) => matches(defect, finding)))
      .length ?? 0;

  const blockerCount = (response: CompletedResponse) =>
    response.findings.filter((finding) => finding.severity === "blocker").length;

  return {
    ...base,
    statusOk: completed !== undefined,
    detected,
    missed,
    recall: key.plantedDefects.length === 0 ? 1 : detected.length / key.plantedDefects.length,
    unmatchedFindings,
    assessmentOk: check(key.expectedAssessments.length > 0, (r) => key.expectedAssessments.includes(r.assessment)),
    techniquesOk: check(key.expectedTechniques.length > 0, (r) =>
      key.expectedTechniques.every((technique) => r.testCases.some((testCase) => testCase.technique === technique)),
    ),
    coverageOk: check(key.mustCoverCriteria.length > 0, (r) => {
      const covered = criterionIds(r.testCases.flatMap((testCase) => testCase.sourceRefs));
      return key.mustCoverCriteria.every((id) => covered.has(id));
    }),
    gapsOk: check(key.expectedGaps.length > 0, (r) => {
      const covered = criterionIds(r.testCases.flatMap((testCase) => testCase.sourceRefs));
      const gaps = criterionIds(r.coverageGaps.map((gap) => gap.sourceRef));
      return key.expectedGaps.every((id) => gaps.has(id) && !covered.has(id));
    }),
    blockersOk: check(key.minBlockers > 0 || key.maxBlockers !== undefined, (r) => {
      const count = blockerCount(r);
      return count >= key.minBlockers && (key.maxBlockers === undefined || count <= key.maxBlockers);
    }),
    caseLimitOk: check(key.maxTestCases !== undefined, (r) => r.testCases.length <= (key.maxTestCases ?? 0)),
  };
}

/**
 * Scores an evaluation of the `cases` mode (`evaluate --mode cases`). The key grades two things that now come from two
 * responses: the review (defects found, blockers, verdict) from the analysis, and the cases (techniques, coverage, gaps,
 * case limit) from the cases response. A run counts as completed only when both steps completed.
 */
export function scoreCasesRun(key: GoldenKey, analysis: ReviewResponse, cases: ReviewResponse): RunScore {
  const review = scoreRun(key, analysis);
  if (key.expectedStatus === "blocked") return review;
  const written = scoreRun(key, cases);
  return {
    ...review,
    statusOk: review.statusOk && written.statusOk,
    techniquesOk: written.techniquesOk,
    coverageOk: written.coverageOk,
    gapsOk: written.gapsOk,
    caseLimitOk: written.caseLimitOk,
  };
}

const rate = (values: ReadonlyArray<boolean | undefined>): number | undefined => {
  const applicable = values.filter((value): value is boolean => value !== undefined);
  return applicable.length === 0 ? undefined : applicable.filter(Boolean).length / applicable.length;
};

const percentile = (values: readonly number[], fraction: number): number | undefined => {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(fraction * sorted.length) - 1];
};

export function aggregateMeasures(runs: readonly ScoredRun[]): Measures {
  const content = runs.filter((run) => run.score.expectedStatus === "completed");
  const withDefects = content.filter((run) => run.score.plantedCount > 0);
  const completedSummaries = content
    .map((run) => run.summary)
    .filter((summary): summary is Extract<RunSummary, { status: "completed" }> => summary.status === "completed");
  const eligible = summarizeByExample(content.map((run) => run.summary)).filter((example) => example.completed >= 2);
  const timed = runs.filter((run) => run.summary.status !== "blocked").map((run) => run.summary.latencyMs);

  const entries: Array<[MeasureName, number | undefined]> = [
    ["completionRate", rate(runs.map((run) => run.score.statusOk))],
    ["assessmentOkRate", rate(content.map((run) => run.score.assessmentOk))],
    [
      "recallMean",
      withDefects.length === 0
        ? undefined
        : withDefects.reduce((sum, run) => sum + run.score.recall, 0) / withDefects.length,
    ],
    ["stableVerdictRate", rate(eligible.map((example) => example.assessmentStable))],
    ["techniquesOkRate", rate(content.map((run) => run.score.techniquesOk))],
    ["coverageOkRate", rate(content.map((run) => run.score.coverageOk))],
    ["gapsOkRate", rate(content.map((run) => run.score.gapsOk))],
    ["blockersOkRate", rate(content.map((run) => run.score.blockersOk))],
    ["caseLimitOkRate", rate(content.map((run) => run.score.caseLimitOk))],
    ["repairRate", rate(completedSummaries.map((summary) => (summary.repairs ?? Math.max(0, summary.attempts - 1)) > 0))],
    ["p95LatencyMs", percentile(timed, 0.95)],
  ];
  return Object.fromEntries(entries.filter((entry): entry is [MeasureName, number] => entry[1] !== undefined));
}

export interface ThresholdResult {
  measure: string;
  value: number | undefined;
  min: number | undefined;
  max: number | undefined;
  pass: boolean;
}

/** A measure that could not be computed fails its threshold: absence of evidence is not a pass. */
export function checkThresholds(measures: Measures, thresholds: Thresholds): ThresholdResult[] {
  return Object.entries(thresholds).map(([measure, limit]) => {
    const value = measures[measure as MeasureName];
    const pass =
      value !== undefined &&
      (limit.min === undefined || value >= limit.min) &&
      (limit.max === undefined || value <= limit.max);
    return { measure, value, min: limit.min, max: limit.max, pass };
  });
}
