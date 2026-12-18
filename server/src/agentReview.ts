import {
  improveStory,
  reviewStory,
  verifyImprovement,
  type ChatClient,
  type OperationDeps,
} from "@hackaton/qa-agent";
import type { ImproveFn, OperationOptions, ReviewFn, VerifyFn } from "./ports.js";

export interface AgentSettings {
  readonly client: ChatClient;
  readonly model: string;
  readonly authorizedModels: readonly string[];
  readonly maxTokens: number;
}

function depsFor(settings: AgentSettings, options: OperationOptions | undefined): OperationDeps {
  return {
    client: settings.client,
    model: settings.model,
    authorizedModels: settings.authorizedModels,
    maxTokens: settings.maxTokens,
    ...(options?.signal === undefined ? {} : { signal: options.signal }),
  };
}

/** Binds the agent's `reviewStory` to the settings read once at startup. The story text is never logged here. */
export function createAgentReview(settings: AgentSettings): ReviewFn {
  return (input, options) => reviewStory(input, depsFor(settings, options));
}

/** Binds `improveStory` to the same settings. */
export function createAgentImprove(settings: AgentSettings): ImproveFn {
  return (input, options) => improveStory(input, depsFor(settings, options));
}

/** Binds `verifyImprovement` to the same settings. */
export function createAgentVerify(settings: AgentSettings): VerifyFn {
  return (input, options) => verifyImprovement(input, depsFor(settings, options));
}
