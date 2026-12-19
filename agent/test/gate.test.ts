import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";
import { ReviewRequestSchema, ReviewResponseSchema } from "../src/contract/index.js";
import { evaluateGate } from "../src/gate/index.js";

const baseRequest = {
  title: "Transfer between own accounts",
  story: "As a customer, I want to transfer money between my accounts.",
  acceptanceCriteria: [{ id: "AC-1", text: "The amount must be greater than 0." }],
  language: "en" as const,
  dataAuthorization: { classification: "synthetic" as const },
};

const request = (overrides: Record<string, unknown> = {}) =>
  ReviewRequestSchema.parse({ ...baseRequest, ...overrides });

const authorized = {
  classification: "authorized" as const,
  authorizationRef: "SEC-123",
};

describe("evaluateGate", () => {
  it("allows synthetic data with a permitted model and returns the model to use", () => {
    const result = evaluateGate(request(), "claude-sonnet-5-5", { authorizedModels: [] });
    expect(result).toEqual({ allowed: true, model: "claude-sonnet-5-5" });
  });

  it("blocks authorized data when no model is approved for it", () => {
    const result = evaluateGate(request({ dataAuthorization: authorized }), "claude-sonnet-5-5", {
      authorizedModels: [],
    });
    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.response.reason).toBe("authorization_missing");
      expect(ReviewResponseSchema.safeParse(result.response).success).toBe(true);
    }
  });

  it("blocks authorized data on a model that is not in the approved list", () => {
    const result = evaluateGate(request({ dataAuthorization: authorized }), "gpt-6.1-terra", {
      authorizedModels: ["claude-sonnet-5-5"],
    });
    expect(result.allowed).toBe(false);
    if (!result.allowed) expect(result.response.reason).toBe("model_not_permitted");
  });

  it("allows authorized data on an approved model", () => {
    const result = evaluateGate(request({ dataAuthorization: authorized }), "claude-sonnet-5-5", {
      authorizedModels: ["claude-sonnet-5-5"],
    });
    expect(result.allowed).toBe(true);
  });

  it("blocks restricted models even for synthetic data", () => {
    const result = evaluateGate(request(), "rits/zai-org/glm-5-3", { authorizedModels: [] });
    expect(result.allowed).toBe(false);
    if (!result.allowed) expect(result.response.reason).toBe("model_not_permitted");
  });

  it("matches restricted model prefixes regardless of case", () => {
    const result = evaluateGate(request(), "RITS/zai-org/glm-5-3", { authorizedModels: [] });
    expect(result.allowed).toBe(false);
  });

  it("blocks input that contains credentials and does not echo them", () => {
    const secret = "sk-abcdef1234567890abcdef";
    const result = evaluateGate(
      request({
        acceptanceCriteria: [{ id: "AC-1", text: `Call the API with key ${secret} to log in.` }],
      }),
      "claude-sonnet-5-5",
      { authorizedModels: [] },
    );
    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.response.reason).toBe("credentials_detected");
      const serialized = JSON.stringify(result.response);
      expect(serialized).not.toContain(secret);
      expect(serialized).toContain("AC-1");
    }
  });

  it.each([
    ["password assignment", "The login uses password: hunter2secret for the admin."],
    ["bearer token", "Send header Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789"],
    ["private key", "-----BEGIN RSA PRIVATE KEY-----"],
    ["cloud access key", "The key AKIAABCDEFGHIJKLMNOP is used."],
    ["prefixed identifier", "Set access_token=abcdef123456 before calling."],
    ["secret identifier", "Use client_secret: s3cr3tvalue in the request."],
    ["uppercase env variable", "Export DB_PASSWORD=Hunter2Hunter2 first."],
    ["quoted JSON value", 'Body is {"password": "hunter2hunter2"}.'],
    ["Spanish keyword", "La contraseña: hunter2hunter2 es del administrador."],
    ["secret that only starts like a placeholder", "La contraseña: {{hunter2hunter2 es del administrador."],
    ["spoken form", "The password is hunter2hunter2 for the admin."],
    ["URL with credentials", "Connect to postgres://admin:S3cretPass@db.internal:5432/app."],
    ["JWT", "Token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123 was issued."],
    ["GitHub token", "Clone with ghp_abcdefghijklmnopqrstuvwxyz0123456789."],
    ["basic auth header", "Send Authorization: Basic dXNlcjpwYXNzd29yZDEyMzQ1Ng== to log in."],
    ["Anthropic-style key", "Use sk-ant-api03-abcdefghijkl for the call."],
  ])("detects %s in the story", (_name, story) => {
    const result = evaluateGate(request({ story }), "claude-sonnet-5-5", { authorizedModels: [] });
    expect(result.allowed).toBe(false);
  });

  it.each([
    "As a user, I want to reset my password so that I can sign in again.",
    "Password: minimum 8 characters.",
    "Password: 8-characters minimum.",
    "Token: expires after 30 minutes.",
    "The password: required field.",
    "Secret: question must be answered.",
    "Contraseña: {{password}}",
    "Password: {{password}}.",
    "El token es {{api_token}}",
  ])("does not flag ordinary text: %s", (story) => {
    const result = evaluateGate(request({ story }), "claude-sonnet-5-5", { authorizedModels: [] });
    expect(result.allowed).toBe(true);
  });
  it("does not flag ordinary text in the extra fields it is asked to scan", () => {
    const result = evaluateGate(request(), "claude-sonnet-5-5", { authorizedModels: [] }, [
      ["questions[Q-001].answer", "Password: minimum 8 characters."],
      ["questions[Q-002].comment", undefined],
    ]);
    expect(result.allowed).toBe(true);
  });

  it("scans extra human text fields with the same credential patterns and names them without their value", () => {
    const secret = "sk-abcdef1234567890abcdef";
    const result = evaluateGate(request(), "claude-sonnet-5-5", { authorizedModels: [] }, [
      ["questions[Q-001].answer", `The key is ${secret}`],
      ["assumptions[A-001].comment", "The password is hunter2hunter2 for the admin."],
    ]);
    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.response.reason).toBe("credentials_detected");
      const serialized = JSON.stringify(result.response);
      expect(serialized).toContain("questions[Q-001].answer");
      expect(serialized).toContain("assumptions[A-001].comment");
      expect(serialized).not.toContain(secret);
      expect(serialized).not.toContain("hunter2hunter2");
    }
  });
});

