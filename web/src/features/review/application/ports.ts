import type { ImproveRequest, ReviewRequest, VerifyRequest } from "@contract";
import type { ModelCatalog } from "../domain/models";
import type { GetRunOutcome, RunConfig, StartRunOutcome, StartRunRequest } from "../domain/execution";
import type { EvidenceImageOutcome } from "../domain/executionHtmlReport";

/**
 * The single way the interface runs test cases on a real web app (X-18). Unlike `ReviewService` it answers with
 * values the adapter already validated: the server's shapes are small and fixed, and the run result is checked
 * with the agent's own schema. Nothing rejects except an abort: a transport failure or a body that does not fit
 * is an outcome (`unreachable`, `invalid_response`), never an exception. Implementations reject with an
 * `AbortError` when the signal aborts.
 */
export interface RunService {
  /** The allowed sites and the limits. `null` when they cannot be loaded for any reason: the form still works. */
  getConfig(signal: AbortSignal): Promise<RunConfig | null>;
  /** Starts a run. The request is the only place test data values travel; the adapter never keeps them. */
  startRun(request: StartRunRequest, signal: AbortSignal): Promise<StartRunOutcome>;
  getRun(runId: string, signal: AbortSignal): Promise<GetRunOutcome>;
  /** Cancels the run and answers with what was collected (the server waits up to 5 s for the browser to close). */
  cancelRun(runId: string, signal: AbortSignal): Promise<GetRunOutcome>;
  /** Where the screenshot of a failed case can be loaded from. */
  evidenceUrl(runId: string, file: string): string;
  /**
   * One evidence image as a JPEG data URI, for the self-contained HTML report (X-77). It never rejects except for an abort
   * (with an `AbortError`): an image that cannot be read for any other reason is `{ ok: false }`.
   */
  readEvidenceImage(runId: string, file: string, signal: AbortSignal): Promise<EvidenceImageOutcome>;
}

/**
 * The list of models the server lets the person choose from. It resolves with `null` when the list cannot
 * be loaded for any reason (network, status, body) and never rejects: the interface then offers no choice and
 * every request uses the server default (AC-M6).
 */
export interface ModelCatalogService {
  loadModels(signal: AbortSignal): Promise<ModelCatalog | null>;
}

/**
 * The single way the interface reaches the agent (W-28). Every call resolves with the raw, untrusted
 * response body; the application validates it against the contract. `review` serves every mode
 * (`analysis`, `cases`, `full`); `improve` and `verify` are the two steps of the improvement chain.
 * Implementations must reject with an `AbortError` when the signal aborts.
 */
export interface ReviewService {
  review(request: ReviewRequest, options: { signal: AbortSignal }): Promise<unknown>;
  improve(request: ImproveRequest, options: { signal: AbortSignal }): Promise<unknown>;
  verify(request: VerifyRequest, options: { signal: AbortSignal }): Promise<unknown>;
}

/** Opaque timer handle so tests can supply a fake clock. */
export type TimerHandle = unknown;

/** Time source injected into the application and the fixture adapter. */
export interface Clock {
  now(): number;
  setTimeout(callback: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
  setInterval(callback: () => void, ms: number): TimerHandle;
  clearInterval(handle: TimerHandle): void;
}
