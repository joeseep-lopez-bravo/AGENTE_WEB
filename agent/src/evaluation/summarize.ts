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
    totalTokens: response.meta.usage?.totalTokens,
  };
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
