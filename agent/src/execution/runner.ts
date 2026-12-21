import {
  DEFAULT_TOKEN_BUDGET,
  MAX_CASES_PER_RUN,
  MAX_EXECUTIONS_PER_RUN,
  PlaceholderNameSchema,
  RUN_REVIEW_NOTICE,
  RUN_TIMEOUT_MS,
  STEP_TIMEOUT_MS,
  executionsOf,
  exampleRows,
  resolveStepUrl,
  type CaseResult,
  type DataAuthorization,
  type ExplorationStatus,
  type RunEvent,
  type RunResult,
  type TestCase,
} from "../contract/index.js";
import type { OperationDeps } from "../chain/runner.js";
import type { BrowserDriver } from "./driver.js";
import { exploreSite, type ExplorationResult } from "./explore.js";
import { guarded } from "./guard.js";
import { createRedactor } from "./redaction.js";
import { runCase, type RunContext } from "./run-case.js";
import { runOutline } from "./run-rows.js";

const CLOSE_TIMEOUT_MS = 5000;

/** Thrown before anything is opened when the request itself breaks a limit or is malformed. The server answers 400. */
export class RunInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RunInputError";
  }
}

export interface RunLimits {
  maxCases: number;
  stepTimeoutMs: number;
  runTimeoutMs: number;
}

export interface RunCasesOptions {
  cases: readonly TestCase[];
  driver: BrowserDriver;
  /** Its `client` is called once per decision of the agent (`decideNextAction`). */
  deps: OperationDeps;
  baseUrl: string;
  /** From the story the cases come from: it decides which models may see them. */
  dataAuthorization: DataAuthorization;
  /** Test data by placeholder name. Values are used only right before the driver acts and are never sent anywhere. */
  testData?: Readonly<Record<string, string>>;
  /** Placeholder names the agent may use. Defaults to the names in `testData`. A name without a value blocks the case that uses it. */
  placeholderNames?: readonly string[];
  model?: string;
  signal?: AbortSignal;
  /** Step-level progress for the server to stream or keep for polling. A throwing listener never stops the run. */
  onEvent?: (event: RunEvent) => void;
  /** Reads the app first (read-only), only to tell the agent which pages exist (X-07 to X-09). Never required. */
  explore?: boolean;
  /** A map already read, for example by `exploreSite`. */
  pageMap?: ExplorationResult;
  /** Most tokens the model calls of the run may add up to (X-44). Defaults to 400,000. */
  tokenBudget?: number;
  /** Limits can only be lowered (for tests); they never go above the documented ones. */
  limits?: Partial<RunLimits>;
}

function effectiveLimits(limits: Partial<RunLimits> | undefined): RunLimits {
  return {
    maxCases: Math.min(limits?.maxCases ?? MAX_CASES_PER_RUN, MAX_CASES_PER_RUN),
    stepTimeoutMs: Math.min(limits?.stepTimeoutMs ?? STEP_TIMEOUT_MS, STEP_TIMEOUT_MS),
    runTimeoutMs: Math.min(limits?.runTimeoutMs ?? RUN_TIMEOUT_MS, RUN_TIMEOUT_MS),
  };
}

function validate(options: RunCasesOptions, limits: RunLimits, placeholders: readonly string[]): void {
  const { cases, testData = {} } = options;
  if (cases.length === 0) throw new RunInputError("A run needs at least one case.");
  if (cases.length > limits.maxCases) {
    throw new RunInputError(`A run accepts at most ${limits.maxCases} cases (received ${cases.length}).`);
  }
  if (new Set(cases.map((testCase) => testCase.id)).size !== cases.length) {
    throw new RunInputError("Case ids must be unique.");
  }
  const executions = cases.reduce((sum, testCase) => sum + executionsOf(testCase), 0);
  if (executions > MAX_EXECUTIONS_PER_RUN) {
    throw new RunInputError(`A run accepts at most ${MAX_EXECUTIONS_PER_RUN} executions, counting each row of an outline as one (received ${executions}).`);
  }
  for (const testCase of cases) {
    for (const name of testCase.gherkin?.examples?.columns ?? []) {
      if (!PlaceholderNameSchema.safeParse(name).success) throw new RunInputError(`"${name}" is not a valid column name.`);
    }
  }
  if (!resolveStepUrl("/", options.baseUrl).ok) throw new RunInputError("The base URL is not a valid http(s) URL.");
  if (options.tokenBudget !== undefined && (!Number.isInteger(options.tokenBudget) || options.tokenBudget < 1)) {
    throw new RunInputError("The token budget must be a positive whole number.");
  }
  for (const [name, value] of Object.entries(testData)) {
    if (typeof value !== "string") throw new RunInputError(`The test data "${name}" must be a text value.`);
  }
  for (const name of placeholders) {
    if (!PlaceholderNameSchema.safeParse(name).success) throw new RunInputError(`"${name}" is not a valid placeholder name.`);
  }
}

function totalsOf(cases: readonly CaseResult[]): RunResult["totals"] {
  return {
    passed: cases.filter((item) => item.verdict === "passed").length,
    failed: cases.filter((item) => item.verdict === "failed").length,
    blocked: cases.filter((item) => item.verdict === "blocked").length,
  };
}

