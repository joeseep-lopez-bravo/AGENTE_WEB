import type { RunSource, StartRunRequest } from "../domain/execution";
import type { ReportGherkin } from "../domain/gherkinCases";
import { RUN_POLL_INTERVAL_MS, START_INVALID_MESSAGE, START_UNREACHABLE_MESSAGE, isTerminalStatus } from "../domain/execution";
import type { Clock, RunService } from "./ports";
import type { ModelChoice } from "./modelChoice";
import { initialRunState, runReducer, type RunAction, type RunState } from "./run";

export interface RunControllerOptions {
  readonly service: RunService;
  readonly clock: Clock;
  /** The model of the session. It is read when a run starts, like every other request. */
  readonly modelChoice?: ModelChoice;
  readonly pollIntervalMs?: number;
}

/** What the dialog hands over. The model is added here, at the boundary. */
export type RunStartInput = Omit<StartRunRequest, "model">;

/**
 * Framework-free store for the web execution, in the style of the session controller: React binds with
 * `useSyncExternalStore(controller.subscribe, controller.getState)`. It starts a run, polls it every second until
 * it ends (stopping at once on `cancel`, `reset` and `dispose`), and keeps nothing it was given except the address.
 */
export interface RunController {
  getState(): RunState;
  subscribe(listener: () => void): () => void;
  /** Opens the form: loads the server's allowed sites once. Only from idle or after a run ended. */
  openConfig(): void;
  closeConfig(): void;
  /**
   * Sends the one start request. Its test data values are not kept anywhere once the call is made. `source` says
   * where the cases came from; it stays in the view and is never sent to the server.
   */
  start(input: RunStartInput, source?: RunSource, editedCaseIds?: readonly string[], gherkin?: Readonly<Record<string, ReportGherkin>>): void;
  cancel(): void;
  /** After three failed polls: asks the server about the same run again. */
  retryConnection(): void;
  /** Forgets the run (a new review starts). A run that is going on is cancelled on the server, best effort. */
  reset(): void;
  /** Stops every timer and call in flight. It does not cancel the run on the server. */
  dispose(): void;
}

const isAbort = (error: unknown) => typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";

