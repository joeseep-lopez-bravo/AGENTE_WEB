import type { CompletedResponse, ImproveCompleted, ImproveRequest, ReviewRequest, VerifyRequest } from "@contract";
import {
  EMPTY_CHAIN,
  analysisOf,
  buildCasesRequest,
  buildImproveRequest,
  buildImprovedStoryRequest,
  buildVerifyRequest,
  hasCases,
  identifyNewProblems,
  improvementBasis,
  isImprovementCurrent,
  mergeCases,
  reviewWithCases,
  type CasesKind,
  type ChainState,
  type ClosedBy,
  type StepFailure,
  type Verification,
} from "../domain/chain";
import { computeStoryClosure, closureFingerprint, isClosureConfirmed } from "../domain/closure";
import { BLOCKED_REASON_LABEL, CASES_STEP_LABEL, IMPROVEMENT_STEP_LABEL } from "../domain/labels";
import {
  draftToRequest,
  CLARIFIED_CONTEXT_LIMIT,
  emptyDraft,
  requestToDraft,
  type RequestDraft,
} from "../domain/input";
import {
  applyReviewAction,
  createReviewState,
  hasReviewDecisions,
  type ReviewAction,
  type ReviewDecision,
  type ReviewState,
} from "../domain/reviewState";
import { collectAskedQuestions, summarizeCounts, withRoundContext, type RoundCounts } from "../domain/rounds";
import type { BlockedReason, FailureInfo, ImproveOutcome, ReviewOutcome, VerifyOutcome } from "./executeReview";

/** Hard stop for a review call (W-08). Provisional. */
export const MAX_WAIT_MS = 7 * 60 * 1000;

/** Expected duration shown while waiting (W-06), in seconds. */
export const EXPECTED_WAIT_SECONDS = { min: 30, max: 70 } as const;

/** Expected duration of each step of an improvement run (CH-12), in seconds. Provisional. */
export const EXPECTED_IMPROVEMENT_STEP_SECONDS = { min: 45, max: 90 } as const;

interface SessionBase {
  /** The form content. Kept intact in every phase (W-07, AC-W11). */
  readonly draft: RequestDraft;
  /**
   * Identifies the current run. Results carrying an older id (after a cancel,
   * timeout, retry or new review) are ignored.
   */
  readonly runId: number;
  /**
   * Review round of the current or last run (W-35): 1 for a first review, plus one for
   * each "review again". Reset by `new_review`.
   */
  readonly round: number;
  /** Counts of the previous round, to show what changed. `null` in round 1. */
  readonly previousCounts: RoundCounts | null;
  /**
   * The setting of CH-48: generate the cases by itself when nothing is left open. In memory only; it
   * survives rounds and "Nueva revisión" and is never saved.
   */
  readonly autoCases: boolean;
}

/**
 * What a run is doing. A `review` is an analysis round; `improve` is the improvement chain, two
 * calls in sequence from one user action (step 1 "improving", step 2 "verifying"); `cases` asks
 * for the test cases of the story.
 */
export type ProcessingJob =
  | { readonly kind: "review" }
  | {
      readonly kind: "improve";
      readonly step: "improving";
      readonly improveRequest: ImproveRequest;
      /** What the proposal is built from, to tell later whether it is out of date. */
      readonly basis: string;
    }
  | {
      readonly kind: "improve";
      readonly step: "verifying";
      readonly improved: ImproveCompleted;
      readonly verifyRequest: VerifyRequest;
      readonly basis: string;
    }
  | { readonly kind: "cases"; readonly casesKind: CasesKind; readonly closedBy: ClosedBy };

export interface InputState extends SessionBase {
  readonly phase: "input";
  /** True after a failed submit attempt: the UI then shows the inline errors. */
  readonly showErrors: boolean;
}

