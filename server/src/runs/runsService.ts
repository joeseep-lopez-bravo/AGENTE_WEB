import { randomBytes } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import {
  DEFAULT_TOKEN_BUDGET,
  MAX_ACTIONS_PER_CASE,
  MAX_CASES_PER_RUN,
  MAX_EXECUTIONS_PER_RUN,
  RUN_TIMEOUT_MS,
  RunInputError,
  STEP_TIMEOUT_MS,
  runCases,
  type OperationDeps,
  type RunResult,
} from "@hackaton/qa-agent";
import { createUrlGuard, describeAllowedHosts, type HostPolicy, type HostResolver } from "../browser/hostGuard.js";
import { createPlaywrightDriver, type BrowserLauncher } from "../browser/playwrightDriver.js";
import { MAX_TEST_DATA_ENTRIES, type CreateRunInput } from "./runRequest.js";
import { applyEvent, initialProgress, type RunProgress } from "./progress.js";
import { createScrubber } from "./scrub.js";

export const KEPT_FINISHED_RUNS = 5;
export const CANCEL_WAIT_MS = 5000;
const RUN_FOLDER_PREFIX = "qa-agent-runs-";

export const RUN_ID_PATTERN = /^[a-f0-9]{32}$/;
/** An evidence file name: letters, digits, `_` and `-`, then `.jpg`. No dot, slash or backslash anywhere else. */
export const EVIDENCE_FILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}\.jpg$/;

export type RunStatus = "running" | RunResult["status"] | "failed";

/** What GET /api/runs/:id returns. Test data values are never part of it. */
export interface RunSnapshot {
  readonly runId: string;
  readonly status: RunStatus;
  readonly startedAt: string;
  readonly finishedAt?: string;
  readonly durationMs: number;
  readonly model: string;
  readonly headed: boolean;
  readonly progress: RunProgress;
  /** The runner's result, once the run ended (also after a cancel: the cases finished so far). */
  readonly result?: RunResult;
  /** Why the run itself could not go on (browser could not start, internal error). Spanish, with no values. */
  readonly error?: string;
}

export interface RunsConfig {
  /** The explicit entries. In open mode only the extras (it can be empty); in list mode the only allowed sites. */
  readonly allowedHosts: readonly string[];
  /** True when any public https site the person types is allowed (the default). */
  readonly openMode: boolean;
  readonly defaultHeaded: true;
  readonly limits: {
    readonly maxCases: number;
    /** Runs of a case in one run, counting each row of an outline as one (G-14). */
    readonly maxExecutions: number;
    /** Decisions the agent may take per case (X-44). */
    readonly maxActionsPerCase: number;
    readonly stepTimeoutMs: number;
    readonly runTimeoutMs: number;
    readonly maxTestData: number;
    /** Most tokens the model calls of one run may add up to (X-44). */
    readonly tokenBudget: number;
  };
}

export interface RunsServiceOptions {
  readonly allowed: HostPolicy;
  readonly resolver: HostResolver;
  readonly launcher: BrowserLauncher;
  /** The agent's settings (client, default model, authorized models). The run adds its own signal. */
  readonly agent: Omit<OperationDeps, "signal">;
  /** Parent folder for run folders. Absent: a new folder under the system temp folder, removed on `dispose`. */
  readonly tempRoot?: string;
  /** `QA_AGENT_EXEC_TOKEN_BUDGET`. Absent: 400,000. */
  readonly tokenBudget?: number;
}

interface RunState {
  readonly id: string;
  readonly dir: string;
  readonly controller: AbortController;
  readonly startedAt: number;
  readonly model: string;
  readonly headed: boolean;
  status: RunStatus;
  finishedAt: number | undefined;
  progress: RunProgress;
  result: RunResult | undefined;
  error: string | undefined;
  /** Settles when the run is over and the browser closed. Never rejects. */
  done: Promise<void>;
}

export type CreateRunOutcome = { readonly ok: true; readonly runId: string } | { readonly ok: false; readonly reason: "busy" };

const messages = {
  browserUnavailable:
    "No se pudo abrir el navegador. Instale Chromium con «npx playwright install chromium» (y, si el navegador es visible, ejecute el servidor en una sesión con pantalla) e inténtelo de nuevo.",
  internal: "La ejecución terminó por un error interno del servicio.",
  invalidRun: "La ejecución no se pudo iniciar con esos datos.",
} as const;