/**
 * Runs approved cases against a real app through a `BrowserDriver` (X-10 to X-15, X-27, X-38 to X-48). Each case is
 * an adaptive loop: observe the page, ask `decideNextAction` for one action, perform it, observe again, until the
 * agent can check the expected result (the driver decides the checks, never the model), cannot continue, or a limit
 * is hit. Limits: 20 cases, 25 actions per case, 10 s per step, 30 minutes per run and a token budget per run;
 * when the budget ends the running case and the rest are `blocked` and the partial results are kept. Aborting the
 * signal stops the run quickly, closes the driver and keeps the results collected so far. Always closes the driver.
 * Throws only `RunInputError`, before anything is opened.
 */
export async function runCases(options: RunCasesOptions): Promise<RunResult> {
  const { driver, signal: external, onEvent } = options;
  const limits = effectiveLimits(options.limits);
  const tokenBudget = options.tokenBudget ?? DEFAULT_TOKEN_BUDGET;
  const testData = options.testData ?? {};
  const placeholders = [...new Set([...(options.placeholderNames ?? []), ...Object.keys(testData)])];
  const startedAt = performance.now();

  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, limits.runTimeoutMs);

  const cases: CaseResult[] = [];
  const tally: RunContext["tally"] = { modelCalls: 0, usage: undefined };
  let exploration: ExplorationStatus = "skipped";
  let pagesExplored = 0;
  let budgetExhausted = false;

  try {
    validate(options, limits, placeholders);
    if (external?.aborted) controller.abort();
    else external?.addEventListener("abort", onExternalAbort, { once: true });

    const emit = (event: RunEvent) => {
      try {
        onEvent?.(event);
      } catch {
        // A listener that fails (a closed stream, for example) must not stop the run or change a verdict.
      }
    };
    const redactor = createRedactor(testData);
    emit({ type: "run_started", totalCases: options.cases.length });

    let pages: ExplorationResult["pages"] = [];
    if (options.pageMap !== undefined) {
      pages = options.pageMap.pages;
      exploration = options.pageMap.exploration;
    } else if (options.explore === true) {
      const explored = await exploreSite({ driver, baseUrl: options.baseUrl, signal: controller.signal });
      pages = explored.pages;
      exploration = explored.exploration;
    }
    pagesExplored = pages.length;
    if (exploration !== "skipped") emit({ type: "exploration_finished", exploration, pages: pages.length });

    const interruption = () => {
      if (!controller.signal.aborted) return undefined;
      return timedOut && external?.aborted !== true
        ? `The run exceeded the ${Math.round(limits.runTimeoutMs / 60000)} minute limit before this case finished.`
        : "The run was cancelled before this case finished.";
    };
    const budgetReason = () => {
      const used = tally.usage?.totalTokens ?? 0;
      if (used < tokenBudget) return undefined;
      budgetExhausted = true;
      return `The token budget of ${tokenBudget} tokens ended (${used} used) before this case finished.`;
    };

    const context: RunContext = {
      driver,
      deps: { ...options.deps, signal: controller.signal },
      signal: controller.signal,
      baseUrl: options.baseUrl,
      model: options.model,
      dataAuthorization: options.dataAuthorization,
      testData,
      placeholders,
      // The page list comes from the app, which may show the same values the person typed as test data.
      siteMap: pages.slice(0, 8).map((page) => ({
        url: redactor.redact(page.url).slice(0, 2000),
        title: redactor.redact(page.title).slice(0, 300),
      })),
      redactor,
      stepTimeoutMs: limits.stepTimeoutMs,
      interruption,
      budgetReason,
      emit,
      tally,
    };

    for (const [offset, testCase] of options.cases.entries()) {
      if (controller.signal.aborted) break;
      const position = offset + 1;
      const budget = budgetReason();
      if (budget !== undefined) {
        // The budget ended: this case and the rest never start. They are reported, not dropped (X-44).
        emit({ type: "case_started", caseId: testCase.id, title: testCase.title, position, totalCases: options.cases.length });
        const result: CaseResult = { caseId: testCase.id, title: testCase.title, verdict: "blocked", reason: budget, trace: [], reached: 0, totalSteps: testCase.steps.length, durationMs: 0 };
        emit({ type: "case_finished", caseId: testCase.id, result });
        cases.push(result);
        continue;
      }
      cases.push(exampleRows(testCase.gherkin).length > 0 ? await runOutline(context, testCase, position, options.cases.length) : await runCase(context, testCase, position, options.cases.length));
    }

    const status = external?.aborted === true ? "cancelled" : timedOut ? "timed_out" : "completed";
    const totals = totalsOf(cases);
    emit({ type: "run_finished", status, totals });
    return {
      status,
      reviewStatus: "proposed",
      reviewNotice: RUN_REVIEW_NOTICE,
      model: options.model ?? options.deps.model,
      durationMs: Math.round(performance.now() - startedAt),
      exploration,
      pagesExplored,
      cases,
      totals,
      modelCalls: tally.modelCalls,
      ...(tally.usage === undefined ? {} : { usage: tally.usage }),
      tokenBudget,
      budgetExhausted,
    };
  } finally {
    clearTimeout(timer);
    external?.removeEventListener("abort", onExternalAbort);
    // Bounded, so a browser that hangs on close cannot hold the run (and the cancel request) for long.
    await guarded(() => driver.close(), { timeoutMs: CLOSE_TIMEOUT_MS });
  }
}
