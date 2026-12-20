import {
  RUN_REVIEW_NOTICE,
  describeStep,
  type CaseResult,
  type ExecutionStep,
  type RunResult,
  type TraceEntry,
} from "@contract";
import type { Clock, RunService } from "../application/ports";
import type { CaseProgress, GetRunOutcome, RunSnapshot, StartRunRequest, StepProgress } from "../domain/execution";
import EXAMPLE_EVIDENCE_IMAGE from "../../../fixtures/evidence-example.jpg?inline";

/**
 * Developer-only `RunService`: simulates an ADAPTIVE run with progress over time, with no server and no browser. The
 * time comes from the injected clock, and every snapshot is computed from the elapsed time, so a test that advances a
 * fake clock sees steps appear one by one, each with the agent's reason and the case step it serves. The cases of the
 * request take these roles in order: passed (it fails to close a pop-up whose "×" has no role, presses Escape, wants to
 * give up and is refused, then recovers with `dismiss_overlay`, searches, opens a product, and one invented check is
 * refused), failed (the searched product is not sold: its check does not hold, X-72), drift (valid actions that never
 * reach a new case
 * step, so the guard blocks it), blocked when the token budget ends while it runs; every later case is blocked by the
 * same budget. Cancelling freezes the run.
 */
export const FIXTURE_RUN_MODEL_ID = "fixture-model";
/** Small on purpose, so the simulation reaches the budget. The real default is 400,000. */
export const FIXTURE_TOKEN_BUDGET = 60_000;
const DECISION_PROMPT_TOKENS = 2900;
const DECISION_COMPLETION_TOKENS = 100;
const DECISION_TOKENS = DECISION_PROMPT_TOKENS + DECISION_COMPLETION_TOKENS;

const EXPLORE_MS = 800;
const THINK_MS = 400;
const ACT_MS = 500;
const STEP_MS = THINK_MS + ACT_MS;

type Role = "passed" | "failed" | "drift" | "budget";
const ROLES: readonly Role[] = ["passed", "failed", "drift", "budget"];

interface ScriptedStep {
  readonly step: ExecutionStep;
  readonly reason: string;
  readonly status: TraceEntry["status"];
  readonly observed?: string;
  /** A refused give-up: the trace holds a note (`give_up`, no step) instead of an action (X-69). */
  readonly note?: true;
}

/** The click by role that cannot find a "×" with no role: the first thing the agent tries on the pop-up. */
const closeByRole = (): ScriptedStep => ({
  step: { action: "click", advances: "obstacle", target: { role: "button", name: "×" } },
  reason: "Intento cerrar la ventana promocional con su botón «×».",
  status: "failed",
  observed: "The target was not found or could not be used within the time limit.",
});
const pressEscape = (): ScriptedStep => ({
  step: { action: "press", advances: "obstacle", key: "Escape" },
  reason: "Pruebo con la tecla Escape.",
  status: "ok",
});
const giveUpNote = (): ScriptedStep => ({
  step: { action: "dismiss_overlay", advances: "obstacle" },
  reason: "No puedo cerrar la ventana: sigue tapando la página.",
  status: "refused",
  observed: "Refused (1 of 2): do not give up yet. Try another way: click its control with a text target; use dismiss_overlay; scroll to reveal controls.",
  note: true,
});
const dismissOverlay = (): ScriptedStep => ({
  step: { action: "dismiss_overlay", advances: "obstacle" },
  reason: "Le pido al navegador que cierre la ventana emergente.",
  status: "ok",
  observed: "Strategy used: clicked a close control, and the dialog closed.",
});
const search = (): ScriptedStep => ({
  step: { action: "fill", advances: 1, target: { role: "searchbox", name: "Buscar" }, value: "auriculares inalámbricos" },
  reason: "Escribo la búsqueda para llegar al producto.",
  status: "ok",
});
const submit = (): ScriptedStep => ({ step: { action: "press", advances: 1, key: "Enter" }, reason: "Envío la búsqueda.", status: "ok" });
const openProduct = (last: number): ScriptedStep => ({
  step: { action: "click", advances: Math.min(2, last), target: { role: "link", name: "Auriculares inalámbricos", index: 0 } },
  reason: "Abro el primer producto de los resultados.",
  status: "ok",
});

