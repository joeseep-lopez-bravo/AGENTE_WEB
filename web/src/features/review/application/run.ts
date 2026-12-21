import {
  CONNECTION_LOST_MESSAGE,
  MAX_FAILED_POLLS,
  RUN_FORGOTTEN_MESSAGE,
  isTerminalStatus,
  type GetRunOutcome,
  type RunConfig,
  type RunSnapshot,
  type RunSource,
} from "../domain/execution";
import type { ReportGherkin } from "../domain/gherkinCases";

/**
 * State of the web execution (X-19, X-21). Separate from the review session: starting or watching a run never
 * changes the review. Test data values are not here: they live in the dialog's form and in the one start
 * request, and nowhere else (X-27).
 */
export type RunPhase = "idle" | "configuring" | "starting" | "running" | "finished";

export type ConfigStatus =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly config: RunConfig }
  | { readonly status: "failed" };

/** What the Ejecución tab shows. It survives the dialog being opened again. */
export interface RunView {
  /** `null` until the server accepted the run. */
  readonly runId: string | null;
  /** The address the person typed: the default of `BASE_URL` in the exported spec. */
  readonly baseUrl: string;
  /** Where the cases came from (X-36): said in the summary and in the report. */
  readonly source: RunSource;
  /** Cases the person edited before running (X-62, X-64): the reports and the spec mark them. Ids only, no content. */
  readonly editedCaseIds: readonly string[];
  /** The Gherkin of the cases that have it, by case id: the reports show the lines. Lists and column names only, never a table value. */
  readonly gherkin: Readonly<Record<string, ReportGherkin>>;
  /** The last snapshot the server sent. */
  readonly run: RunSnapshot | null;
  readonly connection: "ok" | "lost";
  readonly failedPolls: number;
  readonly cancelling: boolean;
  /** Set when the run ended without a final snapshot (the server forgot it). */
  readonly problem: string | null;
}

export interface RunState {
  readonly phase: RunPhase;
  readonly config: ConfigStatus;
  /** The server's own message when it refused the start (400, 409): shown in the dialog. */
  readonly startError: string | null;
  readonly view: RunView | null;
  /** The view of the earlier run, kept while a new one is being started in case the server refuses it. */
  readonly previousView: RunView | null;
}

export const initialRunState: RunState = {
  phase: "idle",
  config: { status: "idle" },
  startError: null,
  view: null,
  previousView: null,
};

export type RunAction =
  | { readonly type: "open_config" }
  | { readonly type: "close_config" }
  | { readonly type: "config_loading" }
  | { readonly type: "config_loaded"; readonly config: RunConfig | null }
  | { readonly type: "start_requested"; readonly baseUrl: string; readonly source: RunSource; readonly editedCaseIds: readonly string[]; readonly gherkin?: Readonly<Record<string, ReportGherkin>> }
  | { readonly type: "start_rejected"; readonly message: string }
  | { readonly type: "start_accepted"; readonly runId: string }
  | { readonly type: "poll_answered"; readonly outcome: GetRunOutcome }
  | { readonly type: "retry_connection" }
  | { readonly type: "cancel_requested" }
  | { readonly type: "cancel_answered"; readonly outcome: GetRunOutcome }
  | { readonly type: "reset" };

function withRun(view: RunView, run: RunSnapshot): RunView {
  return { ...view, run, connection: "ok", failedPolls: 0 };
}

/** The state after a snapshot: the run ends when the server says it is over. */
function afterSnapshot(state: RunState, view: RunView, run: RunSnapshot): RunState {
  const next = withRun(view, run);
  return { ...state, phase: isTerminalStatus(run.status) ? "finished" : "running", view: { ...next, cancelling: false } };
}

function afterFailure(state: RunState, view: RunView, kind: Extract<GetRunOutcome, { ok: false }>["kind"]): RunState {
  if (kind === "not_found") {
    return { ...state, phase: "finished", view: { ...view, cancelling: false, problem: RUN_FORGOTTEN_MESSAGE } };
  }
  const failedPolls = view.failedPolls + 1;
  return {
    ...state,
    view: { ...view, failedPolls, connection: failedPolls >= MAX_FAILED_POLLS ? "lost" : view.connection },
  };
}

export const connectionLostMessage = CONNECTION_LOST_MESSAGE;

export function runReducer(state: RunState, action: RunAction): RunState {
  switch (action.type) {
    case "open_config":
      return state.phase === "idle" || state.phase === "finished" ? { ...state, phase: "configuring", startError: null } : state;
    case "close_config":
      return state.phase === "configuring"
        ? { ...state, phase: state.view === null ? "idle" : "finished", startError: null }
        : state;
    case "config_loading":
      return state.config.status === "idle" || state.config.status === "failed" ? { ...state, config: { status: "loading" } } : state;
    case "config_loaded":
      return { ...state, config: action.config === null ? { status: "failed" } : { status: "ready", config: action.config } };
    case "start_requested":
      return state.phase === "configuring"
        ? {
            ...state,
            phase: "starting",
            startError: null,
            previousView: state.view,
            view: {
              runId: null,
              baseUrl: action.baseUrl,
              source: action.source,
              editedCaseIds: action.editedCaseIds,
              gherkin: action.gherkin ?? {},
              run: null,
              connection: "ok",
              failedPolls: 0,
              cancelling: false,
              problem: null,
            },
          }
        : state;
    case "start_rejected":
      return state.phase === "starting"
        ? { ...state, phase: "configuring", startError: action.message, view: state.previousView, previousView: null }
        : state;
    case "start_accepted":
      return state.phase === "starting" && state.view !== null
        ? { ...state, phase: "running", previousView: null, view: { ...state.view, runId: action.runId } }
        : state;
    case "poll_answered": {
      if (state.phase !== "running" || state.view === null) {
        return state;
      }
      return action.outcome.ok
        ? afterSnapshot(state, state.view, action.outcome.run)
        : afterFailure(state, state.view, action.outcome.kind);
    }
    case "retry_connection":
      return state.phase === "running" && state.view !== null && state.view.connection === "lost"
        ? { ...state, view: { ...state.view, connection: "ok", failedPolls: 0 } }
        : state;
    case "cancel_requested":
      return state.phase === "running" && state.view !== null && !state.view.cancelling
        ? { ...state, view: { ...state.view, cancelling: true } }
        : state;
    case "cancel_answered": {
      if (state.phase !== "running" || state.view === null) {
        return state;
      }
      const view = state.view;
      if (action.outcome.ok) {
        // The server may still be closing the browser (it waits 5 s at most): `running` keeps the polling going.
        const next = afterSnapshot(state, view, action.outcome.run);
        return next.phase === "running" ? { ...next, view: { ...withRun(view, action.outcome.run), cancelling: true } } : next;
      }
      if (action.outcome.kind === "not_found") {
        return afterFailure(state, view, "not_found");
      }
      // The cancel did not reach the server: say so, and let the person try again.
      return { ...state, view: { ...view, cancelling: false, connection: "lost" } };
    }
    case "reset":
      return { ...initialRunState, config: state.config };
  }
}

/** True while a run is starting or going on: the screen must not start another and the page warns before leaving. */
export function isRunActive(state: RunState): boolean {
  return state.phase === "starting" || state.phase === "running";
}