export interface ProcessingState extends SessionBase {
  readonly phase: "processing";
  /**
   * The request being sent: the story under review for a `review` or `improve` job, the cases
   * request for a `cases` job.
   */
  readonly request: ReviewRequest;
  /** Clock time (ms) at which the wait started, for the elapsed counter. */
  readonly startedAt: number;
  /**
   * While anything but a first review runs: the result it was started from. Cancelling, or
   * going back after a failure, returns to it untouched. `null` for a first review.
   */
  readonly resumeTo: CompletedState | null;
  readonly job: ProcessingJob;
}

export interface CompletedState extends SessionBase {
  readonly phase: "completed";
  readonly request: ReviewRequest;
  /**
   * The analysis, with the cases merged in once they were generated (see `mergeCases`). An
   * `analysis` response carries no test cases.
   */
  readonly response: CompletedResponse;
  readonly review: ReviewState;
  /** What came after the analysis: improvement, verification, closure and cases. */
  readonly chain: ChainState;
  /** Bumped by each review change; compared with `exportedRevision`. */
  readonly revision: number;
  readonly exportedRevision: number;
  /**
   * True once the automatic generation of cases was started for this result (CH-48). Set before the run
   * starts, so the result a cancelled or failed run returns to carries it and never starts again. A new
   * round or a new verification is a new result and begins with it false.
   */
  readonly autoCasesAttempted: boolean;
}

export interface BlockedState extends SessionBase {
  readonly phase: "blocked";
  readonly request: ReviewRequest;
  readonly reason: BlockedReason;
  readonly requiredValidation: readonly string[];
  /** The result the run started from; `back_to_input` returns to it. `null` for a first review. */
  readonly resumeTo: CompletedState | null;
  readonly job: ProcessingJob;
}

export interface FailedState extends SessionBase {
  readonly phase: "failed";
  readonly request: ReviewRequest;
  readonly error: FailureInfo;
  /** The result the run started from; `back_to_input` returns to it. `null` for a first review. */
  readonly resumeTo: CompletedState | null;
  /** The run that failed, so `retry` repeats it. */
  readonly job: ProcessingJob;
}

export type SessionState =
  | InputState
  | ProcessingState
  | CompletedState
  | BlockedState
  | FailedState;

export type SessionAction =
  /** Replaces the draft (typing, loading an example, importing). Only in `input`. */
  | { readonly type: "draft_changed"; readonly draft: RequestDraft }
  /** Validates the draft and starts a review. Ignored unless in `input`. */
  | { readonly type: "submit"; readonly now: number }
  /** Resubmits the same run after a retryable failure. */
  | { readonly type: "retry"; readonly now: number }
  /**
   * "Apply answers and review again" (W-33): from `completed`, sends `request` (normally
   * the result of `buildClarifiedRequest`) as the next round. It is validated like a
   * submit and ignored when invalid.
   */
  | { readonly type: "start_next_round"; readonly request: ReviewRequest; readonly now: number }
  /**
   * "Proponer historia mejorada" (CH-11): from `completed`, runs the improvement chain with the
   * request `buildImproveRequest` describes. Ignored while no question is answered.
   */
  | { readonly type: "start_improvement"; readonly now: number }
  /** Repeats step 2 of the chain when it failed and the improved story is kept as not verified (AC-C5). */
  | { readonly type: "retry_verification"; readonly now: number }
  /**
   * "Revisar esta historia mejorada" (CH-17): a new analysis round whose story is the improved one.
   * Ignored without an improvement.
   */
  | { readonly type: "review_improved_story"; readonly now: number }
  /**
   * Asks for the test cases (CH-27, CH-29). `closed` is refused unless the human confirmed the
   * closure and nothing changed since; `provisional` is always allowed. Nothing is ever generated
   * without this action (AC-C12).
   */
  | { readonly type: "generate_cases"; readonly kind: CasesKind; readonly now: number }
  /** The human closes the story (CH-23). Ignored unless the closure is ready. */
  | { readonly type: "confirm_closure" }
  /** Turns the automatic generation of cases (CH-48) on or off. Allowed in any phase. */
  | { readonly type: "set_auto_cases"; readonly enabled: boolean }
  /**
   * The automatic generation of CH-48: asks for the cases of a closed story with no human confirmation. Ignored
   * unless `isAutoCasesDue`. The controller dispatches it right after a round or a verification ends.
   */
  | { readonly type: "start_auto_cases"; readonly now: number }
  /** Takes the human's closure back. */
  | { readonly type: "revoke_closure" }
  /** The human's call on a problem verification found (`NP-nnn`); `rejected` means "not a problem". */
  | { readonly type: "set_new_problem_decision"; readonly id: string; readonly decision: ReviewDecision }
  /**
   * Stops waiting. A first review goes back to the form with the data intact; any other run
   * goes back to the previous result.
   */
  | { readonly type: "cancel" }
  /** The maximum wait elapsed. */
  | { readonly type: "timeout"; readonly runId: number }
  /** The outcome of a `review` or `cases` job. */
  | { readonly type: "outcome_received"; readonly runId: number; readonly outcome: ReviewOutcome }
  /** Step 1 of the chain. On success the run moves to step 2 with a new run id. */
  | { readonly type: "improve_outcome_received"; readonly runId: number; readonly outcome: ImproveOutcome }
  /** Step 2 of the chain. A failure keeps the improved story as not verified. */
  | { readonly type: "verify_outcome_received"; readonly runId: number; readonly outcome: VerifyOutcome }
  /** From `failed` or `blocked`: edit the input again, or, after a failed run, return to the previous result. */
  | { readonly type: "back_to_input" }
  | { readonly type: "review"; readonly action: ReviewAction }
  | { readonly type: "mark_exported" }
  /** Clears everything. The UI asks for confirmation first (W-24). */
  | { readonly type: "new_review" };