export function createRunController(options: RunControllerOptions): RunController {
  const { service, clock } = options;
  const interval = options.pollIntervalMs ?? RUN_POLL_INTERVAL_MS;
  let state: RunState = initialRunState;
  const listeners = new Set<() => void>();

  /** Bumped whenever polling must stop: a late answer from an older generation is dropped. */
  let generation = 0;
  let timer: unknown = null;
  let inFlight: AbortController | null = null;
  let configAbort: AbortController | null = null;
  let startAbort: AbortController | null = null;

  const dispatch = (action: RunAction) => {
    const next = runReducer(state, action);
    if (next === state) {
      return;
    }
    state = next;
    listeners.forEach((listener) => listener());
  };

  const stopPolling = () => {
    generation += 1;
    if (timer !== null) {
      clock.clearTimeout(timer);
      timer = null;
    }
    inFlight?.abort();
    inFlight = null;
  };

  const schedulePoll = (runId: string, delay: number) => {
    const mine = generation;
    timer = clock.setTimeout(() => {
      timer = null;
      void poll(runId, mine);
    }, delay);
  };

  /** Polls while the run is `running` with a live connection; it stops on its own at the end or after repeated failures. */
  const poll = async (runId: string, mine: number) => {
    const abort = new AbortController();
    inFlight = abort;
    let outcome;
    try {
      outcome = await service.getRun(runId, abort.signal);
    } catch (error) {
      if (isAbort(error) || mine !== generation) {
        return;
      }
      outcome = { ok: false, kind: "unreachable" } as const;
    }
    if (mine !== generation) {
      return;
    }
    inFlight = null;
    dispatch({ type: "poll_answered", outcome });
    const view = state.view;
    if (state.phase === "running" && view !== null && view.connection === "ok" && !(view.run !== null && isTerminalStatus(view.run.status))) {
      schedulePoll(runId, interval);
    }
  };

  const beginPolling = (runId: string, delay: number) => {
    stopPolling();
    const mine = generation;
    if (delay === 0) {
      void poll(runId, mine);
    } else {
      schedulePoll(runId, delay);
    }
  };

  const controller: RunController = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    openConfig() {
      dispatch({ type: "open_config" });
      if (state.phase !== "configuring" || (state.config.status !== "idle" && state.config.status !== "failed")) {
        return;
      }
      dispatch({ type: "config_loading" });
      configAbort?.abort();
      const abort = new AbortController();
      configAbort = abort;
      void service.getConfig(abort.signal).then(
        (config) => {
          if (!abort.signal.aborted) {
            dispatch({ type: "config_loaded", config });
          }
        },
        (error: unknown) => {
          if (!isAbort(error)) {
            dispatch({ type: "config_loaded", config: null });
          }
        },
      );
    },

    closeConfig() {
      dispatch({ type: "close_config" });
    },

    start(input, source = "review", editedCaseIds = [], gherkin = {}) {
      if (state.phase !== "configuring") {
        return;
      }
      const modelToSend = options.modelChoice?.modelToSend();
      dispatch({ type: "start_requested", baseUrl: input.baseUrl, source, editedCaseIds, gherkin });
      startAbort?.abort();
      const abort = new AbortController();
      startAbort = abort;
      // The request exists only inside this call: the test data in it is never stored by the controller.
      void service.startRun({ ...input, ...(modelToSend === undefined ? {} : { model: modelToSend }) }, abort.signal).then(
        (outcome) => {
          if (abort.signal.aborted) {
            return;
          }
          if (outcome.ok) {
            dispatch({ type: "start_accepted", runId: outcome.runId });
            beginPolling(outcome.runId, 0);
          } else if (outcome.kind === "rejected") {
            dispatch({ type: "start_rejected", message: outcome.message });
          } else {
            dispatch({
              type: "start_rejected",
              message: outcome.kind === "unreachable" ? START_UNREACHABLE_MESSAGE : START_INVALID_MESSAGE,
            });
          }
        },
        (error: unknown) => {
          if (!isAbort(error)) {
            dispatch({ type: "start_rejected", message: START_UNREACHABLE_MESSAGE });
          }
        },
      );
    },

    cancel() {
      const view = state.view;
      if (state.phase !== "running" || view === null || view.runId === null || view.cancelling) {
        return;
      }
      const runId = view.runId;
      stopPolling();
      dispatch({ type: "cancel_requested" });
      const mine = generation;
      const abort = new AbortController();
      inFlight = abort;
      void service.cancelRun(runId, abort.signal).then(
        (outcome) => {
          if (mine !== generation) {
            return;
          }
          inFlight = null;
          dispatch({ type: "cancel_answered", outcome });
          // The server answered before the browser finished closing: keep asking until the run is over.
          if (state.phase === "running" && state.view?.connection === "ok") {
            schedulePoll(runId, interval);
          }
        },
        (error: unknown) => {
          if (!isAbort(error) && mine === generation) {
            dispatch({ type: "cancel_answered", outcome: { ok: false, kind: "unreachable" } });
          }
        },
      );
    },

    retryConnection() {
      const runId = state.view?.runId;
      if (state.phase !== "running" || runId === null || runId === undefined || state.view?.connection !== "lost") {
        return;
      }
      dispatch({ type: "retry_connection" });
      beginPolling(runId, 0);
    },

    reset() {
      const view = state.view;
      if (state.phase === "running" && view?.runId !== null && view?.runId !== undefined) {
        // Best effort: the person left this review, so the run is stopped. The answer is of no interest.
        void service.cancelRun(view.runId, new AbortController().signal).catch(() => undefined);
      }
      stopPolling();
      startAbort?.abort();
      configAbort?.abort();
      dispatch({ type: "reset" });
    },

    dispose() {
      stopPolling();
      startAbort?.abort();
      configAbort?.abort();
    },
  };
  return controller;
}
