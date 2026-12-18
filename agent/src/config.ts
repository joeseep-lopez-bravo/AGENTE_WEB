export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export interface AgentConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  authorizedModels: readonly string[];
  allowCustomHost: boolean;
  timeoutMs: number;
  maxTokens: number;
}

export const DEFAULT_BASE_URL = "https://api.servicesessentials.ibm.com/v1";
export const DEFAULT_MODEL = "gpt-6.1-terra";
// A full review is a long generation, so the default is well above the 60 s of a short prompt.
export const DEFAULT_TIMEOUT_MS = 180_000;
const MIN_TIMEOUT_MS = 1_000;
// Beyond a few minutes a review is stuck, and a value near 2^31 ms overflows the platform timers.
const MAX_TIMEOUT_MS = 600_000;
// Reasoning models spend part of the output budget thinking; 8000 cut a nine-case review in half.
export const DEFAULT_MAX_TOKENS = 16_000;
const MIN_MAX_TOKENS = 256;

const ALLOWED_HOST_SUFFIX = ".ibm.com";

/** Validates the ICA base URL so the API key and the story text can only go to an ibm.com host over https. */
export function assertSafeBaseUrl(raw: string, allowCustomHost = false): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError("ICA_BASE_URL is not a valid URL.");
  }
  if (url.protocol !== "https:") {
    throw new ConfigError("ICA_BASE_URL must use https so the API key is never sent in clear text.");
  }
  if (url.username !== "" || url.password !== "") {
    throw new ConfigError("ICA_BASE_URL must not contain credentials.");
  }
  const host = url.hostname.toLowerCase();
  if (!allowCustomHost && host !== "ibm.com" && !host.endsWith(ALLOWED_HOST_SUFFIX)) {
    throw new ConfigError(
      `ICA_BASE_URL host "${host}" is not an ibm.com host. Set ICA_ALLOW_CUSTOM_HOST=true only if Security/IT confirmed it.`,
    );
  }
  return url.toString().replace(/\/+$/, "");
}

export function assertValidApiKey(apiKey: string): string {
  if (!/^[\x21-\x7E]+$/.test(apiKey)) {
    throw new ConfigError("ICA_API_KEY is empty or contains whitespace or non-ASCII characters.");
  }
  return apiKey;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): AgentConfig {
  const rawKey = env["ICA_API_KEY"]?.trim();
  if (!rawKey) {
    throw new ConfigError("ICA_API_KEY is not set. Export it in your shell; never store it in files.");
  }

  const rawTimeout = env["ICA_TIMEOUT_MS"]?.trim();
  const timeoutMs = rawTimeout ? Number(rawTimeout) : DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) {
    throw new ConfigError(`ICA_TIMEOUT_MS must be an integer between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS}.`);
  }

  const rawMaxTokens = env["QA_AGENT_MAX_TOKENS"]?.trim();
  const maxTokens = rawMaxTokens ? Number(rawMaxTokens) : DEFAULT_MAX_TOKENS;
  if (!Number.isInteger(maxTokens) || maxTokens < MIN_MAX_TOKENS) {
    throw new ConfigError(`QA_AGENT_MAX_TOKENS must be an integer of at least ${MIN_MAX_TOKENS}.`);
  }

  const allowCustomHost = env["ICA_ALLOW_CUSTOM_HOST"]?.trim().toLowerCase() === "true";
  const baseUrl = assertSafeBaseUrl(env["ICA_BASE_URL"]?.trim() || DEFAULT_BASE_URL, allowCustomHost);

  const authorizedModels = (env["QA_AGENT_AUTHORIZED_MODELS"] ?? "")
    .split(",")
    .map((model) => model.trim())
    .filter((model) => model.length > 0);

  return {
    apiKey: assertValidApiKey(rawKey),
    baseUrl,
    model: env["QA_AGENT_MODEL"]?.trim() || DEFAULT_MODEL,
    authorizedModels,
    allowCustomHost,
    timeoutMs,
    maxTokens,
  };
}
