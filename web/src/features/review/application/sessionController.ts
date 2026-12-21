import type { ReviewRequest } from "@contract";
import type { CasesKind } from "../domain/chain";
import {
  improveRequestWithModel,
  reviewRequestWithGherkin,
  reviewRequestWithModel,
  verifyRequestWithModel,
} from "../domain/models";
import type { ReviewDecision } from "../domain/reviewState";
import type { Clock, ReviewService } from "./ports";
import { executeImprove, executeReview, executeVerify } from "./executeReview";
import { createGherkinChoice, type GherkinChoice } from "./gherkinChoice";
import { createModelChoice, type ModelChoice } from "./modelChoice";
import {
  MAX_WAIT_MS,
  initialSessionState,
  isAutoCasesDue,
  sessionReducer,
  type SessionAction,
  type SessionState,
} from "./session";

export interface SessionControllerOptions {
  readonly service: ReviewService;
  readonly clock: Clock;
  /**
   * The model chosen for the session. Every request carries it when it differs from the server default, and
   * it is read when a step starts, so a change applies to the next step only. Defaults to no choice.
   */
  readonly modelChoice?: ModelChoice;
  /** The "Escribir los casos en Gherkin" box. It is read when a cases request starts. Defaults to off. */
  readonly gherkinChoice?: GherkinChoice;
  /** Hard stop for a review call. Defaults to 7 minutes. */
  readonly maxWaitMs?: number;
  readonly initialState?: SessionState;
  /**
   * The setting of CH-48 at start. Defaults to `false` here; the app (`App`) turns it on by default.
   * It overrides the one of `initialState`.
   */
  readonly autoCases?: boolean;
}

/**
 * Framework-free store that runs the session reducer and its side effects: the
 * service call, the hard-stop timer and the abort. React binds to it with
 * `useSyncExternalStore(controller.subscribe, controller.getState)`.
 */
export interface SessionController {
  getState(): SessionState;
  subscribe(listener: () => void): () => void;
  dispatch(action: SessionAction): void;
  /** Convenience wrappers that stamp the action with the clock's `now`. */
  submit(): void;
  retry(): void;
  /**
   * Sends `request` as the next round (W-33), through the same validation, service,
   * timer and abort handling as `submit`. Use the request of `buildClarifiedRequest`.
   */
  startNextRound(request: ReviewRequest): void;
  /**
   * Runs the improvement chain (CH-11): step 1 improves, step 2 verifies, one after the other from
   * this single call. See the `start_improvement` action for when it is ignored.
   */
  startImprovement(): void;
  /** Repeats the verification step when it failed and the improved story was kept as not verified. */
  retryVerification(): void;
  /** New analysis round over the improved story (CH-17). */
  reviewImprovedStory(): void;
  /** Asks for test cases (CH-27). `closed` needs a confirmed closure; `provisional` does not. */
  generateCases(kind: CasesKind): void;
  /** The human closes the story (CH-23). */
  confirmClosure(): void;
  revokeClosure(): void;
  /** Turns the automatic generation of cases on or off (CH-48). */
  setAutoCases(enabled: boolean): void;
  setNewProblemDecision(id: string, decision: ReviewDecision): void;
  cancel(): void;
  newReview(): void;
  markExported(): void;
  /** Aborts any in-flight call and clears timers. */
  dispose(): void;
}

interface ActiveRun {
  readonly runId: number;
  readonly abort: AbortController;
  readonly timer: unknown;
}

export function createSessionController(options: SessionControllerOptions): SessionController {
  const { service, clock } = options;
  const modelChoice = options.modelChoice ?? createModelChoice();
  const gherkinChoice = options.gherkinChoice ?? createGherkinChoice();
  const maxWaitMs = options.maxWaitMs ?? MAX_WAIT_MS;
  let state: SessionState = options.initialState ?? initialSessionState();
  if (options.autoCases !== undefined) {
    state = sessionReducer(state, { type: "set_auto_cases", enabled: options.autoCases });
  }
  let active: ActiveRun | null = null;
  const listeners = new Set<() => void>();

  const stopActiveRun = () => {
    if (active === null) {
      return;
    }
    clock.clearTimeout(active.timer);
    active.abort.abort();
    active = null;
  };

  const startRun = (processing: Extract<SessionState, { phase: "processing" }>) => {
    const abort = new AbortController();
    const { runId, request } = processing;
    const timer = clock.setTimeout(() => dispatch({ type: "timeout", runId }), maxWaitMs);
    active = { runId, abort, timer };
    const { job } = processing;
    // The model is added here, at the service boundary, so nothing stored in the session carries it and
    // each step uses the choice of the moment it starts.
    const model = modelChoice.modelToSend();
    if (job.kind === "improve" && job.step === "improving") {
      void executeImprove(service, improveRequestWithModel(job.improveRequest, model), { signal: abort.signal }).then((outcome) =>
        dispatch({ type: "improve_outcome_received", runId, outcome }),
      );
    } else if (job.kind === "improve") {
      void executeVerify(service, verifyRequestWithModel(job.verifyRequest, model), { signal: abort.signal }).then((outcome) =>
        dispatch({ type: "verify_outcome_received", runId, outcome }),
      );
    } else {
      void executeReview(service, reviewRequestWithGherkin(reviewRequestWithModel(request, model), gherkinChoice.get()), { signal: abort.signal }).then((outcome) =>
        dispatch({ type: "outcome_received", runId, outcome }),
      );
    }
  };

  function dispatch(action: SessionAction): void {
    const previous = state;
    let next = sessionReducer(previous, action);
    if (next === previous) {
      return;
    }
    // CH-48: only a round or a verification that just ended can start the cases by itself, never an answer typed.
    if (
      (action.type === "outcome_received" || action.type === "verify_outcome_received") &&
      action.outcome.status === "completed" &&
      isAutoCasesDue(next)
    ) {
      next = sessionReducer(next, { type: "start_auto_cases", now: clock.now() });
    }
    state = next;

    if (active !== null && (next.phase !== "processing" || next.runId !== active.runId)) {
      stopActiveRun();
    }
    if (next.phase === "processing" && active === null) {
      startRun(next);
    }
    listeners.forEach((listener) => listener());
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispatch,
    submit: () => dispatch({ type: "submit", now: clock.now() }),
    retry: () => dispatch({ type: "retry", now: clock.now() }),
    startNextRound: (request) => dispatch({ type: "start_next_round", request, now: clock.now() }),
    startImprovement: () => dispatch({ type: "start_improvement", now: clock.now() }),
    retryVerification: () => dispatch({ type: "retry_verification", now: clock.now() }),
    reviewImprovedStory: () => dispatch({ type: "review_improved_story", now: clock.now() }),
    generateCases: (kind) => dispatch({ type: "generate_cases", kind, now: clock.now() }),
    confirmClosure: () => dispatch({ type: "confirm_closure" }),
    revokeClosure: () => dispatch({ type: "revoke_closure" }),
    setAutoCases: (enabled) => dispatch({ type: "set_auto_cases", enabled }),
    setNewProblemDecision: (id, decision) => dispatch({ type: "set_new_problem_decision", id, decision }),
    cancel: () => dispatch({ type: "cancel" }),
    newReview: () => dispatch({ type: "new_review" }),
    markExported: () => dispatch({ type: "mark_exported" }),
    dispose: stopActiveRun,
  };
}
