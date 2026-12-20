import { ReviewResponseSchema } from "@hackaton/qa-agent";

export type SmokeOutcome = "blocked" | "completed" | "failed" | "invalid" | "unreachable";

export interface SmokeResult {
  /** True only when the server answered HTTP 200 with a contract `blocked` response. */
  readonly ok: boolean;
  readonly outcome: SmokeOutcome;
  readonly httpStatus?: number;
  readonly summary: string;
}

export interface SmokeOptions {
  readonly fetch: typeof fetch;
  readonly baseUrl: string;
  /** The request to post. The smoke script posts the authorization-gate example, which the gate blocks before ICA. */
  readonly request: unknown;
}

/**
 * Posts one request to a running server and reports the outcome. Used with the authorization-gate example,
 * which the gate blocks, so the check never reaches ICA and needs no real key.
 */
export async function runSmoke(options: SmokeOptions): Promise<SmokeResult> {
  const url = `${options.baseUrl}/api/review`;
  let response: Response;
  let raw: string;
  try {
    response = await options.fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(options.request),
    });
    raw = await response.text();
  } catch {
    return {
      ok: false,
      outcome: "unreachable",
      summary: `Could not reach the server at ${options.baseUrl}. Start it with "npm start" and retry.`,
    };
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    body = undefined;
  }
  const parsed = ReviewResponseSchema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      outcome: "invalid",
      httpStatus: response.status,
      summary: `POST ${url} -> HTTP ${response.status}, the body is not a contract response.`,
    };
  }

  const reply = parsed.data;
  const detail = reply.status === "blocked" ? ` (${reply.reason})` : reply.status === "failed" ? ` (${reply.error.code})` : "";
  const ok = response.status === 200 && reply.status === "blocked";
  return {
    ok,
    outcome: reply.status,
    httpStatus: response.status,
    summary: `POST ${url} -> HTTP ${response.status}, status "${reply.status}"${detail}. ${
      ok ? "OK: the gate blocked the request before ICA." : 'FAIL: expected status "blocked".'
    }`,
  };
}