/** Harmless clicks that say they serve step 1 and never get the case any further. */
const WANDERING_CLICKS: readonly string[] = [
  "Ordenar por destacados",
  "Precio: de menor a mayor",
  "Filtrar por envío rápido",
  "Ver como lista",
  "Página siguiente",
  "Página anterior",
  "Mostrar más filtros",
  "Marca: todas",
];
const wander = (name: string): ScriptedStep => ({
  step: { action: "click", advances: 1, target: { role: "button", name } },
  reason: `Pruebo «${name}» por si me acerca al producto.`,
  status: "ok",
});

/** `last` is the number of steps of the case: the checks cover the last one, like the runner's coverage rule. */
const scriptFor = (role: Role, last: number): { readonly steps: readonly ScriptedStep[]; readonly decisions: number } => {
  switch (role) {
    case "passed":
      return {
        decisions: 8,
        steps: [
          closeByRole(),
          pressEscape(),
          giveUpNote(),
          dismissOverlay(),
          search(),
          submit(),
          openProduct(last),
          {
            step: { action: "expect_visible", advances: last, target: { text: "Envío gratis" } },
            reason: "Compruebo la página del producto.",
            status: "refused",
            observed: "The check was refused: its text is not in the case. Propose a check that quotes the case title, steps, expected result or test data.",
          },
          {
            step: { action: "expect_text", advances: last, target: { role: "heading", name: "Auriculares inalámbricos" }, text: "Auriculares" },
            reason: "Compruebo la página del producto.",
            status: "ok",
          },
        ],
      };
    case "failed":
      // The product is not sold on the site (X-72): the check says what was found, and the case is `failed`, not `blocked`.
      return {
        decisions: 4,
        steps: [
          dismissOverlay(),
          search(),
          submit(),
          {
            step: { action: "expect_text", advances: last, target: { role: "heading", name: "Resultados" }, text: "Auriculares" },
            reason: "Busqué «auriculares inalámbricos» y no aparece: compruebo lo que pide el caso para que quede constancia.",
            status: "failed",
            observed: 'Observed text: "No encontramos productos que coincidan con tu búsqueda."',
          },
        ],
      };
    case "drift":
      return { decisions: 9, steps: [search(), ...WANDERING_CLICKS.map(wander)] };
    case "budget":
      return { decisions: 5, steps: [dismissOverlay(), search(), submit(), openProduct(last)] };
  }
};

const BUDGET_REASON = (used: number) => `The token budget of ${FIXTURE_TOKEN_BUDGET} tokens ended (${used} used) before this case finished.`;
const DRIFT_REASON = (reached: number, total: number, last: string) =>
  `El agente no avanza hacia el caso: 8 acciones sin llegar a un paso nuevo (va por el paso ${reached} de ${total}). Last tried: ${last} (ok).`;

/** The highest case step an action (not a check) reached, like the runner computes it. */
const reachedOf = (steps: readonly { readonly step?: ExecutionStep | undefined; readonly status: TraceEntry["status"] }[]): number =>
  steps.reduce(
    (highest, item) =>
      item.step !== undefined && item.status === "ok" && !item.step.action.startsWith("expect_") && typeof item.step.advances === "number"
        ? Math.max(highest, item.step.advances)
        : highest,
    0,
  );

interface ScriptedCase {
  readonly caseId: string;
  readonly title: string;
  readonly totalSteps: number;
  readonly start: number;
  readonly end: number;
  readonly verdict: CaseResult["verdict"];
  readonly steps: readonly (ScriptedStep & { readonly index: number; readonly startedAt: number; readonly finishedAt: number })[];
  readonly decisions: number;
  readonly reason?: string;
}