export function initialSessionState(draft: RequestDraft = emptyDraft(), autoCases = false): InputState {
  return { phase: "input", draft, runId: 0, round: 1, previousCounts: null, autoCases, showErrors: false };
}

/**
 * CH-48: true when a result calls for the automatic generation of cases. The setting is on, the closure is
 * ready, the assessment is not `not_testable`, no cases exist for the result and the generation was not started
 * for it before. The caller decides when to ask: only after a round or a verification ends, never because an
 * answer was typed.
 */
export function isAutoCasesDue(state: SessionState): boolean {
  return (
    state.phase === "completed" &&
    state.autoCases &&
    !state.autoCasesAttempted &&
    state.response.assessment !== "not_testable" &&
    !hasCases(state.response, state.chain) &&
    computeStoryClosure(state.response, state.review, state.chain).ready
  );
}

interface RunContext {
  readonly round: number;
  readonly previousCounts: RoundCounts | null;
  readonly resumeTo: CompletedState | null;
  readonly job: ProcessingJob;
}

function startProcessing(
  state: SessionState,
  request: ReviewRequest,
  now: number,
  context: RunContext,
): ProcessingState {
  return {
    phase: "processing",
    draft: state.draft,
    runId: state.runId + 1,
    autoCases: state.autoCases,
    request,
    startedAt: now,
    ...context,
  };
}

/** A run started from a completed result, on the same round. */
function startFromResult(state: CompletedState, request: ReviewRequest, now: number, job: ProcessingJob): ProcessingState {
  return startProcessing(state, request, now, {
    round: state.round,
    previousCounts: state.previousCounts,
    resumeTo: state,
    job,
  });
}

/** Back to the result a run started from. The run id moves on so late responses stay ignored. */
function restore(resumeTo: CompletedState, runId: number): CompletedState {
  return { ...resumeTo, runId: runId + 1 };
}

/**
 * The request of the round after `state` (CH-36): `request` with the round number and every question asked
 * so far. The questions of the rounds before `state` travel in its own request, so a round that was
 * cancelled or failed never reached this point and adds nothing.
 */
function nextRoundRequest(state: CompletedState, request: ReviewRequest): ReviewRequest {
  const asked = collectAskedQuestions(state.request.askedQuestions ?? [], analysisOf(state.response, state.chain));
  return withRoundContext({ ...request, mode: "analysis" }, state.round + 1, asked);
}

