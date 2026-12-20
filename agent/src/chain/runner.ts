import type { ZodError } from "zod";
import { CONTRACT_VERSION, type FailedResponse, type ResponseMeta, type ReviewRequest } from "../contract/index.js";
import { DEFAULT_MAX_TOKENS } from "../config.js";
import type { KnowledgeModule } from "../knowledge/types.js";
import {
  CANCELLED_MESSAGE,
  IcaError,
  type IcaChatRequest,
  type IcaChatResult,
  type IcaMessage,
} from "../ica/index.js";

export interface ChatClient {
  chat(request: IcaChatRequest): Promise<IcaChatResult>;
}

/** What every operation (review, improve, verify) needs to talk to ICA. */
export interface OperationDeps {
  client: ChatClient;
  model: string;
  authorizedModels: readonly string[];
  /** Repair attempts after the first reply. Defaults to 1. */
  maxRepairs?: number;
  maxTokens?: number;
  /** Stops the operation and any ICA call in flight when aborted, so a caller that left stops spending tokens. */
  signal?: AbortSignal;
  /** Makes the request unique so ICA does not serve a cached reply. Used by evaluations only. */
  runTag?: string;
  /** Called every time a model reply is rejected, with the reasons and the raw reply. */
  onRejected?: (rejection: {
    errors: readonly string[];
    content: string;
    finishReason: string | undefined;
  }) => void;
  /**
   * How the `cases` mode writes the cases. `two_stage` (the default) is the test analysis followed by the test design,
   * with deterministic validators between them (K-05 to K-07). `single` is the original one-call prompt, kept to compare
   * before and after.
   */
  casesPipeline?: "two_stage" | "single";
  /** The knowledge modules the router chooses from. Defaults to the curated pack. */
  knowledgeModules?: readonly KnowledgeModule[];
  /** Token budget of the knowledge in one call. Defaults to 6000. */
  knowledgeBudgetTokens?: number;
  /**
   * Sampling temperature of the two stages. `"off"` sends none; absent reads `QA_AGENT_TEMPERATURE` and falls back to 0.2.
   * The `full` mode never sends one.
   */
  temperature?: number | "off";
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; errors: string[] };

export type RunResult<T> = { ok: true; value: T } | { ok: false; response: FailedResponse };

type Usage = NonNullable<IcaChatResult["usage"]>;

export function failedResponse(
  code: FailedResponse["error"]["code"],
  message: string,
  retryable: boolean,
): FailedResponse {
  return { status: "failed", contractVersion: CONTRACT_VERSION, error: { code, message, retryable } };
}

/** The model an operation uses: the one the request asks for, otherwise the configured one. */
export function modelFor(request: ReviewRequest, deps: OperationDeps): string {
  return request.model ?? deps.model;
}

export function invalidInput(error: ZodError): FailedResponse {
  const fields = error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
  return failedResponse("input_invalid", `The request is invalid. ${fields.join("; ")}`, false);
}

export function repairMessage(errors: readonly string[]): IcaMessage {
  return {
    role: "user",
    content: `Your previous reply was rejected:\n${errors.map((error) => `- ${error}`).join("\n")}\nReturn the corrected, complete JSON object only.`,
  };
}

export function addUsage(total: Usage | undefined, next: Usage | undefined): Usage | undefined {
  if (next === undefined) return total;
  if (total === undefined) return { ...next };
  return {
    promptTokens: total.promptTokens + next.promptTokens,
    completionTokens: total.completionTokens + next.completionTokens,
    totalTokens: total.totalTokens + next.totalTokens,
  };
}

/**
 * Calls ICA, validates the reply with `parse`, and asks for one repair when it is rejected.
 * Never throws. Cancellation is checked before every call, a reply cut off by the token limit is not
 * repaired, and `meta` always carries the model, the attempts, the total latency and the summed usage.
 */
export async function runWithRepair<T>(options: {
  deps: OperationDeps;
  model: string;
  messages: IcaMessage[];
  /** Human name of the operation, used in failure messages. */
  label: string;
  parse: (content: string, meta: ResponseMeta) => Parsed<T>;
}): Promise<RunResult<T>> {
  const { deps, model, messages, label, parse } = options;
  const maxRepairs = deps.maxRepairs ?? 1;
  const maxTokens = deps.maxTokens ?? DEFAULT_MAX_TOKENS;
  const startedAt = performance.now();
  let usage: Usage | undefined;
  let retries = 0;
  let lastErrors: string[] = [];

  try {
    for (let attempt = 0; attempt <= maxRepairs; attempt += 1) {
      // Checked before every call so a cancelled operation never starts a repair attempt.
      if (deps.signal?.aborted) {
        return { ok: false, response: failedResponse("internal_error", CANCELLED_MESSAGE, false) };
      }
      const result = await deps.client.chat({
        model,
        messages,
        maxTokens,
        ...(deps.signal === undefined ? {} : { signal: deps.signal }),
      });
      usage = addUsage(usage, result.usage);
      retries += result.retries ?? 0;

      // A cut-off reply cannot be repaired by resending it: it would only repeat the same overflow.
      if (result.finishReason === "length") {
        deps.onRejected?.({
          errors: ["The reply was cut off by the output token limit."],
          content: result.content,
          finishReason: result.finishReason,
        });
        return {
          ok: false,
          response: failedResponse(
            "invalid_model_output",
            `The model reply was cut off by the output token limit (${maxTokens} tokens). Increase QA_AGENT_MAX_TOKENS and try again.`,
            false,
          ),
        };
      }

      const parsed = parse(result.content, {
        model: result.model ?? model,
        attempts: attempt + 1,
        latencyMs: Math.round(performance.now() - startedAt),
        ...(usage === undefined ? {} : { usage }),
        ...(retries === 0 ? {} : { retries }),
      });
      if (parsed.ok) return parsed;

      lastErrors = parsed.errors;
      deps.onRejected?.({ errors: parsed.errors, content: result.content, finishReason: result.finishReason });
      messages.push({ role: "assistant", content: result.content }, repairMessage(parsed.errors));
    }
  } catch (error) {
    if (error instanceof IcaError) return { ok: false, response: error.toFailedResponse() };
    return { ok: false, response: failedResponse("internal_error", `The ${label} failed unexpectedly.`, false) };
  }

  return {
    ok: false,
    response: failedResponse(
      "invalid_model_output",
      `The model reply did not meet the output contract after ${maxRepairs + 1} attempts: ${lastErrors.slice(0, 3).join(" | ")}`,
      true,
    ),
  };
}