function script(request: StartRunRequest): { cases: ScriptedCase[]; budgetExhausted: boolean } {
  let cursor = EXPLORE_MS;
  let tokens = 0;
  let budgetExhausted = false;
  const cases = request.cases.map((testCase, offset): ScriptedCase => {
    const start = cursor;
    const totalSteps = testCase.steps.length;
    if (budgetExhausted) {
      return { caseId: testCase.id, title: testCase.title, totalSteps, start, end: start, verdict: "blocked", steps: [], decisions: 0, reason: BUDGET_REASON(tokens) };
    }
    const role = ROLES[offset] ?? "budget";
    const { steps, decisions } = scriptFor(role, Math.max(1, totalSteps));
    const timed = steps.map((item, index) => ({
      ...item,
      index: index + 1,
      startedAt: start + index * STEP_MS + THINK_MS,
      finishedAt: start + (index + 1) * STEP_MS,
    }));
    const entriesEnd = start + steps.length * STEP_MS;
    tokens += decisions * DECISION_TOKENS;
    if (role === "budget") {
      // From the fourth case on, the budget is what ends the case: its last decision is the one that crosses it.
      budgetExhausted = tokens >= FIXTURE_TOKEN_BUDGET;
      const end = entriesEnd + THINK_MS;
      cursor = end;
      return { caseId: testCase.id, title: testCase.title, totalSteps, start, end, verdict: "blocked", steps: timed, decisions, reason: `${BUDGET_REASON(tokens)} Last tried: ${describeStep(steps.at(-1)!.step)} (ok).` };
    }
    cursor = entriesEnd;
    if (role === "drift") {
      const reason = DRIFT_REASON(reachedOf(steps), totalSteps, describeStep(steps.at(-1)!.step));
      return { caseId: testCase.id, title: testCase.title, totalSteps, start, end: entriesEnd, verdict: "blocked", steps: timed, decisions, reason };
    }
    return { caseId: testCase.id, title: testCase.title, totalSteps, start, end: entriesEnd, verdict: role === "failed" ? "failed" : "passed", steps: timed, decisions };
  });
  return { cases, budgetExhausted };
}

interface SimulatedRun {
  readonly request: StartRunRequest;
  readonly scripted: readonly ScriptedCase[];
  readonly budgetExhausted: boolean;
  readonly startedAt: number;
  cancelledAt: number | null;
}

const hex = (value: number) => value.toString(16).padStart(32, "0");

/** What the agent's own trace says for a refused give-up (the real one is in English too). */
const GIVE_UP_DESCRIPTION = "The agent wanted to give up";

const traceOf = (item: ScriptedCase, until: number): TraceEntry[] =>
  item.steps
    .filter((step) => until >= step.finishedAt)
    .map((step) => ({
      index: step.index,
      advances: step.step.advances,
      action: step.note === true ? "give_up" : step.step.action,
      description: step.note === true ? GIVE_UP_DESCRIPTION : describeStep(step.step),
      reason: step.reason,
      status: step.status,
      durationMs: step.note === true ? 0 : ACT_MS,
      ...(step.observed === undefined ? {} : { observed: step.observed }),
      ...(step.status === "refused" ? {} : { screenshot: `${item.caseId}-step-${step.index}-1.jpg` }),
      ...(step.note === true ? {} : { step: step.step }),
    }));

function resultOf(item: ScriptedCase, trace: TraceEntry[], elapsed: number, verdict: CaseResult["verdict"], reason: string | undefined): CaseResult {
  const failed = trace.find((entry) => entry.status === "failed" && entry.action.startsWith("expect_"));
  return {
    caseId: item.caseId,
    title: item.title,
    verdict,
    ...(reason === undefined ? {} : { reason }),
    trace,
    reached: reachedOf(trace),
    totalSteps: item.totalSteps,
    ...(verdict === "failed" && failed !== undefined
      ? {
          failure: {
            stepIndex: failed.index,
            caseStep: typeof failed.advances === "number" ? failed.advances : 1,
            description: failed.description,
            expected: failed.description,
            observed: failed.observed ?? "The check did not hold.",
            ...(failed.screenshot === undefined ? {} : { screenshot: failed.screenshot }),
          },
        }
      : {}),
    durationMs: Math.max(0, Math.min(elapsed, item.end) - item.start),
  };
}

