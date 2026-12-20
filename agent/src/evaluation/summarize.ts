import type { ReviewResponse } from "../contract/index.js";

interface RunBase {
  example: string;
  latencyMs: number;
}

export type RunSummary = RunBase &
  (
    | {
        status: "completed";
        assessment: string;
        findings: number;
        questions: number;
        assumptions: number;
        testCases: number;
        unknownExpected: number;
        coverageGaps: number;
        techniques: Record<string, number>;
        attempts: number;
        /** Calls made only to fix a reply (see `ResponseMeta.repairs`). Absent in records made before it existed. */
        repairs?: number;
        totalTokens: number | undefined;
      }
    | { status: "failed"; errorCode: string }
    | { status: "blocked"; blockedReason: string }
  );

export interface ExampleSummary {
  example: string;
  runs: number;
  completed: number;
  assessments: string[];
  assessmentStable: boolean;
  testCasesMin: number | undefined;
  testCasesMax: number | undefined;
  meanLatencyMs: number;
}

export function summarizeRun(example: string, response: ReviewResponse, latencyMs: number): RunSummary {
  if (response.status === "failed") {
    return { example, latencyMs, status: "failed", errorCode: response.error.code };
  }
  if (response.status === "blocked") {
    return { example, latencyMs, status: "blocked", blockedReason: response.reason };
  }

  const techniques: Record<string, number> = {};
  for (const testCase of response.testCases) {
    techniques[testCase.technique] = (techniques[testCase.technique] ?? 0) + 1;
  }
  return {
    example,
    latencyMs,
    status: "completed",
    assessment: response.assessment,
    findings: response.findings.length,
    questions: response.questions.length,
    assumptions: response.assumptions.length,
    testCases: response.testCases.length,
    unknownExpected: response.testCases.filter((testCase) => testCase.expectedResult === null).length,
    coverageGaps: response.coverageGaps.length,
    techniques,
    attempts: response.meta.attempts,
    ...(response.meta.repairs === undefined ? {} : { repairs: response.meta.repairs }),
    totalTokens: response.meta.usage?.totalTokens,
  };
}

/** The stages of the two-stage design: its first two calls are not repairs. */
const TWO_STAGE_CALLS = 2;

/**
 * How many calls of a completed run only fixed a reply. A record that says so (`repairs`) is read as written. For the old
 * modes every attempt after the first is a repair. A record of the two-stage design made before `repairs` existed has
 * `attempts` of at least 2 (one per stage), so only what is above that is a repair: it is derived, and `derived` says so.
 */
export function repairsOf(summary: Extract<RunSummary, { status: "completed" }>, response?: ReviewResponse): { repairs: number; derived: boolean } {
  if (summary.repairs !== undefined) return { repairs: summary.repairs, derived: false };
  const twoStage = response?.status === "completed" && response.meta.coverage !== undefined;
  return twoStage ? { repairs: Math.max(0, summary.attempts - TWO_STAGE_CALLS), derived: true } : { repairs: Math.max(0, summary.attempts - 1), derived: false };
}

/** Groups runs by example to show how stable the agent is across repeated runs. */
export function summarizeByExample(runs: readonly RunSummary[]): ExampleSummary[] {
  const groups = new Map<string, RunSummary[]>();
  for (const run of runs) groups.set(run.example, [...(groups.get(run.example) ?? []), run]);

  return [...groups].map(([example, group]) => {
    const completed = group.filter((run) => run.status === "completed");
    const assessments = completed.map((run) => run.assessment);
    const caseCounts = completed.map((run) => run.testCases);
    return {
      example,
      runs: group.length,
      completed: completed.length,
      assessments,
      assessmentStable: new Set(assessments).size <= 1,
      testCasesMin: caseCounts.length > 0 ? Math.min(...caseCounts) : undefined,
      testCasesMax: caseCounts.length > 0 ? Math.max(...caseCounts) : undefined,
      meanLatencyMs: Math.round(group.reduce((sum, run) => sum + run.latencyMs, 0) / group.length),
    };
  });
}
