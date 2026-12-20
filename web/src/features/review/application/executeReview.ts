import {
  ImproveResponseSchema,
  ReviewResponseSchema,
  VerifyResponseSchema,
  type BlockedResponse,
  type CompletedResponse,
  type ErrorCode,
  type FailedResponse,
  type ImproveCompleted,
  type ImproveRequest,
  type ReviewRequest,
  type VerifyCompleted,
  type VerifyRequest,
} from "@contract";
import type { LocalErrorCode } from "../domain/labels";
import type { ReviewService } from "./ports";

export interface FailureInfo {
  readonly code: ErrorCode | LocalErrorCode;
  /** Spanish for local errors; the agent's own message otherwise. */
  readonly message: string;
  readonly retryable: boolean;
}

/** `credentials_detected` is no longer emitted (product decision: test data only); it stays so older servers still parse. */
export type BlockedReason = "authorization_missing" | "credentials_detected" | "model_not_permitted";

/**
 * Outcome of one call to the agent (review, improve or verify). `invalid` means the response did not
 * conform to the contract (W-15): it behaves as a failure and nothing from it is kept. `cancelled`
 * means the caller aborted.
 */
export type StepOutcome<TCompleted> =
  | { readonly status: "completed"; readonly response: TCompleted }
  | {
      readonly status: "blocked";
      readonly reason: BlockedReason;
      readonly requiredValidation: readonly string[];
    }
  | { readonly status: "failed"; readonly error: FailureInfo }
  | { readonly status: "invalid"; readonly error: FailureInfo; readonly issues: readonly string[] }
  | { readonly status: "cancelled" };

export type ReviewOutcome = StepOutcome<CompletedResponse>;
export type ImproveOutcome = StepOutcome<ImproveCompleted>;
export type VerifyOutcome = StepOutcome<VerifyCompleted>;

const MAX_ISSUES = 5;

interface IssueLike {
  readonly path: readonly PropertyKey[];
  readonly message: string;
  readonly errors?: readonly (readonly IssueLike[])[];
}

/** Zod reports a failed union as one opaque issue; descend into its closest branch. */
function flattenIssues(issues: readonly IssueLike[]): string[] {
  return issues.flatMap((issue) => {
    const branches = issue.errors;
    if (branches !== undefined && branches.length > 0) {
      const closest = branches.reduce((best, branch) => (branch.length < best.length ? branch : best));
      return flattenIssues(closest);
    }
    return [`${issue.path.map(String).join(".") || "(raíz)"}: ${issue.message}`];
  });
}

function isAbortError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";
}

interface SchemaLike<TResponse> {
  safeParse(raw: unknown):
    | { readonly success: true; readonly data: TResponse }
    | { readonly success: false; readonly error: { readonly issues: readonly IssueLike[] } };
}

/** One call to the agent: errors and aborts mapped, the body validated, the outcome classified. */
async function runStep<TCompleted extends { readonly status: "completed" }>(
  call: () => Promise<unknown>,
  schema: SchemaLike<TCompleted | FailedResponse | BlockedResponse>,
  signal: AbortSignal,
): Promise<StepOutcome<TCompleted>> {
  let raw: unknown;
  try {
    raw = await call();
  } catch (error) {
    if (signal.aborted || isAbortError(error)) {
      return { status: "cancelled" };
    }
    return {
      status: "failed",
      error: {
        code: "service_unreachable",
        message: "No se pudo contactar con el servicio de revisión. Revise la conexión e inténtelo de nuevo.",
        retryable: true,
      },
    };
  }

  if (signal.aborted) {
    return { status: "cancelled" };
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return {
      status: "invalid",
      error: {
        code: "invalid_response",
        message: "La respuesta del servicio no cumple el contrato esperado, por lo que no se muestra ningún resultado.",
        retryable: false,
      },
      issues: flattenIssues(parsed.error.issues).slice(0, MAX_ISSUES),
    };
  }

  const response = parsed.data;
  if (response.status === "blocked") {
    return { status: "blocked", reason: response.reason, requiredValidation: response.requiredValidation };
  }
  if (response.status === "failed") {
    return { status: "failed", error: response.error };
  }
  return { status: "completed", response };
}

export function executeReview(
  service: ReviewService,
  request: ReviewRequest,
  options: { signal: AbortSignal },
): Promise<ReviewOutcome> {
  return runStep(() => service.review(request, options), ReviewResponseSchema, options.signal);
}

export function executeImprove(
  service: ReviewService,
  request: ImproveRequest,
  options: { signal: AbortSignal },
): Promise<ImproveOutcome> {
  return runStep(() => service.improve(request, options), ImproveResponseSchema, options.signal);
}

export function executeVerify(
  service: ReviewService,
  request: VerifyRequest,
  options: { signal: AbortSignal },
): Promise<VerifyOutcome> {
  return runStep(() => service.verify(request, options), VerifyResponseSchema, options.signal);
}