const sleep = (ms: number) => new Promise<void>((resolveSleep) => setTimeout(resolveSleep, ms));

/** Removes the run folders a previous server process left behind (it was killed before it could clean up). */
export async function removeStaleRunFolders(parent: string = tmpdir()): Promise<void> {
  const entries = await readdir(parent, { withFileTypes: true }).catch(() => []);
  await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && entry.name.startsWith(RUN_FOLDER_PREFIX))
      .map((entry) => rm(join(parent, entry.name), { recursive: true, force: true }).catch(() => undefined)),
  );
}

/**
 * Runs web executions in the background, one at a time (X-14), and keeps the last few in memory (X-20).
 * Run ids are 128 random bits: whoever has one can read that run, so they are never logged.
 */
export class RunsService {
  private readonly runs = new Map<string, RunState>();
  private readonly finished: RunState[] = [];
  private active: RunState | undefined;
  private root: string | undefined;
  private ownsRoot = false;

  constructor(private readonly options: RunsServiceOptions) {}

  /** Creates the temporary folder. Call once before serving. */
  async init(): Promise<void> {
    if (this.options.tempRoot !== undefined) {
      await mkdir(this.options.tempRoot, { recursive: true });
      this.root = resolve(this.options.tempRoot);
    } else {
      this.root = await mkdtemp(join(tmpdir(), RUN_FOLDER_PREFIX));
      this.ownsRoot = true;
    }
  }

  get allowed(): HostPolicy {
    return this.options.allowed;
  }

  get resolver(): HostResolver {
    return this.options.resolver;
  }

  config(): RunsConfig {
    return {
      allowedHosts: describeAllowedHosts(this.options.allowed.hosts),
      openMode: this.options.allowed.open,
      defaultHeaded: true,
      limits: {
        maxCases: MAX_CASES_PER_RUN,
        maxExecutions: MAX_EXECUTIONS_PER_RUN,
        maxActionsPerCase: MAX_ACTIONS_PER_CASE,
        stepTimeoutMs: STEP_TIMEOUT_MS,
        runTimeoutMs: RUN_TIMEOUT_MS,
        maxTestData: MAX_TEST_DATA_ENTRIES,
        tokenBudget: this.options.tokenBudget ?? DEFAULT_TOKEN_BUDGET,
      },
    };
  }

  /** Starts a run in the background. The input is already validated, and its host already checked. */
  async create(input: CreateRunInput, baseUrl: string): Promise<CreateRunOutcome> {
    if (this.active !== undefined) return { ok: false, reason: "busy" };
    if (this.root === undefined) throw new Error("RunsService.init() was not called.");

    const id = randomBytes(16).toString("hex");
    const dir = join(this.root, id);
    const controller = new AbortController();
    const state: RunState = {
      id,
      dir,
      controller,
      startedAt: Date.now(),
      model: input.model ?? this.options.agent.model,
      headed: input.headed,
      status: "running",
      finishedAt: undefined,
      progress: initialProgress(input.cases, input.explore),
      result: undefined,
      error: undefined,
      done: Promise.resolve(),
    };
    // Taken before the first await: a second request arriving meanwhile sees the slot as busy.
    this.active = state;
    this.runs.set(id, state);
    try {
      await mkdir(dir, { recursive: true });
    } catch {
      this.active = undefined;
      this.runs.delete(id);
      throw new Error("The run folder could not be created.");
    }
    state.done = this.execute(state, input, baseUrl)
      .catch(() => {
        state.status = "failed";
        state.error = messages.internal;
      })
      .finally(() => this.finish(state));
    return { ok: true, runId: id };
  }

  get(id: string): RunSnapshot | undefined {
    const state = RUN_ID_PATTERN.test(id) ? this.runs.get(id) : undefined;
    return state === undefined ? undefined : snapshotOf(state);
  }

  /** Stops the run, waits up to 5 s for the browser to close, and returns what was collected. */
  async cancel(id: string): Promise<RunSnapshot | undefined> {
    const state = RUN_ID_PATTERN.test(id) ? this.runs.get(id) : undefined;
    if (state === undefined) return undefined;
    state.controller.abort();
    await Promise.race([state.done, sleep(CANCEL_WAIT_MS)]);
    return snapshotOf(state);
  }

