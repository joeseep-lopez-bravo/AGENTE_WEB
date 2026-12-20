import type { CaseResult, ExplorationStatus, RunEvent, TestCase, TraceEntry } from "@hackaton/qa-agent";

/**
 * What the browser polls (X-19, X-46): every selected case with the steps the agent decided, appended as the
 * runner's `step_started` and `step_finished` events arrive, each with the agent's reason. Built only from runner
 * events, which are already free of test data values.
 */
export type StepProgressStatus = "running" | TraceEntry["status"];
export type CaseProgressStatus = "pending" | "running" | CaseResult["verdict"];

export interface StepProgress {
  readonly index: number;
  readonly description: string;
  /** The agent's own sentence, in Spanish: why it does this. */
  readonly reason: string;
  /** The action's name (`click`, `dismiss_overlay`, `scroll`...), or `give_up` for a note: the agent wanted to stop and was asked to try another way (X-69). */
  readonly action?: string;
  /** The case step this action works on (X-49), or `obstacle` when it only clears something that blocks the page. */
  readonly advances: TraceEntry["advances"];
  /** `running` from the moment the agent decides, then `ok`, `failed` or `refused`. */
  readonly status: StepProgressStatus;
  readonly durationMs?: number;
  readonly observed?: string;
  /** Evidence id of the screenshot taken right after the step ran (X-54). Absent for a refused step or when no image could be taken. */
  readonly screenshot?: string;
  /** On a check that ran: `literal` (words quoted in the case or shown by the page) or `semantic` (judged by meaning, with evidence). */
  readonly verifiedBy?: TraceEntry["verifiedBy"];
  /** A `semantic` check: the exact piece of the page that shows the expected result. */
  readonly evidence?: string;
  /** A `semantic` check: why the page meets the expectation, or what it shows instead. */
  readonly interpretation?: string;
}

export interface CaseProgress {
  readonly caseId: string;
  readonly title: string;
  readonly status: CaseProgressStatus;
  /** The highest case step an action reached so far (0 = none), and how many steps the case has (X-50). */
  readonly reached: number;
  readonly totalSteps: number;
  readonly steps: readonly StepProgress[];
  /** The final result of the case, once it finished. */
  readonly result?: CaseResult;
}

export interface RunProgress {
  readonly totalCases: number;
  readonly exploration: "pending" | ExplorationStatus;
  readonly pagesExplored: number;
  readonly cases: readonly CaseProgress[];
}

export function initialProgress(cases: readonly TestCase[], willExplore: boolean): RunProgress {
  return {
    totalCases: cases.length,
    exploration: willExplore ? "pending" : "skipped",
    pagesExplored: 0,
    cases: cases.map((testCase) => ({ caseId: testCase.id, title: testCase.title, status: "pending", reached: 0, totalSteps: testCase.steps.length, steps: [] })),
  };
}

const fromTrace = (entry: TraceEntry): StepProgress => ({
  index: entry.index,
  description: entry.description,
  reason: entry.reason,
  action: entry.action,
  advances: entry.advances,
  status: entry.status,
  durationMs: entry.durationMs,
  ...(entry.observed === undefined ? {} : { observed: entry.observed }),
  ...(entry.screenshot === undefined ? {} : { screenshot: entry.screenshot }),
  ...(entry.verifiedBy === undefined ? {} : { verifiedBy: entry.verifiedBy }),
  ...(entry.evidence === undefined ? {} : { evidence: entry.evidence }),
  ...(entry.interpretation === undefined ? {} : { interpretation: entry.interpretation }),
});

function updateCase(progress: RunProgress, caseId: string, change: (current: CaseProgress) => CaseProgress): RunProgress {
  return { ...progress, cases: progress.cases.map((current) => (current.caseId === caseId ? change(current) : current)) };
}

/** Pure: the progress after one more event. */
export function applyEvent(progress: RunProgress, event: RunEvent): RunProgress {
  switch (event.type) {
    case "exploration_finished":
      return { ...progress, exploration: event.exploration, pagesExplored: event.pages };
    case "case_started":
      return updateCase(progress, event.caseId, (current) => ({ ...current, status: "running" }));
    case "case_progress":
      return updateCase(progress, event.caseId, (current) => ({ ...current, reached: event.reached, totalSteps: event.total }));
    case "step_started":
      return updateCase(progress, event.caseId, (current) => ({
        ...current,
        steps: [
          ...current.steps.filter((step) => step.index !== event.index),
          { index: event.index, description: event.description, reason: event.reason, advances: event.advances, ...(event.action === undefined ? {} : { action: event.action }), status: "running" },
        ],
      }));
    case "step_finished":
      return updateCase(progress, event.caseId, (current) => ({
        ...current,
        steps: current.steps.map((step) =>
          step.index === event.index
            ? {
                ...step,
                status: event.status,
                ...(event.observed === undefined ? {} : { observed: event.observed }),
                ...(event.screenshot === undefined ? {} : { screenshot: event.screenshot }),
                ...(event.verifiedBy === undefined ? {} : { verifiedBy: event.verifiedBy }),
                ...(event.evidence === undefined ? {} : { evidence: event.evidence }),
                ...(event.interpretation === undefined ? {} : { interpretation: event.interpretation }),
              }
            : step,
        ),
      }));
    case "case_finished":
      return updateCase(progress, event.caseId, (current) => ({
        ...current,
        status: event.result.verdict,
        reached: event.result.reached,
        totalSteps: event.result.totalSteps,
        // The trace is the final word: it carries the durations the live events did not.
        steps: event.result.trace.length > 0 ? event.result.trace.map(fromTrace) : current.steps,
        result: event.result,
      }));
    case "run_started":
    case "run_finished":
      return progress;
  }
}
