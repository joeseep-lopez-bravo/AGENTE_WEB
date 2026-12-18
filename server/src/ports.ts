import type { ImproveResponse, ReviewResponse, VerifyResponse } from "@hackaton/qa-agent";

export interface OperationOptions {
  /** Aborted when the client that asked for the operation is gone. */
  readonly signal?: AbortSignal;
}

/**
 * The only way the HTTP layer reaches the agent. Production wires the real agent; tests inject fakes,
 * so no test ever touches the network. Implementations must resolve with a contract response and never reject.
 */
export type OperationFn<TResponse> = (input: unknown, options?: OperationOptions) => Promise<TResponse>;

export type ReviewFn = OperationFn<ReviewResponse>;
export type ImproveFn = OperationFn<ImproveResponse>;
export type VerifyFn = OperationFn<VerifyResponse>;

/** Every answer of an operation. All three share the `failed` and `blocked` shapes; only `completed` differs. */
export type ContractResponse = ReviewResponse | ImproveResponse | VerifyResponse;