  /** The bytes of one screenshot, or undefined for an unknown run, a malformed name or a path that leaves the run folder. */
  async evidence(id: string, file: string): Promise<Buffer | undefined> {
    const state = RUN_ID_PATTERN.test(id) ? this.runs.get(id) : undefined;
    if (state === undefined || !EVIDENCE_FILE_PATTERN.test(file)) return undefined;
    const folder = resolve(state.dir);
    const path = resolve(folder, file);
    if (!path.startsWith(`${folder}${sep}`)) return undefined;
    try {
      const info = await lstat(path); // a symbolic link is never followed
      return info.isFile() ? await readFile(path) : undefined;
    } catch {
      return undefined;
    }
  }

  /** Stops the active run, waits briefly for its browser to close and deletes every run folder. */
  async dispose(): Promise<void> {
    const state = this.active;
    if (state !== undefined) {
      state.controller.abort();
      await Promise.race([state.done, sleep(CANCEL_WAIT_MS)]);
    }
    if (this.root !== undefined && this.ownsRoot) {
      await rm(this.root, { recursive: true, force: true }).catch(() => undefined);
    } else {
      await Promise.all([...this.runs.values()].map((run) => rm(run.dir, { recursive: true, force: true }).catch(() => undefined)));
    }
    this.runs.clear();
    this.finished.length = 0;
  }

  private async execute(state: RunState, input: CreateRunInput, baseUrl: string): Promise<void> {
    // The values of the Examples tables are the person's test data too: every row is scrubbed like a test data value.
    const cells = input.cases.flatMap((testCase) => testCase.gherkin?.examples?.rows.flat() ?? []).filter((cell) => cell !== "");
    const scrubber = createScrubber([...Object.values(input.testData), ...cells]);
    // In open mode the main frame is pinned to the site the person typed (X-26, revised).
    const guard = createUrlGuard(this.options.allowed, this.options.resolver, { pinnedUrl: baseUrl });
    const signal = state.controller.signal;

    // Launching can be slow or hang: a cancel during it must not wait for the browser.
    const launching = this.options.launcher({ headless: !input.headed });
    const aborted = new Promise<"aborted">((resolveAbort) => signal.addEventListener("abort", () => resolveAbort("aborted"), { once: true }));
    let browser: Awaited<typeof launching>;
    try {
      const winner = await Promise.race([launching, aborted]);
      if (winner === "aborted") {
        launching.then((late) => late.close()).catch(() => undefined);
        state.status = "cancelled";
        return;
      }
      browser = winner;
    } catch {
      state.status = "failed";
      state.error = messages.browserUnavailable;
      return;
    }

    const driver = createPlaywrightDriver({ browser, guard, baseUrl, evidenceDir: state.dir, headed: input.headed });
    try {
      const result = await runCases({
        cases: input.cases,
        driver,
        deps: { ...this.options.agent, signal },
        baseUrl,
        dataAuthorization: input.dataAuthorization,
        testData: input.testData,
        ...(input.model === undefined ? {} : { model: input.model }),
        signal,
        explore: input.explore,
        tokenBudget: this.options.tokenBudget ?? DEFAULT_TOKEN_BUDGET,
        onEvent: (event) => {
          state.progress = applyEvent(state.progress, scrubber.scrub(event));
        },
      });
      state.result = scrubber.scrub(result);
      state.status = result.status;
    } catch (error) {
      await driver.close();
      state.status = "failed";
      // A RunInputError names the rule that was broken and never a value; anything else is not shown.
      state.error = error instanceof RunInputError ? `${messages.invalidRun} ${error.message}` : messages.internal;
    }
  }

  private finish(state: RunState): void {
    state.finishedAt = Date.now();
    if (this.active === state) this.active = undefined;
    this.finished.push(state);
    while (this.finished.length > KEPT_FINISHED_RUNS) {
      const oldest = this.finished.shift();
      if (oldest === undefined) break;
      this.runs.delete(oldest.id);
      rm(oldest.dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

function snapshotOf(state: RunState): RunSnapshot {
  return {
    runId: state.id,
    status: state.status,
    startedAt: new Date(state.startedAt).toISOString(),
    ...(state.finishedAt === undefined ? {} : { finishedAt: new Date(state.finishedAt).toISOString() }),
    durationMs: (state.finishedAt ?? Date.now()) - state.startedAt,
    model: state.model,
    headed: state.headed,
    progress: state.progress,
    ...(state.result === undefined ? {} : { result: state.result }),
    ...(state.error === undefined ? {} : { error: state.error }),
  };
}
