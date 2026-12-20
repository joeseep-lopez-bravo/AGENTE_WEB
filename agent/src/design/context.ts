import type { FailedResponse, ResponseMeta, ReviewRequest } from "../contract/index.js";
import { DEFAULT_MAX_TOKENS } from "../config.js";
import { CANCELLED_MESSAGE, IcaError, type IcaMessage } from "../ica/index.js";
import { addUsage, failedResponse, type OperationDeps, type Parsed } from "../chain/runner.js";
import type { KnowledgeRoute } from "../knowledge/router.js";
import { KNOWLEDGE_VERSION } from "../knowledge/modules/index.js";
import type { Sampling } from "./sampling.js";

/** What the calls of one design operation have cost so far: every call counts, repairs included. */
export class Tally {
  attempts = 0;
  /** Calls made only to fix a reply: the one repair of an invalid reply and each targeted repair (not the stages themselves). */
  repairs = 0;
  /** HTTP calls ICA's security scan refused and the client repeated (`ResponseMeta.retries`). */
  retries = 0;
  usage: ReturnType<typeof addUsage>;
  private readonly startedAt = performance.now();

  /** The calls of one stage: its first attempt is the stage itself, every further one is a repair of an invalid reply. */
  add(meta: Pick<ResponseMeta, "attempts" | "usage" | "retries">): void {
    this.attempts += meta.attempts;
    this.repairs += Math.max(0, meta.attempts - 1);
    this.retries += meta.retries ?? 0;
    this.usage = addUsage(this.usage, meta.usage);
  }

  latencyMs(): number {
    return Math.round(performance.now() - this.startedAt);
  }
}

/** Everything a stage needs: the validated request, the dependencies with the sampling client, and the knowledge. */
export interface StageEnv {
  readonly request: ReviewRequest;
  readonly deps: OperationDeps;
  readonly model: string;
  readonly route: KnowledgeRoute;
  readonly tally: Tally;
  readonly sampling: Sampling;
}

export type StageResult<T> = { ok: true; value: T } | { ok: false; response: FailedResponse };

/** The meta every design response carries: the cost so far, the knowledge used and how the calls were sampled. */
export function buildMeta(env: StageEnv, model: string, extra: Partial<ResponseMeta> = {}): ResponseMeta {
  const sampling = env.sampling.summary();
  return {
    model,
    attempts: Math.max(env.tally.attempts, 1),
    repairs: env.tally.repairs,
    ...(env.tally.retries === 0 ? {} : { retries: env.tally.retries }),
    latencyMs: env.tally.latencyMs(),
    ...(env.tally.usage === undefined ? {} : { usage: env.tally.usage }),
    ...(env.route.modules.length === 0 ? {} : { knowledgeVersion: KNOWLEDGE_VERSION, knowledgeModules: env.route.modules.map((module) => module.id) }),
    ...(sampling === undefined ? {} : { sampling }),
    ...extra,
  };
}

export type RepairOutcome<T> =
  | { ok: true; value: T }
  /** The repair could not be used; `reason` says why. The stage keeps what it had and reports it as a failed check. */
  | { ok: false; reason: string }
  /** The operation was cancelled: nothing is partial about that, the whole operation stops. */
  | { ok: false; cancelled: FailedResponse };

/**
 * The targeted repair (K-07): ONE extra call that asks only for the missing pieces. It never throws and is never
 * retried. The conversation so far (the prompt, the accepted reply) is sent again, followed by the list of failed checks.
 */
export async function targetedRepairCall<T>(options: {
  env: StageEnv;
  conversation: readonly IcaMessage[];
  repair: IcaMessage;
  parse: (content: string) => Parsed<T>;
}): Promise<RepairOutcome<T>> {
  const { env, conversation, repair, parse } = options;
  const { deps, model } = env;
  if (deps.signal?.aborted) {
    return { ok: false, cancelled: failedResponse("internal_error", CANCELLED_MESSAGE, false) };
  }
  // The call is a repair from the moment it is made, whatever its outcome.
  env.tally.repairs += 1;
  try {
    const result = await env.sampling.client.chat({
      model,
      messages: [...conversation, repair],
      maxTokens: deps.maxTokens ?? DEFAULT_MAX_TOKENS,
      ...(deps.signal === undefined ? {} : { signal: deps.signal }),
    });
    env.tally.add({ attempts: 1, ...(result.usage === undefined ? {} : { usage: result.usage }), ...(result.retries === undefined ? {} : { retries: result.retries }) });
    if (result.finishReason === "length") {
      deps.onRejected?.({ errors: ["The targeted repair was cut off by the output token limit."], content: result.content, finishReason: result.finishReason });
      return { ok: false, reason: "the targeted repair reply was cut off by the output token limit" };
    }
    const parsed = parse(result.content);
    if (parsed.ok) return parsed;
    deps.onRejected?.({ errors: parsed.errors, content: result.content, finishReason: result.finishReason });
    return { ok: false, reason: `the targeted repair reply was rejected: ${parsed.errors.slice(0, 3).join(" | ")}` };
  } catch (error) {
    if (error instanceof IcaError) {
      if (error.message === CANCELLED_MESSAGE) return { ok: false, cancelled: error.toFailedResponse() };
      return { ok: false, reason: `the targeted repair call failed (${error.code})` };
    }
    return { ok: false, reason: "the targeted repair call failed unexpectedly" };
  }
}
