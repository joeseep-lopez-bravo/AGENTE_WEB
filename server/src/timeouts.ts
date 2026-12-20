/**
 * The most ICA calls ONE request can make, each with its own `icaTimeoutMs`. A review, improve or verify makes two
 * at most (a reply and one repair). The cases mode runs two stages (K-05, K-06) and each can make the first call, one
 * repair of the reply and one targeted repair of the checks: 3 + 3, plus the single retry without `temperature` that
 * happens once per process and model (K-08). That is 7.
 */
const WORST_CASE_ICA_ATTEMPTS = 7;
const MARGIN_MS = 30_000;

export interface ServerTimeouts {
  readonly requestTimeout: number;
  readonly connectionTimeout: number;
  readonly keepAliveTimeout: number;
}

/**
 * Node closes a quiet connection after its own defaults, which are far below a request (up to seven ICA calls
 * of `icaTimeoutMs` each, in the cases mode). Every HTTP timeout is therefore set above that worst case, so the server
 * never cuts a valid request. The agent's per-call timeout is what ends a stuck call, not the HTTP layer.
 */
export function deriveServerTimeouts(icaTimeoutMs: number): ServerTimeouts {
  const worstCaseMs = WORST_CASE_ICA_ATTEMPTS * icaTimeoutMs + MARGIN_MS;
  return { requestTimeout: worstCaseMs, connectionTimeout: worstCaseMs, keepAliveTimeout: worstCaseMs };
}
