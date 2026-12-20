import { vi } from "vitest";
import { RUN_REVIEW_NOTICE, type CaseResult, type ExecutionStep, type TraceEntry } from "@contract";
import type { RunService } from "../features/review/application/ports";
import type { EvidenceImageOutcome } from "../features/review/domain/executionHtmlReport";
import type {
  CaseProgress,
  GetRunOutcome,
  RunConfig,
  RunSnapshot,
  StartRunOutcome,
  StartRunRequest,
  StepProgress,
} from "../features/review/domain/execution";

export const RUN_ID = "ab".repeat(16);

export const RUN_CONFIG: RunConfig = {
  allowedHosts: ["www.saucedemo.com"],
  openMode: false,
  defaultHeaded: true,
  limits: { maxCases: 20, maxActionsPerCase: 25, stepTimeoutMs: 10_000, runTimeoutMs: 1_800_000, maxTestData: 10, tokenBudget: 400_000 },
};

/** The server default: any public https site, no explicit entries. */
export const RUN_CONFIG_OPEN: RunConfig = { ...RUN_CONFIG, allowedHosts: [], openMode: true };

export const PLAN: ExecutionStep[] = [
  { action: "fill", advances: 1, target: { label: "Usuario" }, value: "{{username}}" },
  { action: "click", advances: 2, target: { role: "button", name: "Ingresar" } },
  { action: "expect_visible", advances: 3, target: { text: "Inicio" } },
];

export function makeCaseProgress(caseId: string, status: CaseProgress["status"], overrides: Partial<CaseProgress> = {}): CaseProgress {
  return { caseId, title: `Caso ${caseId}`, status, reached: 0, totalSteps: 3, steps: [], ...overrides };
}

export function makeStepProgress(index: number, status: StepProgress["status"], overrides: Partial<StepProgress> = {}): StepProgress {
  return { index, description: `Paso ${index}`, reason: `Razón del paso ${index}.`, advances: 1, status, ...overrides };
}

export function makeTraceEntry(index: number, step: ExecutionStep, overrides: Partial<TraceEntry> = {}): TraceEntry {
  return {
    index,
    advances: step.advances,
    action: step.action,
    description: `paso ${index}`,
    reason: `Razón del paso ${index}.`,
    status: "ok",
    durationMs: 5,
    step,
    ...overrides,
  };
}

export function makeRunSnapshot(overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  return {
    runId: RUN_ID,
    status: "running",
    startedAt: "2026-12-17T12:00:00.000Z",
    durationMs: 1000,
    model: "fixture-model",
    headed: true,
    progress: { totalCases: 1, exploration: "ok", pagesExplored: 1, cases: [makeCaseProgress("TC-001", "running")] },
    ...overrides,
  };
}

/** A finished run with one passed case, with its trace, so the exports have something to say. Every step has its image unless `images` is false. */
export function makeFinishedSnapshot(options: { images?: boolean } = {}): RunSnapshot {
  const withImages = options.images !== false;
  const trace = PLAN.map((step, offset) => makeTraceEntry(offset + 1, step, withImages ? { screenshot: `TC-001-step-${offset + 1}-1.jpg` } : {}));
  const result: CaseResult = { caseId: "TC-001", title: "Caso TC-001", verdict: "passed", trace, reached: 2, totalSteps: 3, durationMs: 50 };
  return makeRunSnapshot({
    status: "completed",
    finishedAt: "2026-12-17T12:00:05.000Z",
    durationMs: 5000,
    progress: {
      totalCases: 1,
      exploration: "ok",
      pagesExplored: 2,
      cases: [
        makeCaseProgress("TC-001", "passed", {
          result,
          reached: 2,
          steps: trace.map((entry) =>
            makeStepProgress(entry.index, "ok", {
              description: entry.description,
              reason: entry.reason,
              advances: entry.advances,
              ...(entry.screenshot === undefined ? {} : { screenshot: entry.screenshot }),
            }),
          ),
        }),
      ],
    },
    result: {
      status: "completed",
      reviewStatus: "proposed",
      reviewNotice: RUN_REVIEW_NOTICE,
      model: "fixture-model",
      durationMs: 5000,
      exploration: "ok",
      pagesExplored: 2,
      cases: [result],
      totals: { passed: 1, failed: 0, blocked: 0 },
      modelCalls: 3,
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      tokenBudget: 400_000,
      budgetExhausted: false,
    },
  });
}

export type GetRunScript = (call: number) => GetRunOutcome | Promise<GetRunOutcome> | Error;

export interface ScriptedRunService extends RunService {
  readonly startRequests: StartRunRequest[];
  readonly getRunCalls: string[];
  readonly cancelCalls: string[];
  readonly getConfigCalls: number;
  /** `<runId>/<file>` of every evidence image read for the HTML report. */
  readonly imageReads: string[];
}

/** A `RunService` whose answers a test scripts. It records every request so a test can read what was sent. */
export function scriptedRunService(
  options: {
    start?: StartRunOutcome | (() => Promise<StartRunOutcome>);
    getRun?: GetRunScript;
    cancel?: GetRunOutcome | (() => Promise<GetRunOutcome>);
    config?: RunConfig | null;
    /** What reading an image answers; `undefined` (or a function that returns it) means a small fake JPEG data URI. */
    images?: (file: string, signal: AbortSignal) => EvidenceImageOutcome | Promise<EvidenceImageOutcome> | undefined;
  } = {},
): ScriptedRunService {
  const startRequests: StartRunRequest[] = [];
  const getRunCalls: string[] = [];
  const cancelCalls: string[] = [];
  const imageReads: string[] = [];
  let configCalls = 0;
  const service: ScriptedRunService = {
    startRequests,
    getRunCalls,
    cancelCalls,
    imageReads,
    get getConfigCalls() {
      return configCalls;
    },
    getConfig: vi.fn(async () => {
      configCalls += 1;
      return options.config === undefined ? RUN_CONFIG : options.config;
    }),
    startRun: vi.fn(async (request: StartRunRequest) => {
      startRequests.push(structuredClone(request));
      const start = options.start ?? { ok: true, runId: RUN_ID };
      return typeof start === "function" ? start() : start;
    }),
    getRun: vi.fn(async (runId: string) => {
      getRunCalls.push(runId);
      const answer = options.getRun?.(getRunCalls.length) ?? { ok: true, run: makeRunSnapshot() };
      if (answer instanceof Error) {
        throw answer;
      }
      return answer;
    }),
    cancelRun: vi.fn(async (runId: string) => {
      cancelCalls.push(runId);
      const cancel = options.cancel ?? { ok: true, run: makeRunSnapshot({ status: "cancelled" }) };
      return typeof cancel === "function" ? cancel() : cancel;
    }),
    evidenceUrl: (runId, file) => `/api/runs/${runId}/evidence/${file}`,
    readEvidenceImage: vi.fn(async (runId: string, file: string, signal: AbortSignal) => {
      imageReads.push(`${runId}/${file}`);
      const answer = await options.images?.(file, signal);
      return answer ?? { ok: true as const, dataUri: `data:image/jpeg;base64,/9j/${btoa(file)}` };
    }),
  };
  return service;
}
