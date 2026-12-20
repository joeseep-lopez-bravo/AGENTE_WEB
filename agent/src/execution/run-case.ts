import {
  MAX_ACTIONS_PER_CASE,
  MAX_ACTIONS_WITHOUT_ADVANCE,
  MAX_HISTORY_ENTRIES,
  MAX_SNAPSHOT_CHARS,
  describeStep,
  isExpectStep,
  placeholderName,
  placeholdersOf,
  resolveStepUrl,
  type ActionStep,
  type CaseResult,
  type CheckStep,
  type DataAuthorization,
  type ExecutionStep,
  type HistoryEntry,
  type RunEvent,
  type TestCase,
  type TraceEntry,
} from "../contract/index.js";
import type { OperationDeps } from "../chain/runner.js";
import { decideNextAction } from "./decide.js";
import type { BrowserDriver, DriverResult } from "./driver.js";
import { guarded } from "./guard.js";
import type { Redactor } from "./redaction.js";
import {
  EXPECTED_RESULT_REFUSAL,
  caseText,
  expectedText,
  isCheckQuotedFrom,
  refuseRiskyAction,
  refuseUngroundedCheck,
} from "./safety.js";
import { checkAction, createTracker, describeMissing, isDrifting, missingSteps, progressView, registerTurn, type TurnOutcome } from "./tracker.js";
import { absentReason, decideGiveUp, giveUpReason, overlayReported, pageWallOf, reachedGoalPlace, targetNotFoundGuidance } from "./persistence.js";

/** Extra time the runner waits past the step limit for the driver to report on its own before it gives up. */
const STEP_TIMEOUT_GRACE_MS = 1000;
const SCREENSHOT_TIMEOUT_MS = 5000;
const MAX_OBSERVED_LENGTH = 500;
const MAX_HISTORY_OBSERVED_LENGTH = 300;
const MAX_CONSECUTIVE_FAILURES = 3;
const CANCELLED_REASON = "The run was cancelled before this case finished.";
/** Every case starts on the base page: the agent decides everything after it. */
const START_URL = "/";

type Usage = { promptTokens: number; completionTokens: number; totalTokens: number };

/** Everything one case needs from the run. Built once by `runCases`. */
export interface RunContext {
  driver: BrowserDriver;
  /** Carries the run signal, so cancelling the run also stops an ICA call in flight. */
  deps: OperationDeps;
  signal: AbortSignal;
  baseUrl: string;
  model: string | undefined;
  dataAuthorization: DataAuthorization;
  testData: Readonly<Record<string, string>>;
  /** Names the agent may use. Names only: values never leave `testData`. */
  placeholders: readonly string[];
  /** Pages the optional exploration read: address and title only, already masked. */
  siteMap: readonly { url: string; title: string }[];
  redactor: Redactor;
  stepTimeoutMs: number;
  /** Why the run stopped early (cancelled, out of time), or undefined while it goes on. */
  interruption(): string | undefined;
  /** Why the run ran out of tokens, or undefined while the budget lasts. */
  budgetReason(): string | undefined;
  emit(event: RunEvent): void;
  tally: { modelCalls: number; usage: Usage | undefined };
}

type Attempt = DriverResult | { ok: false; kind: "aborted" };

function addUsage(ctx: RunContext, usage: Usage | undefined): void {
  if (usage === undefined) return;
  const total = ctx.tally.usage;
  ctx.tally.usage =
    total === undefined
      ? { ...usage }
      : {
          promptTokens: total.promptTokens + usage.promptTokens,
          completionTokens: total.completionTokens + usage.completionTokens,
          totalTokens: total.totalTokens + usage.totalTokens,
        };
}

const clip = (text: string, max = MAX_OBSERVED_LENGTH) => (text.length > max ? `${text.slice(0, max)}...` : text);
const clean = (text: string) => text.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();

/** The final value of a fill/select: the literal, or the test data the placeholder names. */
function resolveValue(step: ExecutionStep, testData: Readonly<Record<string, string>>): string | undefined {
  if (step.action !== "fill" && step.action !== "select") return undefined;
  const name = placeholderName(step.value);
  return name === undefined ? step.value : testData[name];
}

