import { resolve } from "node:path";
import { DEFAULT_TOKEN_BUDGET, MAX_TOKEN_BUDGET, MIN_TOKEN_BUDGET, VALIDATED_MODELS, isRestrictedModel, isValidModelId } from "@hackaton/qa-agent";
import { ALLOWED_HOSTS_VARIABLE, AllowedHostsError, parseAllowedHosts, type HostPolicy } from "./browser/hostGuard.js";

export const TOKEN_BUDGET_VARIABLE = "QA_AGENT_EXEC_TOKEN_BUDGET";

/** Raised when the server settings are invalid. Messages never echo the offending value. */
export class ServerConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServerConfigError";
  }
}

/** What the HTTP layer needs to know. It deliberately carries no ICA credential. */
export interface AppConfig {
  /** Model the agent uses when a request names none, reported by /api/health and /api/models. */
  readonly model: string;
  /** Models a request may name, the default first. The only list the browser is offered and the server accepts. */
  readonly selectableModels: readonly string[];
  /** Per-call ICA timeout of the agent. The HTTP timeouts are derived from it. */
  readonly icaTimeoutMs: number;
  readonly maxConcurrentReviews: number;
  /** Directory with the built web app, or null to serve only the API. */
  readonly webDistDir: string | null;
}

/** Process-level settings read from the environment, separate from the agent's own configuration. */
export interface ServerSettings {
  readonly host: string;
  readonly port: number;
  readonly webDistDir: string;
  readonly maxConcurrentReviews: number;
  /** `LOG_FAILURE_DETAIL=1`: print the real reason of a failed operation in the server terminal. Off by default. */
  readonly logFailureDetail: boolean;
  /**
   * `QA_AGENT_EXEC_ALLOWED_HOSTS`: which sites a web execution may visit. Default `*`: any public https site the
   * person types. A list of hosts (no `*`) restricts the runs to them; `*,localhost` adds explicit extras.
   */
  readonly execHostPolicy: HostPolicy;
  /**
   * `QA_AGENT_EXEC_TOKEN_BUDGET`: the most tokens the model calls of one web execution may add up to (X-44).
   * Default 400,000; between 10,000 and 5,000,000.
   */
  readonly execTokenBudget: number;
}

export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 8787;
export const DEFAULT_MAX_CONCURRENT_REVIEWS = 2;

// This file sits in server/src (tests) or server/dist (runtime): both are two levels below the repository root.
const defaultWebDistDir = resolve(import.meta.dirname, "..", "..", "web", "dist");

function readInteger(raw: string | undefined, name: string, min: number, max: number, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw.trim());
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ServerConfigError(`${name} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

export function loadServerConfig(env: Record<string, string | undefined> = process.env): ServerSettings {
  return {
    host: env["HOST"]?.trim() || DEFAULT_HOST,
    port: readInteger(env["PORT"], "PORT", 1, 65_535, DEFAULT_PORT),
    webDistDir: env["WEB_DIST_DIR"]?.trim() ? resolve(env["WEB_DIST_DIR"].trim()) : defaultWebDistDir,
    maxConcurrentReviews: readInteger(
      env["MAX_CONCURRENT_REVIEWS"],
      "MAX_CONCURRENT_REVIEWS",
      1,
      100,
      DEFAULT_MAX_CONCURRENT_REVIEWS,
    ),
    logFailureDetail: ["1", "true"].includes(env["LOG_FAILURE_DETAIL"]?.trim().toLowerCase() ?? ""),
    execHostPolicy: readHostPolicy(env[ALLOWED_HOSTS_VARIABLE]),
    execTokenBudget: readInteger(env[TOKEN_BUDGET_VARIABLE], TOKEN_BUDGET_VARIABLE, MIN_TOKEN_BUDGET, MAX_TOKEN_BUDGET, DEFAULT_TOKEN_BUDGET),
  };
}

function readHostPolicy(raw: string | undefined): HostPolicy {
  try {
    return parseAllowedHosts(raw);
  } catch (error) {
    // The message names the variable and the entry position, never the entry.
    if (error instanceof AllowedHostsError) throw new ServerConfigError(error.message);
    throw error;
  }
}

export const SELECTABLE_MODELS_VARIABLE = "QA_AGENT_SELECTABLE_MODELS";
export const MAX_SELECTABLE_MODELS = 20;

export interface SelectableModels {
  /** The models a request may name, the default first. */
  readonly models: readonly string[];
  /** Restricted ids found in the variable and left out of `models`. */
  readonly dropped: readonly string[];
}

/**
 * The models the browser may choose from (M-01). The default comes first; the variable adds the rest.
 * Restricted (`rits/*`) ids are left out and reported so the start-up can warn about them. An id that breaks the
 * request's character rule, or more than the maximum, is a configuration error, and no message echoes an id.
 */
export function loadSelectableModels(
  env: Record<string, string | undefined>,
  defaultModel: string,
): SelectableModels {
  const raw = env[SELECTABLE_MODELS_VARIABLE]?.trim();
  if (raw === undefined || raw === "") {
    return { models: [...new Set([defaultModel, ...VALIDATED_MODELS])], dropped: [] };
  }

  const listed = [...new Set(raw.split(",").map((id) => id.trim()).filter((id) => id.length > 0))];
  if (listed.length > MAX_SELECTABLE_MODELS) {
    throw new ServerConfigError(`${SELECTABLE_MODELS_VARIABLE} can list at most ${MAX_SELECTABLE_MODELS} models.`);
  }
  const invalidAt = listed.findIndex((id) => !isValidModelId(id));
  if (invalidAt !== -1) {
    throw new ServerConfigError(
      `${SELECTABLE_MODELS_VARIABLE} entry ${invalidAt + 1} is not a valid model id (1 to 100 letters, digits or . _ : / -).`,
    );
  }

  return {
    models: [...new Set([defaultModel, ...listed.filter((id) => !isRestrictedModel(id))])],
    dropped: listed.filter(isRestrictedModel),
  };
}

export function restrictedModelsWarning(dropped: readonly string[]): string {
  return `WARNING: ${SELECTABLE_MODELS_VARIABLE} lists models that ICA restricts, so they are not offered and any request for them is refused: ${dropped.join(", ")}.`;
}
