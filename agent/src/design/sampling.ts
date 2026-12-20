import { IcaError, type IcaChatRequest, type IcaChatResult } from "../ica/index.js";
import type { ChatClient } from "../chain/runner.js";
import type { ResponseMeta } from "../contract/index.js";

/**
 * Low-variance sampling for the two-stage case design (K-08). The same story gave 3 cases once and 7 another time, and
 * part of that is sampling noise, so the two stages ask for a low temperature. Not every model accepts the parameter:
 * when ICA refuses it, the call is repeated once without it, the fact is recorded in `meta.sampling`, and the process
 * remembers that this model refuses it so later calls skip it.
 */

export const DEFAULT_TEMPERATURE = 0.2;
export const TEMPERATURE_VARIABLE = "QA_AGENT_TEMPERATURE";
const MAX_TEMPERATURE = 2;

/**
 * The temperature to ask for. An explicit value wins; otherwise `QA_AGENT_TEMPERATURE` ("off" disables, a number from 0
 * to 2 overrides); otherwise 0.2. A value that is not a number in range is ignored and the default stays, because a typo
 * in an environment variable should not stop a review. `undefined` means "send no temperature".
 */
export function resolveTemperature(
  configured: number | "off" | undefined,
  env: Record<string, string | undefined> = process.env,
): number | undefined {
  if (configured === "off") return undefined;
  if (configured !== undefined) return configured;
  const raw = env[TEMPERATURE_VARIABLE]?.trim().toLowerCase();
  if (raw === undefined || raw === "") return DEFAULT_TEMPERATURE;
  if (raw === "off") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 && value <= MAX_TEMPERATURE ? value : DEFAULT_TEMPERATURE;
}

/** Models that refused the temperature parameter in this process. Reset only by tests. */
const rejectedModels = new Set<string>();

export const temperatureRejectedFor = (model: string): boolean => rejectedModels.has(model);
export const resetSamplingMemory = (): void => rejectedModels.clear();

/** ICA answered "bad request" (400) or "unprocessable" (422) and the sanitized detail names the temperature. */
export function isTemperatureRejection(error: unknown): boolean {
  return error instanceof IcaError && (error.status === 400 || error.status === 422) && /temperature/i.test(error.message);
}

export interface Sampling {
  /** The client to hand to the operations: it adds the temperature and handles the refusal. */
  readonly client: ChatClient;
  /** What `meta.sampling` should say after the calls made so far; `undefined` when sampling was not used or refused. */
  summary(): ResponseMeta["sampling"];
}

export function withSampling(client: ChatClient, temperature: number | undefined): Sampling {
  let refused = false;
  let used: number | undefined;

  const wrapped: ChatClient = {
    async chat(request: IcaChatRequest): Promise<IcaChatResult> {
      if (temperature === undefined) return client.chat(request);
      if (rejectedModels.has(request.model)) {
        refused = true;
        return client.chat(request);
      }
      try {
        const result = await client.chat({ ...request, temperature });
        used = temperature;
        return result;
      } catch (error) {
        if (!isTemperatureRejection(error)) throw error;
        // Once per process and model: the refusal is a property of the model, not of this call.
        rejectedModels.add(request.model);
        refused = true;
        return client.chat(request);
      }
    },
  };

  return {
    client: wrapped,
    summary: () => {
      if (used === undefined && !refused) return undefined;
      return { ...(used === undefined ? {} : { temperature: used }), ...(refused ? { temperatureRejected: true } : {}) };
    },
  };
}
