import { z } from "zod";
import { assertSafeBaseUrl, assertValidApiKey } from "../config.js";
import { IcaError, errorForStatus } from "./errors.js";

export type IcaNamespace = "chat-models" | "assistants" | "agents" | "digital-workforce";

export interface IcaMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface IcaChatRequest {
  model: string;
  messages: IcaMessage[];
  temperature?: number;
  maxTokens?: number;
  /** Aborts the call when the caller no longer needs the reply. Combined with the client timeout. */
  signal?: AbortSignal;
}

export interface IcaChatResult {
  content: string;
  model: string | undefined;
  finishReason: string | undefined;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number } | undefined;
  /**
   * HTTP calls repeated because ICA's security scan refused the first one (see `SCAN_REFUSAL`). Absent when there was no
   * retry. A refused call carries no usage, so the tokens of `usage` are those of the call that answered.
   */
  retries?: number;
}

export interface IcaClientOptions {
  apiKey: string;
  baseUrl: string;
  namespace?: IcaNamespace;
  timeoutMs?: number;
  /** Wait before the single retry of a scan refusal. Defaults to 1500 ms; tests pass 0. */
  scanRetryDelayMs?: number;
  allowCustomHost?: boolean;
  fetch?: typeof fetch;
}

const ChatEnvelopeSchema = z.object({
  model: z.string().optional(),
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullish(),
        message: z.object({ content: z.string() }),
      }),
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.number(),
      completion_tokens: z.number(),
      total_tokens: z.number(),
    })
    .optional(),
});

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_DETAIL_LENGTH = 200;
const DEFAULT_SCAN_RETRY_DELAY_MS = 1500;
export const CANCELLED_MESSAGE = "The review was cancelled by the caller.";

/**
 * ICA's gateway sometimes refuses a valid call with `HTTP 400: Security scan failed - configuration error`. It is
 * transient (the same request passes on the next run) and not about our request, so the client repeats the call ONCE.
 * Only this exact message: any other 400 is a real bad request and is never retried here.
 */
const SCAN_REFUSAL = "Security scan failed";

const isScanRefusal = (error: unknown): boolean =>
  error instanceof IcaError && error.status === 400 && error.message.includes(SCAN_REFUSAL);

/** Waits, and stops early when the caller cancels: a cancelled review must not sit out the delay. */
function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cancelled = () => reject(new IcaError("internal_error", CANCELLED_MESSAGE, false));
    if (signal?.aborted) return cancelled();
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cancelled();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export class IcaClient {
  private readonly baseUrl: string;
  private readonly namespace: IcaNamespace;
  private readonly timeoutMs: number;
  private readonly scanRetryDelayMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly apiKey: string;

  constructor(options: IcaClientOptions) {
    this.apiKey = assertValidApiKey(options.apiKey);
    this.baseUrl = assertSafeBaseUrl(options.baseUrl, options.allowCustomHost ?? false);
    this.namespace = options.namespace ?? "chat-models";
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.scanRetryDelayMs = options.scanRetryDelayMs ?? DEFAULT_SCAN_RETRY_DELAY_MS;
    this.fetchImpl = options.fetch ?? fetch;
  }

  /** One chat call. A refusal of ICA's security scan is repeated once after a short pause; a second refusal is reported as it is. */
  async chat(request: IcaChatRequest): Promise<IcaChatResult> {
    try {
      return await this.chatOnce(request);
    } catch (error) {
      if (!isScanRefusal(error)) throw error;
      await pause(this.scanRetryDelayMs, request.signal);
      const result = await this.chatOnce(request);
      return { ...result, retries: 1 };
    }
  }

  private async chatOnce(request: IcaChatRequest): Promise<IcaChatResult> {
    const body: Record<string, unknown> = {
      model: request.model,
      messages: request.messages,
      stream: false,
    };
    if (request.temperature !== undefined) body["temperature"] = request.temperature;
    if (request.maxTokens !== undefined) body["max_tokens"] = request.maxTokens;

    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const signal =
      request.signal === undefined ? timeoutSignal : AbortSignal.any([timeoutSignal, request.signal]);

    let response: Response;
    let rawBody: string;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/${this.namespace}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal,
        // The base URL is checked once; a redirect would carry the bearer token to wherever it points.
        redirect: "error",
      });
      rawBody = await response.text();
    } catch (error) {
      // A caller abort is not an ICA fault: report it as such before the timeout and network mappings.
      if (request.signal?.aborted) {
        throw new IcaError("internal_error", CANCELLED_MESSAGE, false);
      }
      if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
        throw new IcaError("timeout", `ICA did not respond within ${this.timeoutMs} ms.`, true);
      }
      throw new IcaError("ica_unavailable", "Could not reach ICA.", true);
    }
    if (!response.ok) {
      const { code, retryable } = errorForStatus(response.status);
      throw new IcaError(
        code,
        `ICA responded with HTTP ${response.status}${this.describeDetail(rawBody)}`,
        retryable,
        response.status,
      );
    }

    const envelope = ChatEnvelopeSchema.safeParse(this.parseJson(rawBody));
    if (!envelope.success) {
      throw new IcaError("ica_unavailable", "ICA returned an unexpected response shape.", false);
    }

    const { choices, usage, model } = envelope.data;
    const choice = choices[0]!;
    return {
      content: choice.message.content,
      model,
      finishReason: choice.finish_reason ?? undefined,
      usage: usage
        ? {
            promptTokens: usage.prompt_tokens,
            completionTokens: usage.completion_tokens,
            totalTokens: usage.total_tokens,
          }
        : undefined,
    };
  }

  private parseJson(raw: string): unknown {
    try {
      return JSON.parse(raw);
    } catch {
      return undefined;
    }
  }

  private describeDetail(raw: string): string {
    const parsed = this.parseJson(raw);
    const detail =
      typeof parsed === "object" && parsed !== null && "detail" in parsed
        ? String((parsed as { detail: unknown }).detail)
        : "";
    if (detail === "") return ".";
    const redacted = detail.split(this.apiKey).join("[redacted]");
    return `: ${redacted.slice(0, MAX_DETAIL_LENGTH)}`;
  }
}
