/** The agent makes at most one repair after the first reply: two ICA calls in the worst case. */
const WORST_CASE_ICA_ATTEMPTS = 2;
const MARGIN_MS = 30_000;

export interface ServerTimeouts {
  readonly requestTimeout: number;
  readonly connectionTimeout: number;
  readonly keepAliveTimeout: number;
}

/**
 * Node closes a quiet connection after its own defaults, which are far below a review (up to two ICA calls
 * of `icaTimeoutMs` each). Every HTTP timeout is therefore set above that worst case, so the server never
 * cuts a valid review. The agent's per-call timeout is what ends a stuck review, not the HTTP layer.
 */
export function deriveServerTimeouts(icaTimeoutMs: number): ServerTimeouts {
  const worstCaseMs = WORST_CASE_ICA_ATTEMPTS * icaTimeoutMs + MARGIN_MS;
  return { requestTimeout: worstCaseMs, connectionTimeout: worstCaseMs, keepAliveTimeout: worstCaseMs };
}
