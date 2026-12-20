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

  // Product decision: the application works with test data, so the text is never scanned for credentials. Every shape the
  // former detector refused now goes through, in the story, the criteria, the context and every other field.
  const CREDENTIAL_SHAPES: Array<[string, string]> = [
    ["API key", "Call the API with key sk-abcdef1234567890abcdef to log in."],
    ["password assignment", "The login uses password: hunter2secret for the admin."],
    ["bearer token", "Send header Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789"],
    ["Bearer with dots", "Send Bearer abc.def.ghi.0123456789.abcdef in the header."],
    ["private key", "-----BEGIN RSA PRIVATE KEY-----"],
    ["cloud access key", "The key AKIAABCDEFGHIJKLMNOP is used."],
    ["prefixed identifier", "Set access_token=abcdef123456 before calling."],
    ["secret identifier", "Use client_secret: s3cr3tvalue in the request."],
    ["uppercase env variable", "Export DB_PASSWORD=Hunter2Hunter2 first."],
    ["quoted JSON value", 'Body is {"password": "hunter2hunter2"}.'],
    ["Spanish keyword", "La contraseña: hunter2hunter2 es del administrador."],
    ["spoken form", "The password is hunter2hunter2 for the admin."],
    ["URL with credentials", "Connect to postgres://admin:S3cretPass@db.internal:5432/app."],
    ["JWT", "Token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123 was issued."],
    ["GitHub token", "Clone with ghp_abcdefghijklmnopqrstuvwxyz0123456789."],
    ["basic auth header", "Send Authorization: Basic dXNlcjpwYXNzd29yZDEyMzQ1Ng== to log in."],
    ["Anthropic-style key", "Use sk-ant-api03-abcdefghijkl for the call."],
    ["saucedemo credentials", "Usuario: standard_user, Contraseña: secret_sauce"],
    ["saucedemo messages", 'Usuario vacío: "Epic sadface: Username is required". Contraseña vacía: "Epic sadface: Password is required".'],
  ];

  it.each(CREDENTIAL_SHAPES)("lets %s through in the story, a criterion and the context", (_name, text) => {
    for (const overrides of [{ story: text }, { acceptanceCriteria: [{ id: "AC-1", text }] }, { context: text }, { title: text }]) {
      const result = evaluateGate(request(overrides), "claude-sonnet-5-5", { authorizedModels: [] });
      expect(result).toEqual({ allowed: true, model: "claude-sonnet-5-5" });
    }
  });

  it.each([
    "As a user, I want to reset my password so that I can sign in again.",
    "Password: minimum 8 characters.",
    "Token: expires after 30 minutes.",
    "Contraseña: {{password}}",
  ])("lets ordinary text through too: %s", (story) => {
    expect(evaluateGate(request({ story }), "claude-sonnet-5-5", { authorizedModels: [] }).allowed).toBe(true);
  });

  it("still applies the rules that are not about the text: the data classification and the restricted models", () => {
    const secretStory = request({ story: "The password is hunter2hunter2 for the admin.", dataAuthorization: authorized });
    const result = evaluateGate(secretStory, "claude-sonnet-5-5", { authorizedModels: [] });
    expect(result.allowed).toBe(false);
    if (!result.allowed) expect(result.response.reason).toBe("authorization_missing");
    expect(evaluateGate(request({ story: "password: hunter2secret" }), "rits/zai-org/glm-5-3", { authorizedModels: [] }).allowed).toBe(false);
  });

  it("keeps parsing a blocked response with the former reason, but the gate never emits it", () => {
    const old = { status: "blocked", contractVersion: "0.5.0", reason: "credentials_detected", requiredValidation: ["Remove them."] };
    expect(ReviewResponseSchema.safeParse(old).success).toBe(true);
    for (const [, text] of CREDENTIAL_SHAPES) {
      const result = evaluateGate(request({ story: text, context: text }), "claude-sonnet-5-5", { authorizedModels: [] });
      expect(result.allowed).toBe(true);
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
