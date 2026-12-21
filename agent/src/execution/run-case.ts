import {
  MAX_ACTIONS_PER_CASE,
  MAX_ACTIONS_WITHOUT_ADVANCE,
  MAX_EVIDENCE_CHARS,
  MAX_HISTORY_ENTRIES,
  MAX_INTERPRETATION_CHARS,
  MAX_SNAPSHOT_CHARS,
  describeStep,
  isExpectStep,
  namesNeededBy,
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
  type VerifiedBy,
} from "../contract/index.js";
import type { OperationDeps } from "../chain/runner.js";
import { decideNextAction } from "./decide.js";
import type { BrowserDriver, DriverResult } from "./driver.js";
import { checkMainText, describePage, fold, groundCheck, isEvidenceOnPage, quotedRaw, withPageText } from "./grounding.js";
import { guarded } from "./guard.js";
import type { Redactor } from "./redaction.js";
import { caseText, expectedText, isCheckQuotedFrom, refuseRiskyAction } from "./safety.js";
import { checkAction, createTracker, describeMissing, isDrifting, missingSteps, progressView, registerTurn, type TurnOutcome } from "./tracker.js";
import { verifyExpectation } from "./verify-expectation.js";
import { absentReason, decideGiveUp, giveUpReason, overlayReported, pageWallOf, reachedGoalPlace, targetNotFoundGuidance } from "./persistence.js";