async function attempt(ctx: RunContext, step: ExecutionStep | { action: "open"; url: string }, value: string | undefined): Promise<Attempt> {
  const timeoutMs = ctx.stepTimeoutMs;
  const call = (): Promise<DriverResult> => {
    if (step.action !== "goto" && step.action !== "open") {
      return ctx.driver.perform(step, value === undefined ? { timeoutMs } : { value, timeoutMs });
    }
    const resolved = resolveStepUrl(step.url, ctx.baseUrl);
    return resolved.ok
      ? ctx.driver.open(resolved.url, { timeoutMs })
      : Promise.resolve({ ok: false, kind: "blocked_navigation", observed: resolved.reason });
  };
  const outcome = await guarded(call, { signal: ctx.signal, timeoutMs: timeoutMs + STEP_TIMEOUT_GRACE_MS });
  switch (outcome.kind) {
    case "aborted":
      return { ok: false, kind: "aborted" };
    case "timeout":
      return { ok: false, kind: "error", observed: "The step did not finish within the time limit." };
    case "threw":
      return { ok: false, kind: "error", observed: outcome.message };
    case "value":
      return outcome.value;
  }
}

function failureText(result: Extract<DriverResult, { ok: false }>, step: ExecutionStep): string {
  if (result.observed !== undefined && result.observed.trim() !== "") return result.observed;
  if (result.kind === "target_not_found") return "The target was not found on the page.";
  if (result.kind === "check_failed") return isExpectStep(step) ? "The check did not hold." : "The step did not hold.";
  return "The step failed.";
}

/** The observation as the model reads it: it always starts with the address and the title. */
function withHeader(text: string, url: string, title: string): string {
  return text.startsWith("URL: ") ? text : `URL: ${url}\nTITLE: ${title}\n${text}`;
}

const sameActionKey = (url: string, step: ActionStep): string => `${url}\n${JSON.stringify(step)}`;

/**
 * Runs one case as an observe, decide, act loop (X-38 to X-47). Each turn: read the page, ask the model for ONE
 * action, refuse it if it is risky, repeated or an ungrounded check, otherwise perform it through the driver and read
 * the page again. The verdict comes only from the driver's results for the checks the runner accepted (X-10, X-41):
 * `passed` when at least one accepted check ran and all held, `failed` when the agent reached the place and a check
 * did not hold, `blocked` when it could not reach it (cannot continue, a loop, the limit, a bot wall, an unreachable
 * app, the budget, a cancel). Never throws.
 */