function failureOfBlock(reason: BlockedReason): StepFailure {
  return { code: "input_invalid", message: BLOCKED_REASON_LABEL[reason] ?? "La solicitud fue bloqueada.", retryable: false };
}

/** The result with its improvement replaced. Earlier decisions about new problems no longer apply. */
function withImprovement(
  base: CompletedState,
  runId: number,
  improved: ImproveCompleted,
  basis: string,
  verification: Verification,
): CompletedState {
  return {
    ...base,
    runId,
    chain: {
      ...base.chain,
      improvement: { improved, basis, verification },
      newProblemDecisions: {},
      confirmedClosure: null,
    },
    revision: base.revision + 1,
    // A verification is a new result for the automatic generation (CH-48).
    autoCasesAttempted: false,
  };
}

/** The state after a run ended without a result: the failure or block screen, keeping where to return to. */
function endedWithoutResult(
  state: ProcessingState,
  outcome: Exclude<ReviewOutcome | ImproveOutcome | VerifyOutcome, { status: "completed" } | { status: "cancelled" }>,
): BlockedState | FailedState {
  const common = {
    draft: state.draft,
    runId: state.runId,
    round: state.round,
    previousCounts: state.previousCounts,
    autoCases: state.autoCases,
    request: state.request,
    resumeTo: state.resumeTo,
    job: state.job,
  };
  return outcome.status === "blocked"
    ? { phase: "blocked", ...common, reason: outcome.reason, requiredValidation: outcome.requiredValidation }
    : { phase: "failed", ...common, error: outcome.error };
}

