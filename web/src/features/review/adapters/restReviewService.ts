import type { ImproveRequest, ReviewRequest, VerifyRequest } from "@contract";
import type { ReviewService } from "../application/ports";

/** Same origin as the page: the local server serves both, and the Vite dev server proxies it. */
export const REVIEW_ENDPOINT = "/api/review";
export const IMPROVE_ENDPOINT = "/api/improve";
export const VERIFY_ENDPOINT = "/api/verify";

export interface RestReviewServiceOptions {
  /** Defaults to the global `fetch`. Injected in tests. */
  readonly fetch?: typeof fetch;
  /** The review endpoint; it also serves the `analysis` and `cases` modes. */
  readonly endpoint?: string;
  readonly improveEndpoint?: string;
  readonly verifyEndpoint?: string;
}

/** The server answered, but not with JSON (for example an HTML error page from a proxy). */
export class ReviewTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReviewTransportError";
  }
}

function isAbortError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";
}

/**
 * REST implementation of the `ReviewService` port. Each call posts its request to the local server and
 * returns the parsed JSON body as an untrusted value: it does not look at the HTTP status, because the
 * server answers 4xx and 5xx with a contract `failed` body that the application shows as a failure. It
 * does not validate either; the `execute*` functions do, each with its own schema. Network errors and
 * non-JSON bodies reject, and the application turns them into the "service unreachable" failure. An
 * abort rejects with an `AbortError`. `review` serves every mode (`analysis`, `cases`, `full`);
 * `improve` and `verify` are the two steps of the improvement chain.
 */
export function createRestReviewService(options: RestReviewServiceOptions = {}): ReviewService {
  const endpoints = {
    review: options.endpoint ?? REVIEW_ENDPOINT,
    improve: options.improveEndpoint ?? IMPROVE_ENDPOINT,
    verify: options.verifyEndpoint ?? VERIFY_ENDPOINT,
  };

  async function post(endpoint: string, body: unknown, signal: AbortSignal): Promise<unknown> {
    // Resolved per call so a test (or a polyfill) installed after import is honored.
    const fetchImpl = options.fetch ?? fetch;
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal,
      // No cookies and no HTTP cache: the body holds the user's story and a call is never reusable.
      credentials: "omit",
      cache: "no-store",
    });

    try {
      return (await response.json()) as unknown;
    } catch (error) {
      if (isAbortError(error)) throw error;
      throw new ReviewTransportError(`The server answered HTTP ${response.status} without a JSON body.`);
    }
  }

  return {
    review: (request: ReviewRequest, { signal }) => post(endpoints.review, request, signal),
    improve: (request: ImproveRequest, { signal }) => post(endpoints.improve, request, signal),
    verify: (request: VerifyRequest, { signal }) => post(endpoints.verify, request, signal),
  };
}
