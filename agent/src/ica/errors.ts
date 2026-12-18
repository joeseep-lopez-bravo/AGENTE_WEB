import type { ErrorCode, ReviewResponse } from "../contract/index.js";
import { CONTRACT_VERSION } from "../contract/index.js";

export class IcaError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(message);
    this.name = "IcaError";
  }

  toFailedResponse(): Extract<ReviewResponse, { status: "failed" }> {
    return {
      status: "failed",
      contractVersion: CONTRACT_VERSION,
      error: { code: this.code, message: this.message, retryable: this.retryable },
    };
  }
}

export function errorForStatus(status: number): { code: ErrorCode; retryable: boolean } {
  if (status === 401 || status === 403) return { code: "ica_auth_failed", retryable: false };
  if (status === 408) return { code: "timeout", retryable: true };
  if (status === 429 || status >= 500) return { code: "ica_unavailable", retryable: true };
  return { code: "ica_bad_request", retryable: false };
}