export function sessionReducer(state: SessionState, action: SessionAction): SessionState {
  switch (action.type) {
    case "draft_changed":
      return state.phase === "input" ? { ...state, draft: action.draft } : state;

    case "submit": {
      if (state.phase !== "input") {
        return state;
      }
      const result = draftToRequest(state.draft);
      if (!result.ok) {
        return state.showErrors ? state : { ...state, showErrors: true };
      }
      return startProcessing(state, { ...result.request, mode: "analysis" }, action.now, {
        round: 1,
        previousCounts: null,
        resumeTo: null,
        job: { kind: "review" },
      });
    }

    case "start_next_round": {
      if (state.phase !== "completed") {
        return state;
      }
      // Same validation as a submit, with the ceiling that applies once answers are in the context.
      const result = draftToRequest(requestToDraft(action.request), { contextLimit: CLARIFIED_CONTEXT_LIMIT });
      if (!result.ok) {
        return state;
      }
      return startProcessing(state, nextRoundRequest(state, result.request), action.now, {
        round: state.round + 1,
        previousCounts: summarizeCounts(state.request, state.response),
        resumeTo: state,
        job: { kind: "review" },
      });
    }

    case "start_improvement": {
      if (state.phase !== "completed") {
        return state;
      }
      const analysis = analysisOf(state.response, state.chain);
      const built = buildImproveRequest(state.request, analysis, state.review);
      if (!built.ok) {
        return state;
      }
      return startFromResult(state, state.request, action.now, {
        kind: "improve",
        step: "improving",
        improveRequest: built.request,
        basis: improvementBasis(state.response, state.chain, state.review),
      });
    }

    case "retry_verification": {
      if (state.phase !== "completed") {
        return state;
      }
      const { improvement } = state.chain;
      if (
        improvement === null ||
        improvement.verification.status !== "unverified" ||
        !isImprovementCurrent(state.response, state.chain, state.review)
      ) {
        return state;
      }
      const built = buildVerifyRequest(
        state.request,
        analysisOf(state.response, state.chain),
        state.review,
        improvement.improved,
      );
      if (!built.ok) {
        return state;
      }
      return startFromResult(state, state.request, action.now, {
        kind: "improve",
        step: "verifying",
        improved: improvement.improved,
        verifyRequest: built.request,
        basis: improvement.basis,
      });
    }

    case "review_improved_story": {
      if (state.phase !== "completed" || state.chain.improvement === null) {
        return state;
      }
      const built = buildImprovedStoryRequest(state.request, state.chain.improvement.improved);
      if (!built.ok) {
        return state;
      }
      return startProcessing(state, nextRoundRequest(state, built.request), action.now, {
        round: state.round + 1,
        previousCounts: summarizeCounts(state.request, state.response),
        resumeTo: state,
        job: { kind: "review" },
      });
    }

    case "generate_cases": {
      if (state.phase !== "completed") {
        return state;
      }
      if (action.kind === "closed" && !isClosureConfirmed(state.response, state.review, state.chain)) {
        return state;
      }
      const built = buildCasesRequest(state.request, state.response, state.review, state.chain, action.kind);
      if (!built.ok) {
        return state;
      }
      return startFromResult(state, built.request, action.now, {
        kind: "cases",
        casesKind: action.kind,
        closedBy: "manual",
      });
    }

    case "set_auto_cases":
      return state.autoCases === action.enabled
        ? state
        : {
            ...state,
            autoCases: action.enabled,
            // The result a run returns to must agree with the setting that is current when it comes back.
            ...("resumeTo" in state && state.resumeTo !== null
              ? { resumeTo: { ...state.resumeTo, autoCases: action.enabled } }
              : {}),
          };

    case "start_auto_cases": {
      if (state.phase !== "completed" || !isAutoCasesDue(state)) {
        return state;
      }
      // Marked before the run starts: the result a cancel or a failure returns to carries it (CH-48).
      const attempted: CompletedState = { ...state, autoCasesAttempted: true };
      const built = buildCasesRequest(attempted.request, attempted.response, attempted.review, attempted.chain, "closed");
      if (!built.ok) {
        return attempted;
      }
      return startFromResult(attempted, built.request, action.now, {
        kind: "cases",
        casesKind: "closed",
        closedBy: "auto",
      });
    }

    case "confirm_closure": {
      if (state.phase !== "completed" || !computeStoryClosure(state.response, state.review, state.chain).ready) {
        return state;
      }
      const fingerprint = closureFingerprint(state.response, state.review, state.chain);
      return state.chain.confirmedClosure === fingerprint
        ? state
        : { ...state, chain: { ...state.chain, confirmedClosure: fingerprint }, revision: state.revision + 1 };
    }

    case "revoke_closure":
      return state.phase === "completed" && state.chain.confirmedClosure !== null
        ? { ...state, chain: { ...state.chain, confirmedClosure: null }, revision: state.revision + 1 }
        : state;

    case "set_new_problem_decision": {
      if (state.phase !== "completed") {
        return state;
      }
      const verification = state.chain.improvement?.verification;
      if (
        verification?.status !== "verified" ||
        !verification.newProblems.some((problem) => problem.id === action.id) ||
        (state.chain.newProblemDecisions[action.id] ?? "pending") === action.decision
      ) {
        return state;
      }
      return {
        ...state,
        chain: { ...state.chain, newProblemDecisions: { ...state.chain.newProblemDecisions, [action.id]: action.decision } },
        revision: state.revision + 1,
      };
    }

    case "retry":
      return state.phase === "failed" && state.error.retryable
        ? startProcessing(state, state.request, action.now, {
            round: state.round,
            previousCounts: state.previousCounts,
            resumeTo: state.resumeTo,
            job: state.job,
          })
        : state;

    case "cancel":
      if (state.phase !== "processing") {
        return state;
      }
      return state.resumeTo !== null
        ? restore(state.resumeTo, state.runId)
        : {
            phase: "input",
            draft: state.draft,
            runId: state.runId + 1,
            round: 1,
            previousCounts: null,
            autoCases: state.autoCases,
            showErrors: false,
          };

    case "timeout": {
      if (state.phase !== "processing" || state.runId !== action.runId) {
        return state;
      }
      const error: FailureInfo = {
        code: "timeout",
        message: "Se superó el tiempo máximo de espera (7 minutos). La solicitud puede seguir ejecutándose en el servidor.",
        retryable: true,
      };
      if (state.job.kind === "improve" && state.job.step === "verifying" && state.resumeTo !== null) {
        return withImprovement(state.resumeTo, state.runId, state.job.improved, state.job.basis, {
          status: "unverified",
          error,
        });
      }
      return {
        phase: "failed",
        draft: state.draft,
        runId: state.runId,
        round: state.round,
        previousCounts: state.previousCounts,
        autoCases: state.autoCases,
        resumeTo: state.resumeTo,
        job: state.job,
        request: state.request,
        error,
      };
    }

    case "outcome_received": {
      if (state.phase !== "processing" || state.runId !== action.runId) {
        return state;
      }
      const { job } = state;
      const { outcome } = action;
      if (job.kind === "improve") {
        return state;
      }
      if (outcome.status === "cancelled") {
        return state;
      }
      if (outcome.status !== "completed") {
        return endedWithoutResult(state, outcome);
      }
      if (job.kind === "cases") {
        const { resumeTo } = state;
        if (resumeTo === null) {
          return state;
        }
        const analysis = analysisOf(resumeTo.response, resumeTo.chain);
        const merged = mergeCases(analysis, outcome.response);
        return {
          ...resumeTo,
          runId: state.runId,
          response: merged,
          review: reviewWithCases(resumeTo.review, merged),
          chain: {
            ...resumeTo.chain,
            // An automatic closure is implicit: the result is closed as it stood when the run started (CH-48).
            confirmedClosure:
              job.closedBy === "auto" && job.casesKind === "closed"
                ? closureFingerprint(resumeTo.response, resumeTo.review, resumeTo.chain)
                : resumeTo.chain.confirmedClosure,
            cases: {
              request: state.request,
              closed: job.casesKind === "closed",
              closedBy: job.closedBy,
              analysis,
              meta: outcome.response.meta,
            },
          },
          revision: resumeTo.revision + 1,
        };
      }
      return {
        phase: "completed",
        draft: state.draft,
        runId: state.runId,
        round: state.round,
        previousCounts: state.previousCounts,
        autoCases: state.autoCases,
        request: state.request,
        response: outcome.response,
        review: createReviewState(outcome.response),
        chain: EMPTY_CHAIN,
        revision: 0,
        exportedRevision: -1,
        autoCasesAttempted: false,
      };
    }

    case "improve_outcome_received": {
      if (state.phase !== "processing" || state.runId !== action.runId) {
        return state;
      }
      const { job, resumeTo } = state;
      const { outcome } = action;
      if (job.kind !== "improve" || job.step !== "improving" || resumeTo === null || outcome.status === "cancelled") {
        return state;
      }
      if (outcome.status !== "completed") {
        return endedWithoutResult(state, outcome);
      }
      const built = buildVerifyRequest(
        resumeTo.request,
        analysisOf(resumeTo.response, resumeTo.chain),
        resumeTo.review,
        outcome.response,
      );
      if (!built.ok) {
        return withImprovement(resumeTo, state.runId, outcome.response, job.basis, {
          status: "unverified",
          error: { code: "internal_error", message: built.message, retryable: false },
        });
      }
      return {
        ...state,
        runId: state.runId + 1,
        job: {
          kind: "improve",
          step: "verifying",
          improved: outcome.response,
          verifyRequest: built.request,
          basis: job.basis,
        },
      };
    }

    case "verify_outcome_received": {
      if (state.phase !== "processing" || state.runId !== action.runId) {
        return state;
      }
      const { job, resumeTo } = state;
      const { outcome } = action;
      if (job.kind !== "improve" || job.step !== "verifying" || resumeTo === null || outcome.status === "cancelled") {
        return state;
      }
      const verification: Verification =
        outcome.status === "completed"
          ? {
              status: "verified",
              verdicts: outcome.response.verdicts,
              newProblems: identifyNewProblems(outcome.response.newProblems),
              meta: outcome.response.meta,
            }
          : {
              status: "unverified",
              error: outcome.status === "blocked" ? failureOfBlock(outcome.reason) : outcome.error,
            };
      return withImprovement(resumeTo, state.runId, job.improved, job.basis, verification);
    }

    case "back_to_input":
      if (state.phase !== "failed" && state.phase !== "blocked") {
        return state;
      }
      return state.resumeTo !== null
        ? restore(state.resumeTo, state.runId)
        : {
            phase: "input",
            draft: state.draft,
            runId: state.runId + 1,
            round: 1,
            previousCounts: null,
            autoCases: state.autoCases,
            showErrors: false,
          };

    case "review": {
      if (state.phase !== "completed") {
        return state;
      }
      const review = applyReviewAction(state.review, state.response, action.action);
      return review === state.review
        ? state
        : { ...state, review, revision: state.revision + 1 };
    }

    case "mark_exported":
      return state.phase === "completed" ? { ...state, exportedRevision: state.revision } : state;

    case "new_review":
      return {
        phase: "input",
        draft: emptyDraft(),
        runId: state.runId + 1,
        round: 1,
        previousCounts: null,
        autoCases: state.autoCases,
        showErrors: false,
      };
  }
}