describe("loadConfig", () => {
  const env = { ICA_API_KEY: "sk-test-key-value-1234567890" };

  it("applies defaults", () => {
    const config = loadConfig(env);
    expect(config.baseUrl).toBe("https://api.servicesessentials.ibm.com/v1");
    expect(config.authorizedModels).toEqual([]);
    expect(config.timeoutMs).toBe(180_000);
  });

  it("parses a custom timeout", () => {
    expect(loadConfig({ ...env, ICA_TIMEOUT_MS: "90000" }).timeoutMs).toBe(90_000);
  });

  it("defaults the output token limit and parses a custom one", () => {
    expect(loadConfig(env).maxTokens).toBe(16_000);
    expect(loadConfig({ ...env, QA_AGENT_MAX_TOKENS: "24000" }).maxTokens).toBe(24_000);
  });

  it.each(["abc", "0", "100", "-5", "1.5"])("refuses the invalid token limit %s", (QA_AGENT_MAX_TOKENS) => {
    expect(() => loadConfig({ ...env, QA_AGENT_MAX_TOKENS })).toThrow(ConfigError);
  });

  it.each(["abc", "0", "500", "-1", "1.5", "600001"])("refuses the invalid timeout %s", (ICA_TIMEOUT_MS) => {
    expect(() => loadConfig({ ...env, ICA_TIMEOUT_MS })).toThrow(ConfigError);
  });

  it("accepts the largest allowed timeout", () => {
    expect(loadConfig({ ...env, ICA_TIMEOUT_MS: "600000" }).timeoutMs).toBe(600_000);
  });

  it("parses the approved model list", () => {
    const config = loadConfig({ ...env, QA_AGENT_AUTHORIZED_MODELS: " a , b ,," });
    expect(config.authorizedModels).toEqual(["a", "b"]);
  });

  it("fails without an API key", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
  });

  it("refuses a non-https base URL so the key is never sent in clear text", () => {
    expect(() => loadConfig({ ...env, ICA_BASE_URL: "http://api.example.ibm.com/v1" })).toThrow(
      ConfigError,
    );
  });

  it.each([
    "https://evil.example.com/v1",
    "https://evilibm.com/v1",
    "https://ibm.com.evil.tld/v1",
    "https://api.servicesessentials.ibm.com@evil.tld/v1",
    "https://user:pw@api.servicesessentials.ibm.com/v1",
    "not a url",
  ])("refuses the base URL %s", (ICA_BASE_URL) => {
    expect(() => loadConfig({ ...env, ICA_BASE_URL })).toThrow(ConfigError);
  });

  it("accepts another ibm.com host", () => {
    const config = loadConfig({ ...env, ICA_BASE_URL: "https://eu.api.ibm.com/v1/" });
    expect(config.baseUrl).toBe("https://eu.api.ibm.com/v1");
  });

  it("accepts a custom host only with the explicit override", () => {
    const config = loadConfig({
      ...env,
      ICA_BASE_URL: "https://ica.example.com/v1",
      ICA_ALLOW_CUSTOM_HOST: "true",
    });
    expect(config.baseUrl).toBe("https://ica.example.com/v1");
  });

  it.each(["", "   ", "key with spaces", "key\nnewline", "clavé-non-ascii"])(
    "refuses the invalid API key %j",
    (ICA_API_KEY) => {
      expect(() => loadConfig({ ICA_API_KEY })).toThrow(ConfigError);
    },
  );
});