export async function runCase(ctx: RunContext, testCase: TestCase, position: number, totalCases: number): Promise<CaseResult> {
  const startedAt = performance.now();
  const elapsed = () => Math.round(performance.now() - startedAt);
  const { redactor } = ctx;
  const trace: TraceEntry[] = [];
  const history: HistoryEntry[] = [];
  const proposed = new Set<string>();
  const normalizedCase = caseText(testCase);
  const normalizedExpected = expectedText(testCase);
  const maskedCase = redactor.maskCase(testCase);
  let consecutiveFailures = 0;
  // Refused `cannot_continue` answers in a row (X-69). Any other decision starts the count again.
  let giveUps = 0;
  let tracker = createTracker(testCase.steps.length);

  ctx.emit({ type: "case_started", caseId: testCase.id, title: testCase.title, position, totalCases });
  ctx.emit({ type: "case_progress", caseId: testCase.id, reached: 0, total: tracker.total });

  const finalize = (result: Omit<CaseResult, "reached" | "totalSteps">): CaseResult => {
    const safe = redactor.redactDeep({ ...result, reached: tracker.highest, totalSteps: tracker.total });
    ctx.emit({ type: "case_finished", caseId: testCase.id, result: safe });
    return safe;
  };
  /** Counts the turn in the tracker and says so when the case reached a new step. */
  const registerOutcome = (outcome: TurnOutcome) => {
    const before = tracker.highest;
    tracker = registerTurn(tracker, outcome);
    if (tracker.highest !== before) ctx.emit({ type: "case_progress", caseId: testCase.id, reached: tracker.highest, total: tracker.total });
  };
  const lastTried = (): string => {
    const last = trace.at(-1);
    return last === undefined ? "nothing yet" : `${last.description} (${last.status})`;
  };
  const blocked = (reason: string): CaseResult =>
    finalize({ caseId: testCase.id, title: testCase.title, verdict: "blocked", reason, trace, durationMs: elapsed() });
  const blockedWithLast = (reason: string): CaseResult => blocked(`${reason} Last tried: ${lastTried()}.`);
  const stopped = (): CaseResult | undefined => {
    const interruption = ctx.interruption();
    if (interruption !== undefined || ctx.signal.aborted) return blocked(interruption ?? CANCELLED_REASON);
    const budget = ctx.budgetReason();
    return budget === undefined ? undefined : blockedWithLast(budget);
  };

  /** Records one proposal in the trace, says it live and keeps it in the history the model reads. */
  const record = async (
    step: ExecutionStep,
    reason: string,
    outcome: { status: TraceEntry["status"]; observed?: string; durationMs: number; takeScreenshot?: boolean; guidance?: string },
  ): Promise<TraceEntry> => {
    const index = trace.length + 1;
    const description = describeStep(step);
    let screenshot: string | undefined;
    // An image after every EXECUTED step (X-54). It has its own time limit, apart from the step's, it is skipped at
    // once when the run was cancelled, and a failure only means "no image": it never changes the step (X-55).
    if (outcome.takeScreenshot === true && !ctx.signal.aborted) {
      const taken = await guarded(() => ctx.driver.screenshot(`${testCase.id}-step-${index}`), { signal: ctx.signal, timeoutMs: SCREENSHOT_TIMEOUT_MS });
      screenshot = taken.kind === "value" && taken.value.trim() !== "" ? taken.value.trim() : undefined;
    }
    const entry: TraceEntry = redactor.redactDeep({
      index,
      advances: step.advances,
      action: step.action,
      description,
      reason,
      status: outcome.status,
      durationMs: outcome.durationMs,
      ...(outcome.observed === undefined ? {} : { observed: outcome.observed }),
      ...(screenshot === undefined ? {} : { screenshot }),
      step,
    });
    trace.push(entry);
    ctx.emit({
      type: "step_finished",
      caseId: testCase.id,
      index,
      status: entry.status,
      ...(entry.observed === undefined ? {} : { observed: entry.observed }),
      ...(entry.screenshot === undefined ? {} : { screenshot: entry.screenshot }),
    });
    history.push({
      action: entry.description,
      advances: entry.advances,
      reason: clean(entry.reason).slice(0, 300) || "-",
      outcome: entry.status === "ok" ? "ok" : "failed",
      // What the driver said, then what to try (X-70): the model reads both, the trace keeps only what the driver said.
      ...(entry.observed === undefined && outcome.guidance === undefined
        ? {}
        : { observed: clip(clean(`${entry.observed ?? ""} ${redactor.redact(outcome.guidance ?? "")}`), MAX_HISTORY_OBSERVED_LENGTH) }),
    });
    return entry;
  };
  /** A refused `cannot_continue` is a note in the trace (X-69): live, visible, and never a failed action. */
  const recordGiveUpNote = (reason: string, guidance: string) => {
    const index = trace.length + 1;
    const description = "The agent wanted to give up";
    ctx.emit(redactor.redactDeep({ type: "step_started", caseId: testCase.id, index, advances: "obstacle", action: "give_up", description, reason } as const));
    const entry: TraceEntry = redactor.redactDeep({
      index,
      advances: "obstacle",
      action: "give_up",
      description,
      reason,
      status: "refused",
      durationMs: 0,
      observed: guidance,
    } as const);
    trace.push(entry);
    ctx.emit({ type: "step_finished", caseId: testCase.id, index, status: "refused", observed: guidance });
    history.push({ action: "(wanted to give up)", reason: clean(entry.reason).slice(0, 300) || "-", outcome: "failed", observed: clip(clean(guidance), MAX_HISTORY_OBSERVED_LENGTH) });
  };
  const announce = (step: ExecutionStep, reason: string) => {
    const index = trace.length + 1;
    ctx.emit(redactor.redactDeep({ type: "step_started", caseId: testCase.id, index, advances: step.advances, action: step.action, description: describeStep(step), reason } as const));
  };

  // 1. Every case starts from a clean session on the base page.
  const reset = await guarded(() => ctx.driver.reset(), { signal: ctx.signal, timeoutMs: ctx.stepTimeoutMs });
  if (ctx.signal.aborted) return blocked(ctx.interruption() ?? CANCELLED_REASON);
  if (reset.kind !== "value") return blocked("The browser could not be prepared for the case.");
  const opened = await attempt(ctx, { action: "open", url: START_URL }, undefined);
  if (!opened.ok) {
    if (opened.kind === "aborted") return blocked(ctx.interruption() ?? CANCELLED_REASON);
    const reason =
      opened.kind === "blocked_navigation"
        ? `Navigation to a host that is not allowed was aborted. ${clip(opened.observed ?? "")}`.trim()
        : `The app could not be reached. ${clip(opened.observed ?? "")}`.trim();
    return blocked(reason);
  }

  // 2. The loop. Every turn that proposes something counts toward the limit, whether it ran or was refused.
  for (let turn = 1; turn <= MAX_ACTIONS_PER_CASE; turn += 1) {
    const early = stopped();
    if (early !== undefined) return early;
    // Drift guard (X-51): actions went by and the case did not reach a new step.
    if (isDrifting(tracker)) {
      return blockedWithLast(
        `El agente no avanza hacia el caso: ${MAX_ACTIONS_WITHOUT_ADVANCE} acciones sin llegar a un paso nuevo (va por el paso ${tracker.highest} de ${tracker.total}).`,
      );
    }

    const snapshot = await guarded(() => ctx.driver.snapshot(), { signal: ctx.signal, timeoutMs: ctx.stepTimeoutMs });
    if (snapshot.kind === "aborted") return blocked(ctx.interruption() ?? CANCELLED_REASON);
    if (snapshot.kind !== "value") return blockedWithLast("The page could not be read.");
    const currentUrl = snapshot.value.url;
    const url = redactor.redact(snapshot.value.url).slice(0, 2000) || START_URL;
    const title = redactor.redact(snapshot.value.title).slice(0, 300);
    // A snapshot taken after typing can show what was typed: the values are removed before it reaches the model.
    // Only values (typed fields, free text of 4+ characters): the names of links, buttons and fields are never touched.
    const text = redactor.redactObservation(withHeader(snapshot.value.text, url, title)).slice(0, MAX_SNAPSHOT_CHARS);

    const response = await decideNextAction(
      {
        testCase: maskedCase,
        placeholders: ctx.placeholders,
        observation: { url, title, snapshot: text },
        history: history.slice(-MAX_HISTORY_ENTRIES),
        remainingActions: MAX_ACTIONS_PER_CASE - turn + 1,
        progress: progressView(tracker),
        ...(history.length === 0 && ctx.siteMap.length > 0 ? { siteMap: ctx.siteMap } : {}),
        dataAuthorization: ctx.dataAuthorization,
        ...(ctx.model === undefined ? {} : { model: ctx.model }),
      },
      ctx.deps,
    );
    ctx.tally.modelCalls += 1;
    if (response.status === "completed") addUsage(ctx, response.meta.usage);
    if (ctx.signal.aborted) return blocked(ctx.interruption() ?? CANCELLED_REASON);
    const overBudget = ctx.budgetReason();
    if (overBudget !== undefined) return blockedWithLast(overBudget);

    if (response.status === "blocked") {
      return blocked(`The case was not sent to the model. ${response.requiredValidation.join(" ")}`.trim());
    }
    if (response.status === "failed") {
      if (response.error.code !== "invalid_model_output") return blocked(`The model could not decide: ${response.error.message}`);
      // A reply that stayed invalid after its repair is a failed decision, like a refused one: the loop goes on.
      history.push({ action: "(no valid decision)", reason: "-", outcome: "failed", observed: "The reply was not a valid decision." });
      registerOutcome({ kind: "wasted" });
      consecutiveFailures += 1;
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        return blockedWithLast("Three consecutive decisions failed or were refused.");
      }
      continue;
    }

    const { decision } = response;
    const reason = clean(decision.reason);
    if (decision.kind !== "cannot_continue") giveUps = 0;

    if (decision.kind === "cannot_continue") {
      // X-69: a robot wall, a site error page or enough tries end the case at once; otherwise the agent is sent back to
      // work (twice) with the ways it has not tried yet, and a refusal is a note, not a failed action.
      const verdict = decideGiveUp({ trace, tracker, observation: text, refused: giveUps });
      if (!verdict.accept) {
        giveUps += 1;
        recordGiveUpNote(reason, verdict.guidance);
        continue;
      }
      const wall = pageWallOf(text);
      // X-72: it got to the place of the case and what the case needs is not there: that is a defect to look at, not a block.
      if (wall === undefined && reachedGoalPlace(tracker)) {
        const last = [...trace].reverse().find((entry) => entry.status !== "refused");
        return finalize({
          caseId: testCase.id,
          title: testCase.title,
          verdict: "failed",
          reason: absentReason(reason, tracker),
          trace,
          failure: {
            stepIndex: last?.index ?? 1,
            caseStep: Math.max(1, tracker.highest),
            description: "Reached the place of the case, but what the case needs is not there",
            expected: testCase.expectedResult ?? testCase.title,
            observed: `The agent reported: ${reason}`,
            ...(last?.screenshot === undefined ? {} : { screenshot: last.screenshot }),
          },
          durationMs: elapsed(),
        });
      }
      const why = wall === "robot" ? " La página parece una verificación de robots (CAPTCHA)." : wall === "site_error" ? " La página muestra un error del sitio." : "";
      return blocked(`${giveUpReason(reason, trace)}${why}`);
    }

    if (decision.kind === "ready_to_check") {
      const accepted: CheckStep[] = [];
      for (const check of decision.checks) {
        const refusal = refuseUngroundedCheck(check, normalizedCase);
        if (refusal === undefined) {
          accepted.push(check);
          continue;
        }
        announce(check, reason);
        await record(check, reason, { status: "refused", observed: refusal, durationMs: 0 });
      }
      if (accepted.length === 0) {
        registerOutcome({ kind: "wasted" });
        consecutiveFailures += 1;
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) return blockedWithLast("Three consecutive decisions failed or were refused.");
        continue;
      }

      // X-52: every step of the case has to be worked on before the agent may check, and at least one check must be
      // quoted from the expected result, so a trivial check cannot make the case pass. Otherwise the whole decision
      // is refused and the agent is told why.
      const missing = missingSteps(tracker, accepted.map((check) => check.advances));
      const refusal =
        missing.length > 0
          ? `The checks were refused: case steps still not worked on: ${describeMissing(missing, testCase.steps)}. Work on them in order before asking to check, or answer cannot_continue.`
          : normalizedExpected !== undefined && !accepted.some((check) => isCheckQuotedFrom(check, normalizedExpected))
            ? EXPECTED_RESULT_REFUSAL(testCase.expectedResult ?? "")
            : undefined;
      if (refusal !== undefined) {
        for (const check of accepted) {
          announce(check, reason);
          await record(check, reason, { status: "refused", observed: refusal, durationMs: 0 });
        }
        registerOutcome({ kind: "wasted" });
        consecutiveFailures += 1;
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) return blockedWithLast("Three consecutive decisions failed or were refused.");
        continue;
      }

      // The driver decides each accepted check against the real page; the model never does (X-10).
      let firstFailure: TraceEntry | undefined;
      for (const check of accepted) {
        if (ctx.signal.aborted) return blocked(ctx.interruption() ?? CANCELLED_REASON);
        announce(check, reason);
        const checkStart = performance.now();
        const outcome = await attempt(ctx, check, undefined);
        if (!outcome.ok && outcome.kind === "aborted") return blocked(ctx.interruption() ?? CANCELLED_REASON);
        if (!outcome.ok && outcome.kind === "blocked_navigation") {
          await record(check, reason, { status: "failed", observed: clip(failureText(outcome, check)), durationMs: Math.round(performance.now() - checkStart), takeScreenshot: true });
          return blockedWithLast(`Navigation to a host that is not allowed was aborted. ${clip(failureText(outcome, check))}`);
        }
        const entry = await record(check, reason, {
          status: outcome.ok ? "ok" : "failed",
          ...(outcome.ok ? {} : { observed: clip(failureText(outcome, check)) }),
          durationMs: Math.round(performance.now() - checkStart),
          takeScreenshot: true,
        });
        if (!outcome.ok) firstFailure ??= entry;
      }
      if (firstFailure === undefined) {
        return finalize({ caseId: testCase.id, title: testCase.title, verdict: "passed", trace, durationMs: elapsed() });
      }
      return finalize({
        caseId: testCase.id,
        title: testCase.title,
        verdict: "failed",
        trace,
        failure: {
          stepIndex: firstFailure.index,
          caseStep: typeof firstFailure.advances === "number" ? firstFailure.advances : 1,
          description: firstFailure.description,
          expected: firstFailure.description,
          observed: firstFailure.observed ?? "The check did not hold.",
          ...(firstFailure.screenshot === undefined ? {} : { screenshot: firstFailure.screenshot }),
        },
        durationMs: elapsed(),
      });
    }

    // decision.kind === "act"
    const { step } = decision;
    const key = sameActionKey(currentUrl, step);
    // A scroll or a pop-up dismissal can be asked for twice on the same page: both are bounded by their own limits.
    const repeatable = step.action === "scroll" || step.action === "dismiss_overlay";
    if (!repeatable && proposed.has(key)) {
      announce(step, reason);
      await record(step, reason, { status: "refused", observed: "The same action on the same page was already proposed.", durationMs: 0 });
      return blockedWithLast("The agent repeated the same action on the same page.");
    }
    proposed.add(key);

    const refusal = refuseRiskyAction(step, normalizedCase);
    const offSite = step.action === "goto" ? resolveStepUrl(step.url, ctx.baseUrl) : undefined;
    // What the action is for must follow the case: the current or the next step, and few obstacles (X-50).
    const offTrack = checkAction(tracker, step, testCase.steps);
    const refused =
      refusal ?? (offSite !== undefined && !offSite.ok ? `The step was refused: ${offSite.reason}` : undefined) ?? (offTrack.ok ? undefined : offTrack.reason);
    if (refused !== undefined) {
      announce(step, reason);
      await record(step, reason, { status: "refused", observed: refused, durationMs: 0 });
      registerOutcome({ kind: "wasted" });
      consecutiveFailures += 1;
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) return blockedWithLast("Three consecutive decisions failed or were refused.");
      continue;
    }

    const missing = placeholdersOf(step).filter((name) => (ctx.testData[name] ?? "").trim() === "");
    if (missing.length > 0) {
      return blockedWithLast(`Missing test data for: ${missing.map((name) => `{{${name}}}`).join(", ")}. Provide a value for each one.`);
    }

    announce(step, reason);
    const actionStart = performance.now();
    const outcome = await attempt(ctx, step, resolveValue(step, ctx.testData));
    if (!outcome.ok && outcome.kind === "aborted") return blocked(ctx.interruption() ?? CANCELLED_REASON);
    const durationMs = Math.round(performance.now() - actionStart);
    if (outcome.ok) {
      await record(step, reason, { status: "ok", durationMs, takeScreenshot: true, ...(outcome.observed === undefined ? {} : { observed: clip(outcome.observed) }) });
      registerOutcome({ kind: "action", advances: step.advances, worked: true, action: step.action });
      consecutiveFailures = 0;
      continue;
    }

    const observed = clip(failureText(outcome, step));
    await record(step, reason, {
      status: "failed",
      observed,
      durationMs,
      takeScreenshot: true,
      ...(outcome.kind === "target_not_found" ? { guidance: targetNotFoundGuidance(overlayReported(text)) } : {}),
    });
    registerOutcome({ kind: "action", advances: step.advances, worked: false, action: step.action });
    if (outcome.kind === "blocked_navigation") {
      return blockedWithLast(`Navigation to a host that is not allowed was aborted. ${observed}`);
    }
    // A page that cannot be opened means the app is unreachable, not that the agent chose badly.
    if (outcome.kind === "error" && step.action === "goto") return blockedWithLast(`The app could not be reached. ${observed}`);
    consecutiveFailures += 1;
    if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) return blockedWithLast("Three consecutive actions failed or were refused.");
  }

  return blockedWithLast(`The limit of ${MAX_ACTIONS_PER_CASE} actions was reached without getting to the expected result.`);
}