/**
 * True while there is a completed review that was not exported since its last change:
 * decisions, comments, edits, answers, assumption marks, the improvement, the closure and the
 * cases all count. Drives the warning before leaving or reloading (W-23, AC-W10). While another
 * run is in progress or has failed, the result it started from still counts, because cancelling
 * brings it back.
 */
export function hasUnexportedWork(state: SessionState): boolean {
  switch (state.phase) {
    case "completed":
      return state.revision !== state.exportedRevision;
    case "processing":
    case "failed":
    case "blocked":
      return state.resumeTo !== null && hasUnexportedWork(state.resumeTo);
    case "input":
      return false;
  }
}

/** Milliseconds waited so far, or 0 outside `processing`. */
export function elapsedMs(state: SessionState, now: number): number {
  return state.phase === "processing" ? Math.max(0, now - state.startedAt) : 0;
}

/**
 * True when "review again" would lose decisions (approvals, rejections, comments, edits)
 * that were not exported yet (W-34, AC-W16): the UI then warns and offers to export first.
 */
export function hasDecisionsAtRisk(state: SessionState): boolean {
  return state.phase === "completed" && hasUnexportedWork(state) && hasReviewDecisions(state.review);
}

export interface ProcessingStep {
  readonly kind: ProcessingJob["kind"];
  /** 1-based step of a multi-step run; `null` for a single call. */
  readonly step: number | null;
  readonly steps: number | null;
  /** "Paso 1 de 2: redactando la historia mejorada", the cases label, or `null` for a plain review. */
  readonly label: string | null;
  /** True when the application started this run by itself (CH-48): the screen says so. */
  readonly automatic: boolean;
  /** Expected time of this step, in seconds. */
  readonly expectedSeconds: { readonly min: number; readonly max: number };
}

/** What the processing screen says about the real step in progress (CH-12, CH-29). */
export function describeProcessing(state: ProcessingState): ProcessingStep {
  const { job } = state;
  switch (job.kind) {
    case "review":
      return { kind: "review", step: null, steps: null, label: null, automatic: false, expectedSeconds: EXPECTED_WAIT_SECONDS };
    case "cases":
      return {
        kind: "cases",
        step: null,
        steps: null,
        label: CASES_STEP_LABEL[job.casesKind],
        automatic: job.closedBy === "auto",
        expectedSeconds: EXPECTED_WAIT_SECONDS,
      };
    case "improve":
      return {
        kind: "improve",
        step: job.step === "improving" ? 1 : 2,
        steps: 2,
        label: IMPROVEMENT_STEP_LABEL[job.step],
        automatic: false,
        expectedSeconds: EXPECTED_IMPROVEMENT_STEP_SECONDS,
      };
  }
}