/** A line of the trace that is not a step of the browser: the expected result verified by interpretation, with no check to hang it on. */
interface VerifyNote {
  action: "verify_expected";
  advances: number;
  description: string;
}
const isVerifyNote = (step: ExecutionStep | VerifyNote): step is VerifyNote => step.action === "verify_expected";
/** The most quoted pieces of an expected result the runner adds a literal check for. */
const MAX_REQUIRED_LITERALS = 2;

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
  /**
   * What a model reads as the expected result, when it is not the case's own: an outline row runs with the values in its
   * expected result (the runner looks for the quoted ones itself), and the model reads the placeholders (G-14, X-27).
   */
  modelExpected?: string | null;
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
  const maskedCase = redactor.maskCase(ctx.modelExpected === undefined ? testCase : { ...testCase, expectedResult: ctx.modelExpected });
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
    step: ExecutionStep | VerifyNote,
    reason: string,
    outcome: {
      status: TraceEntry["status"];
      observed?: string;
      durationMs: number;
      takeScreenshot?: boolean;
      guidance?: string;
      /** How a check that ran was verified; for `semantic`, the quote of the page and the interpretation. */
      verification?: { verifiedBy: VerifiedBy; evidence?: string; interpretation?: string };
    },
  ): Promise<TraceEntry> => {
    const index = trace.length + 1;
    const description = isVerifyNote(step) ? step.description : describeStep(step);
    let screenshot: string | undefined;
    // An image after every EXECUTED step (X-54). It has its own time limit, apart from the step's, it is skipped at
    // once when the run was cancelled, and a failure only means "no image": it never changes the step (X-55).
    if (outcome.takeScreenshot === true && !ctx.signal.aborted) {
      const taken = await guarded(() => ctx.driver.screenshot(`${testCase.id}-step-${index}`), { signal: ctx.signal, timeoutMs: SCREENSHOT_TIMEOUT_MS });
      screenshot = taken.kind === "value" && taken.value.trim() !== "" ? taken.value.trim() : undefined;
    }
    const verification = outcome.verification;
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
      ...(isVerifyNote(step) ? {} : { step }),
      ...(verification === undefined ? {} : { verifiedBy: verification.verifiedBy }),
      ...(verification?.evidence === undefined ? {} : { evidence: verification.evidence.slice(0, MAX_EVIDENCE_CHARS) }),
      ...(verification?.interpretation === undefined ? {} : { interpretation: verification.interpretation.slice(0, MAX_INTERPRETATION_CHARS) }),
    });
    trace.push(entry);
    ctx.emit({
      type: "step_finished",
      caseId: testCase.id,
      index,
      status: entry.status,
      ...(entry.observed === undefined ? {} : { observed: entry.observed }),
      ...(entry.screenshot === undefined ? {} : { screenshot: entry.screenshot }),
      ...(entry.verifiedBy === undefined ? {} : { verifiedBy: entry.verifiedBy }),
      ...(entry.evidence === undefined ? {} : { evidence: entry.evidence }),
      ...(entry.interpretation === undefined ? {} : { interpretation: entry.interpretation }),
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
  const announce = (step: ExecutionStep | VerifyNote, reason: string) => {
    const index = trace.length + 1;
    const description = isVerifyNote(step) ? step.description : describeStep(step);
    ctx.emit(redactor.redactDeep({ type: "step_started", caseId: testCase.id, index, advances: step.advances, action: step.action, description, reason } as const));
  };

  /**
   * The page as the model reads it, from a driver snapshot: the address and title redacted of test data, and the text
   * with only the values (typed fields, free text of 4+ characters) masked: never the names of links, buttons or fields.
   */
  const observe = (value: { url: string; title: string; text: string; pageText?: string | undefined }) => {
    const url = redactor.redact(value.url).slice(0, 2000) || START_URL;
    const title = redactor.redact(value.title).slice(0, 300);
    const text = redactor.redactObservation(withHeader(value.text, url, title)).slice(0, MAX_SNAPSHOT_CHARS);
    // The visible text of the page is free text: masked of test data like a title (4+ characters).
    const pageText = redactor.redact(value.pageText ?? "");
    return { url, title, text, pageText };
  };

  /**
   * The checks of a `ready_to_check` decision. They end the case. Literal checks (the words are quoted in the case or
   * shown by the page) go through the driver, which decides them. An expected result that no literal text can prove
   * (intent, in prose, maybe in another language than the page) is verified by interpretation: ONE model call whose
   * `met: true` counts only with evidence that is a real piece of the page. A check whose words are nowhere is never
   * run: waiting for them would only end in a timeout.
   */
  const runChecks = async (checks: readonly CheckStep[], reason: string, page: { url: string; title: string; text: string; pageText?: string }): Promise<CaseResult> => {
    // What the page shows: the observation plus its plain visible text, for grounding and for the judge.
    const viewOf = (value: { text: string; pageText?: string | undefined }): string => withPageText(value.text, value.pageText, MAX_SNAPSHOT_CHARS);
    const expectedLabel = testCase.expectedResult?.trim() || testCase.title;
    const proposed = checks.map((check) => ({ check, ground: groundCheck(check, testCase, viewOf(page)) }));
    // What the person quoted in the expected result is verified LITERALLY, whatever the model proposed: the model cannot
    // dodge an exact message by checking something else and letting the expectation be judged by meaning.
    const quotedInExpected = quotedRaw(testCase.expectedResult ?? "").slice(0, MAX_REQUIRED_LITERALS);
    const addressed = new Set(proposed.filter((row) => row.ground.quoted).map((row) => fold(checkMainText(row.check))));
    const required = quotedInExpected
      .filter((literal) => ![...addressed].some((main) => main !== "" && fold(literal).includes(main)))
      .map((literal): { check: CheckStep; ground: { grounded: true; quoted: true } } => ({
        check: { action: "expect_visible", advances: tracker.total, target: { text: literal } },
        ground: { grounded: true, quoted: true },
      }));
    const rows = [...proposed, ...required];
    let firstFailure: TraceEntry | undefined;
    /** A literal check held and it is about the expected result (the person's own words, or words quoted from it). */
    let covered = false;
    let needsMeaning = false;
    const deferred: Array<{ check: CheckStep; why: string }> = [];

    for (const { check, ground } of rows) {
      if (ctx.signal.aborted) return blocked(ctx.interruption() ?? CANCELLED_REASON);
      if (!ground.grounded) {
        deferred.push({ check, why: ground.reason ?? "Its words are not in the case and not on the page." });
        continue;
      }
      announce(check, reason);
      const checkStart = performance.now();
      const outcome = await attempt(ctx, check, undefined);
      if (!outcome.ok && outcome.kind === "aborted") return blocked(ctx.interruption() ?? CANCELLED_REASON);
      const durationMs = Math.round(performance.now() - checkStart);
      if (!outcome.ok && outcome.kind === "blocked_navigation") {
        await record(check, reason, { status: "failed", observed: clip(failureText(outcome, check)), durationMs, takeScreenshot: true });
        return blockedWithLast(`Navigation to a host that is not allowed was aborted. ${clip(failureText(outcome, check))}`);
      }
      if (outcome.ok) {
        await record(check, reason, { status: "ok", durationMs, takeScreenshot: true, verification: { verifiedBy: "literal" } });
        if (ground.quoted || normalizedExpected === undefined || isCheckQuotedFrom(check, normalizedExpected)) covered = true;
        continue;
      }
      if (ground.quoted) {
        // The person's own words did not hold: a real failure, and it says what the page shows instead of only "timed out".
        const entry = await record(check, reason, {
          status: "failed",
          observed: clip(`${failureText(outcome, check)} The page shows: ${describePage(viewOf(page))}.`),
          durationMs,
          takeScreenshot: true,
          verification: { verifiedBy: "literal" },
        });
        firstFailure ??= entry;
      } else {
        // Visible when it was decided and gone when it was checked: not the person's words, so judge by meaning.
        await record(check, reason, {
          status: "refused",
          observed: "The text was no longer on the page when it was checked: the expected result is verified by interpretation.",
          durationMs,
        });
        needsMeaning = true;
      }
    }

    // The expected result needs a judgement by meaning only when no literal check covers it: nothing held that is the
    // person's own words (or words quoted from the expected result), or a check that was visible went away. An extra
    // check whose words are nowhere is not run and is not a reason to spend a model call when the case is covered.
    needsMeaning ||= !covered && firstFailure === undefined;
    const notRun = async (check: CheckStep, why: string) => {
      announce(check, reason);
      await record(check, reason, { status: "refused", observed: clip(`Not run: ${why}`), durationMs: 0 });
    };

    if (firstFailure !== undefined) {
      for (const { check, why } of deferred) await notRun(check, `${why} A check quoted from the case already failed.`);
    } else if (!needsMeaning) {
      for (const { check, why } of deferred) await notRun(check, `${why} The expected result is already verified by the other checks.`);
    } else {
      // The same page the loop saw; a fresh read first, so a page that was still loading is judged as it ended.
      let seen = page;
      const fresh = await guarded(() => ctx.driver.snapshot(), { signal: ctx.signal, timeoutMs: ctx.stepTimeoutMs });
      if (fresh.kind === "aborted") return blocked(ctx.interruption() ?? CANCELLED_REASON);
      if (fresh.kind === "value") seen = observe(fresh.value);

      const first = deferred[0]?.check;
      const subject: CheckStep | VerifyNote = first ?? {
        action: "verify_expected",
        advances: tracker.total,
        description: `Verify the expected result: ${clip(expectedLabel, 160)}`,
      };
      announce(subject, reason);
      const started = performance.now();
      const response = await verifyExpectation(
        {
          testCase: maskedCase,
          observation: { url: seen.url, title: seen.title, snapshot: viewOf(seen) },
          dataAuthorization: ctx.dataAuthorization,
          ...(ctx.model === undefined ? {} : { model: ctx.model }),
        },
        ctx.deps,
      );
      ctx.tally.modelCalls += 1;
      if (response.status === "completed") addUsage(ctx, response.meta.usage);
      if (ctx.signal.aborted) return blocked(ctx.interruption() ?? CANCELLED_REASON);
      const durationMs = Math.round(performance.now() - started);

      if (response.status !== "completed") {
        // No judgement is no evidence of a defect: the case is blocked, not failed.
        const why = response.status === "blocked" ? `The case was not sent to the model. ${response.requiredValidation.join(" ")}` : `The model could not verify it: ${response.error.message}`;
        await record(subject, reason, { status: "refused", observed: clip(`The expected result could not be verified by interpretation. ${why}`.trim()), durationMs });
        return blockedWithLast(`The expected result could not be verified by interpretation. ${why}`.trim());
      }
      const overBudget = ctx.budgetReason();
      const { met, evidence, reason: why } = response.verification;
      // The model can only pass the case with a quote that is really on the page: no quote, no pass.
      const onPage = met && isEvidenceOnPage(evidence, viewOf(seen));
      const interpretation = met && !onPage ? `The evidence quoted by the model is not on the page, so it does not count. ${why}` : why;
      const entry = await record(subject, reason, {
        status: onPage ? "ok" : "failed",
        durationMs,
        takeScreenshot: true,
        ...(onPage ? {} : { observed: clip(`Expected: "${expectedLabel}". ${interpretation} The page shows: ${describePage(viewOf(seen))}.`) }),
        verification: { verifiedBy: "semantic", evidence: onPage ? evidence : "", interpretation },
      });
      for (const { check } of deferred.slice(1)) await notRun(check, `its text is not on the page: the expected result was verified by interpretation in step ${entry.index}.`);
      if (overBudget !== undefined) return blockedWithLast(overBudget);
      if (!onPage) {
        return finalize({
          caseId: testCase.id,
          title: testCase.title,
          verdict: "failed",
          trace,
          failure: {
            stepIndex: entry.index,
            caseStep: typeof subject.advances === "number" ? subject.advances : tracker.total,
            description: entry.description,
            expected: expectedLabel,
            observed: entry.observed ?? interpretation,
            ...(entry.screenshot === undefined ? {} : { screenshot: entry.screenshot }),
          },
          durationMs: elapsed(),
        });
      }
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
  };

  // 0. The steps name the data they type (`{{usuario}}`): a name with no value ends the case here, naming it, before the
  // browser opens and before any model call is spent. The person gives the value in «Datos de prueba».
  const needed = namesNeededBy(testCase).filter((name) => (ctx.testData[name] ?? "").trim() === "");
  if (needed.length > 0) {
    return blocked(`Faltan los datos de prueba que usan los pasos del caso: ${needed.map((name) => `{{${name}}}`).join(", ")}. Escriba un valor para cada uno en «Datos de prueba».`);
  }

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
    const { url, title, text, pageText } = observe(snapshot.value);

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
      // X-52: every step of the case has to be worked on before the agent may check. Otherwise the whole decision is
      // refused and the agent is told why. (A check no longer has to quote the expected result: that was the rule
      // that forced a prose expectation, maybe in another language than the page, into a literal text search.)
      const missing = missingSteps(tracker, decision.checks.map((check) => check.advances));
      if (missing.length > 0) {
        const refusal = `The checks were refused: case steps still not worked on: ${describeMissing(missing, testCase.steps)}. Work on them in order before asking to check, or answer cannot_continue.`;
        for (const check of decision.checks) {
          announce(check, reason);
          await record(check, reason, { status: "refused", observed: refusal, durationMs: 0 });
        }
        registerOutcome({ kind: "wasted" });
        consecutiveFailures += 1;
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) return blockedWithLast("Three consecutive decisions failed or were refused.");
        continue;
      }
      return runChecks(decision.checks, reason, { url, title, text, pageText });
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