function snapshotOf(runId: string, run: SimulatedRun, now: number): RunSnapshot {
  const total = run.scripted.at(-1)?.end ?? EXPLORE_MS;
  const elapsed = Math.max(0, (run.cancelledAt ?? now) - run.startedAt);
  const cancelled = run.cancelledAt !== null && elapsed < total;
  const finished = elapsed >= total;
  const exploration = elapsed >= EXPLORE_MS ? "ok" : "pending";

  const cases: CaseProgress[] = [];
  const results: CaseResult[] = [];
  let decisions = 0;
  for (const item of run.scripted) {
    if (elapsed < item.start) {
      cases.push({ caseId: item.caseId, title: item.title, status: "pending", reached: 0, totalSteps: item.totalSteps, steps: [] });
      continue;
    }
    if (elapsed >= item.end) {
      const trace = traceOf(item, item.end);
      const result = resultOf(item, trace, elapsed, item.verdict, item.reason);
      results.push(result);
      decisions += item.decisions;
      cases.push({ caseId: item.caseId, title: item.title, status: item.verdict, reached: result.reached, totalSteps: item.totalSteps, steps: trace.map(stepFromTrace), result });
      continue;
    }
    const live: StepProgress[] = item.steps
      .filter((step) => elapsed >= step.startedAt)
      .map((step) => ({
        index: step.index,
        description: step.note === true ? GIVE_UP_DESCRIPTION : describeStep(step.step),
        reason: step.reason,
        action: step.note === true ? "give_up" : step.step.action,
        advances: step.step.advances,
        status: elapsed >= step.finishedAt ? step.status : "running",
        ...(elapsed >= step.finishedAt && step.observed !== undefined ? { observed: step.observed } : {}),
        ...(elapsed >= step.finishedAt && step.status !== "refused" ? { screenshot: `${item.caseId}-step-${step.index}-1.jpg` } : {}),
      }));
    const liveReached = reachedOf(item.steps.filter((step) => elapsed >= step.finishedAt));
    decisions += Math.min(item.decisions, live.length);
    if (cancelled) {
      // The case in progress ends blocked; what it did so far is kept.
      const trace = traceOf(item, elapsed + run.startedAt - run.startedAt);
      const result = resultOf(item, trace, elapsed, "blocked", "The run was cancelled before this case finished.");
      results.push(result);
      cases.push({ caseId: item.caseId, title: item.title, status: "blocked", reached: liveReached, totalSteps: item.totalSteps, steps: live.filter((step) => step.status !== "running"), result });
    } else {
      cases.push({ caseId: item.caseId, title: item.title, status: "running", reached: liveReached, totalSteps: item.totalSteps, steps: live });
    }
  }

  const done = finished || cancelled;
  const count = (verdict: CaseResult["verdict"]) => results.filter((item) => item.verdict === verdict).length;
  const totalTokens = decisions * DECISION_TOKENS;
  const result: RunResult | undefined = done
    ? {
        status: cancelled ? "cancelled" : "completed",
        reviewStatus: "proposed",
        reviewNotice: RUN_REVIEW_NOTICE,
        model: run.request.model ?? FIXTURE_RUN_MODEL_ID,
        durationMs: elapsed,
        exploration: "ok",
        pagesExplored: 2,
        cases: results,
        totals: { passed: count("passed"), failed: count("failed"), blocked: count("blocked") },
        modelCalls: decisions,
        usage: { promptTokens: decisions * DECISION_PROMPT_TOKENS, completionTokens: decisions * DECISION_COMPLETION_TOKENS, totalTokens },
        tokenBudget: FIXTURE_TOKEN_BUDGET,
        budgetExhausted: !cancelled && run.budgetExhausted,
      }
    : undefined;

  return {
    runId,
    status: !done ? "running" : cancelled ? "cancelled" : "completed",
    startedAt: new Date(run.startedAt).toISOString(),
    ...(done ? { finishedAt: new Date(run.startedAt + elapsed).toISOString() } : {}),
    durationMs: elapsed,
    model: run.request.model ?? FIXTURE_RUN_MODEL_ID,
    headed: run.request.headed,
    progress: { totalCases: run.scripted.length, exploration, pagesExplored: exploration === "ok" ? 2 : 0, cases },
    ...(result === undefined ? {} : { result }),
  };
}

