import {
  CONTRACT_VERSION,
  type ImproveResponse,
  type ReviewResponse,
  type VerifyResponse,
} from "@hackaton/qa-agent";
import type { AppConfig } from "../src/appConfig.js";
import { createServer, type CreateServerOptions } from "../src/createServer.js";
import type { AccessLogEntry } from "../src/accessLog.js";
import type { ImproveFn, ReviewFn, VerifyFn } from "../src/ports.js";

export const validRequest = {
  title: "Transfer between own accounts",
  story: "As a customer, I want to transfer money between my accounts, so that I can manage my funds.",
  acceptanceCriteria: [{ id: "AC-1", text: "The amount must be greater than 0." }],
  language: "es",
  dataAuthorization: { classification: "synthetic" },
} as const;

export const completedResponse: ReviewResponse = {
  status: "completed",
  contractVersion: CONTRACT_VERSION,
  reviewStatus: "proposed",
  assessment: "ready",
  findings: [],
  questions: [],
  assumptions: [],
  testCases: [],
  coverageGaps: [],
  meta: { model: "fake-model", attempts: 1 },
};

export const blockedResponse: ReviewResponse = {
  status: "blocked",
  contractVersion: CONTRACT_VERSION,
  reason: "authorization_missing",
  requiredValidation: ["No model is approved for authorized data in this environment."],
};

export const failedResponse: Extract<ReviewResponse, { status: "failed" }> = {
  status: "failed",
  contractVersion: CONTRACT_VERSION,
  error: { code: "timeout", message: "ICA did not respond within 180000 ms.", retryable: true },
};

const answeredFinding = {
  id: "F-001",
  severity: "major",
  category: "ambiguity",
  sourceRef: { kind: "acceptance_criterion", id: "AC-1" },
  quote: "The amount must be greater than 0.",
  explanation: "The maximum amount is not stated.",
  question: "What is the maximum amount?",
} as const;

export const validImproveRequest = {
  original: validRequest,
  findings: [answeredFinding],
  questions: [{ id: "Q-001", text: "What is the maximum amount?", state: "answered", answer: "5000 per day." }],
  assumptions: [],
} as const;

export const validVerifyRequest = {
  original: validRequest,
  findings: [{ finding: answeredFinding, questionState: "answered" }],
  improved: {
    title: "Transfer between own accounts",
    story: "As a customer, I want to transfer money between my accounts, so that I can manage my funds.",
    acceptanceCriteria: [{ id: "AC-1", text: "The amount must be greater than 0 and at most 5000 per day." }],
  },
} as const;

export const completedImproveResponse: ImproveResponse = {
  status: "completed",
  contractVersion: CONTRACT_VERSION,
  reviewStatus: "proposed",
  title: "Transfer between own accounts",
  story: "As a customer, I want to transfer money between my accounts, so that I can manage my funds.",
  acceptanceCriteria: [{ id: "AC-1", text: "The amount must be greater than 0 and at most 5000 per day." }],
  changes: [
    {
      kind: "answer",
      sourceId: "Q-001",
      targetRef: "AC-1",
      before: "The amount must be greater than 0.",
      after: "The amount must be greater than 0 and at most 5000 per day.",
      reason: "Applies the answer to Q-001.",
    },
  ],
  openItems: [],
  meta: { model: "fake-model", attempts: 1 },
};

export const completedVerifyResponse: VerifyResponse = {
  status: "completed",
  contractVersion: CONTRACT_VERSION,
  reviewStatus: "proposed",
  verdicts: [{ findingId: "F-001", status: "resolved", quote: "at most 5000 per day" }],
  newProblems: [],
  meta: { model: "fake-model", attempts: 1 },
};

export const blockedImproveResponse: ImproveResponse = blockedResponse as ImproveResponse;
export const blockedVerifyResponse: VerifyResponse = blockedResponse as VerifyResponse;
export const failedImproveResponse: ImproveResponse = failedResponse as ImproveResponse;
export const failedVerifyResponse: VerifyResponse = failedResponse as VerifyResponse;

export const testConfig: AppConfig = {
  model: "fake-model",
  selectableModels: ["fake-model"],
  icaTimeoutMs: 180_000,
  maxConcurrentReviews: 2,
  webDistDir: null,
};

export interface RecordedCall {
  readonly input: unknown;
  readonly signal: AbortSignal | undefined;
}

export interface TestApp {
  readonly app: Awaited<ReturnType<typeof createServer>>;
  /** Calls that reached the fake review function. */
  readonly calls: RecordedCall[];
  readonly improveCalls: RecordedCall[];
  readonly verifyCalls: RecordedCall[];
  readonly logs: AccessLogEntry[];
}

/** Builds a server around fake agent functions. Nothing here touches the network. */
export async function buildTestApp(
  overrides: {
    review?: ReviewFn;
    improve?: ImproveFn;
    verify?: VerifyFn;
    config?: Partial<AppConfig>;
    options?: Partial<CreateServerOptions>;
  } = {},
): Promise<TestApp> {
  const calls: RecordedCall[] = [];
  const improveCalls: RecordedCall[] = [];
  const verifyCalls: RecordedCall[] = [];
  const logs: AccessLogEntry[] = [];
  const review: ReviewFn = overrides.review ?? (async () => completedResponse);
  const improve: ImproveFn = overrides.improve ?? (async () => completedImproveResponse);
  const verify: VerifyFn = overrides.verify ?? (async () => completedVerifyResponse);
  const app = await createServer({
    review: async (input, options) => {
      calls.push({ input, signal: options?.signal });
      return review(input, options);
    },
    improve: async (input, options) => {
      improveCalls.push({ input, signal: options?.signal });
      return improve(input, options);
    },
    verify: async (input, options) => {
      verifyCalls.push({ input, signal: options?.signal });
      return verify(input, options);
    },
    config: { ...testConfig, ...overrides.config },
    accessLog: (entry) => logs.push(entry),
    ...overrides.options,
  });
  return { app, calls, improveCalls, verifyCalls, logs };
}

/** A promise that can be settled from the outside, to hold a fake review open. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export const jsonHeaders = { "content-type": "application/json" } as const;