const stepFromTrace = (entry: TraceEntry): StepProgress => ({
  index: entry.index,
  description: entry.description,
  reason: entry.reason,
  action: entry.action,
  advances: entry.advances,
  status: entry.status,
  durationMs: entry.durationMs,
  ...(entry.observed === undefined ? {} : { observed: entry.observed }),
  ...(entry.screenshot === undefined ? {} : { screenshot: entry.screenshot }),
});

const SCREENSHOT_PLACEHOLDER_ALT = (file: string) =>
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800"><rect width="1280" height="800" fill="whitesmoke"/><rect x="0" y="0" width="1280" height="64" fill="gainsboro"/><text x="640" y="400" fill="dimgray" font-family="sans-serif" font-size="40" text-anchor="middle">Imagen de ejemplo</text><text x="640" y="460" fill="dimgray" font-family="sans-serif" font-size="28" text-anchor="middle">${file.replace(/[^A-Za-z0-9_.-]/g, "")}</text></svg>`,
  );

export interface FixtureRunServiceOptions {
  readonly clock: Clock;
  /** Which config the simulation answers with: `open` (any public https site, the server default) or `list`. */
  readonly mode?: "open" | "list";
}

/** Developer-only: the product uses the REST service. */
export function createFixtureRunService({ clock, mode = "open" }: FixtureRunServiceOptions): RunService {
  const runs = new Map<string, SimulatedRun>();
  let counter = 0;
  const outcome = (runId: string): GetRunOutcome => {
    const run = runs.get(runId);
    return run === undefined ? { ok: false, kind: "not_found" } : { ok: true, run: snapshotOf(runId, run, clock.now()) };
  };
  return {
    getConfig: () =>
      Promise.resolve({
        allowedHosts: mode === "open" ? [] : ["www.saucedemo.com"],
        openMode: mode === "open",
        defaultHeaded: true,
        limits: { maxCases: 20, maxActionsPerCase: 25, stepTimeoutMs: 10_000, runTimeoutMs: 1_800_000, maxTestData: 30, tokenBudget: FIXTURE_TOKEN_BUDGET },
      }),
    startRun(request) {
      counter += 1;
      const runId = hex(counter);
      // The simulated run keeps what it needs to show cases; test data values are dropped at once.
      const kept: StartRunRequest = { ...request, testData: [] };
      const { cases, budgetExhausted } = script(kept);
      runs.set(runId, { request: kept, scripted: cases, budgetExhausted, startedAt: clock.now(), cancelledAt: null });
      return Promise.resolve({ ok: true, runId });
    },
    getRun: (runId) => Promise.resolve(outcome(runId)),
    cancelRun(runId) {
      const run = runs.get(runId);
      if (run !== undefined && run.cancelledAt === null) {
        run.cancelledAt = clock.now();
      }
      return Promise.resolve(outcome(runId));
    },
    // One placeholder per file, so each step shows its own (the real server serves a JPEG of the page).
    evidenceUrl: (_runId, file) => `data:image/svg+xml;utf8,${SCREENSHOT_PLACEHOLDER_ALT(file)}`,
    // The simulation has no server to fetch from: every step image of the report is the same example JPEG.
    readEvidenceImage: (_runId, _file, signal) =>
      signal.aborted ? Promise.reject(new DOMException("The report was cancelled.", "AbortError")) : Promise.resolve({ ok: true, dataUri: EXAMPLE_EVIDENCE_IMAGE }),
  };
}
