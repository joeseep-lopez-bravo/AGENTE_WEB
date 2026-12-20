import { afterEach, describe, expect, it } from "vitest";
import {
  buildTestApp,
  completedImproveResponse,
  completedResponse,
  completedVerifyResponse,
  deferred,
  jsonHeaders,
  validImproveRequest,
  validRequest,
  validVerifyRequest,
  type RecordedCall,
  type TestApp,
} from "./helpers.js";

const open: TestApp[] = [];
async function build(...args: Parameters<typeof buildTestApp>): Promise<TestApp> {
  const testApp = await buildTestApp(...args);
  open.push(testApp);
  return testApp;
}
afterEach(async () => {
  await Promise.all(open.splice(0).map(({ app }) => app.close()));
});

const selectableModels = ["gpt-6.1-terra", "claude-sonnet-5-5", "custom-x"] as const;
const modelConfig = { model: "gpt-6.1-terra", selectableModels };
const ALLOWED_LIST = "gpt-6.1-terra, claude-sonnet-5-5, custom-x";

const getModels = (testApp: TestApp, headers: Record<string, string> = {}, url = "/api/models") =>
  testApp.app.inject({ method: "GET", url, headers });

describe("GET /api/models (M-02)", () => {
  it("answers the default and the selectable models with label and validated flag", async () => {
    const testApp = await build({ config: modelConfig });
    const reply = await getModels(testApp);

    expect(reply.statusCode).toBe(200);
    expect(reply.headers["content-type"]).toMatch(/^application\/json/);
    expect(JSON.parse(reply.body)).toEqual({
      default: "gpt-6.1-terra",
      models: [
        { id: "gpt-6.1-terra", label: "GPT-6.1 Terra", validated: true },
        { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", validated: true },
        { id: "custom-x", label: "custom-x", validated: false },
      ],
    });
  });

  it("labels and flags a default that is not an evaluated model", async () => {
    const testApp = await build({ config: { model: "custom-y", selectableModels: ["custom-y"] } });
    expect(JSON.parse((await getModels(testApp)).body)).toEqual({
      default: "custom-y",
      models: [{ id: "custom-y", label: "custom-y", validated: false }],
    });
  });

  it("sends the security headers and forbids caching", async () => {
    const testApp = await build({ config: modelConfig });
    const reply = await getModels(testApp);
    expect(reply.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(reply.headers["x-content-type-options"]).toBe("nosniff");
    expect(reply.headers["referrer-policy"]).toBe("no-referrer");
    expect(reply.headers["cache-control"]).toBe("no-store");
  });

  it.each(["cross-site", "same-site"])("refuses Sec-Fetch-Site: %s with a contract failure", async (site) => {
    const testApp = await build({ config: modelConfig });
    const reply = await getModels(testApp, { "sec-fetch-site": site });
    expect(reply.statusCode).toBe(403);
    expect(JSON.parse(reply.body)).toMatchObject({ status: "failed", error: { code: "input_invalid" } });
    expect(reply.body).not.toContain("custom-x");
  });

  it.each([{ "sec-fetch-site": "same-origin" }, { "sec-fetch-site": "none" }, {}])("accepts %j", async (headers) => {
    const testApp = await build({ config: modelConfig });
    expect((await getModels(testApp, headers)).statusCode).toBe(200);
  });

  it("refuses a Host that is not loopback, so DNS rebinding cannot read the list", async () => {
    const testApp = await build({ config: modelConfig, options: { allowedHosts: ["127.0.0.1", "localhost"] } });
    const refused = await getModels(testApp, { host: "attacker.example.com" });
    expect(refused.statusCode).toBe(403);
    expect(refused.body).not.toContain("custom-x");
    expect((await getModels(testApp, { host: "localhost:8787" })).statusCode).toBe(200);
  });

  it("takes no input: a query string is never echoed and the access log keeps only the usual fields", async () => {
    const testApp = await build({ config: modelConfig });
    const reply = await getModels(testApp, {}, "/api/models?model=ECHO-ME&x=<script>");
    expect(reply.statusCode).toBe(200);
    expect(reply.body).not.toContain("ECHO-ME");
    expect(reply.body).not.toContain("script");
    expect(testApp.logs).toEqual([
      { method: "GET", path: "/api/models", statusCode: 200, durationMs: expect.any(Number) },
    ]);
  });

  it.each(["POST", "PUT", "DELETE"] as const)("answers a contract 404 to %s", async (method) => {
    const testApp = await build({ config: modelConfig });
    const reply = await testApp.app.inject({ method, url: "/api/models", headers: jsonHeaders, payload: "{}" });
    expect(reply.statusCode).toBe(404);
    expect(JSON.parse(reply.body)).toMatchObject({ status: "failed", error: { code: "input_invalid" } });
  });
});

interface Route {
  readonly operation: "review" | "improve" | "verify";
  readonly url: string;
  readonly bodyWithModel: (model: unknown) => object;
  readonly completed: unknown;
  readonly callsOf: (testApp: TestApp) => RecordedCall[];
  readonly schemaPath: string;
}

const routes: readonly Route[] = [
  {
    operation: "review",
    url: "/api/review",
    bodyWithModel: (model) => ({ ...validRequest, model }),
    completed: completedResponse,
    callsOf: (testApp) => testApp.calls,
    schemaPath: "model",
  },
  {
    operation: "improve",
    url: "/api/improve",
    bodyWithModel: (model) => ({ ...validImproveRequest, original: { ...validRequest, model } }),
    completed: completedImproveResponse,
    callsOf: (testApp) => testApp.improveCalls,
    schemaPath: "original.model",
  },
  {
    operation: "verify",
    url: "/api/verify",
    bodyWithModel: (model) => ({ ...validVerifyRequest, original: { ...validRequest, model } }),
    completed: completedVerifyResponse,
    callsOf: (testApp) => testApp.verifyCalls,
    schemaPath: "original.model",
  },
];

const send = (testApp: TestApp, url: string, payload: object) =>
  testApp.app.inject({ method: "POST", url, headers: jsonHeaders, payload: JSON.stringify(payload) });

describe.each(routes)("POST $url: model that is not selectable (M-05, AC-M2)", (route) => {
  it("answers HTTP 400 input_invalid in Spanish naming the model and the allowed ones, with no agent call", async () => {
    const testApp = await build({ config: modelConfig });
    const reply = await send(testApp, route.url, route.bodyWithModel("other_model"));

    expect(reply.statusCode).toBe(400);
    expect(JSON.parse(reply.body)).toEqual({
      status: "failed",
      contractVersion: "0.6.0",
      error: {
        code: "input_invalid",
        message: `El modelo «other_model» no está disponible. Modelos permitidos: ${ALLOWED_LIST}.`,
        retryable: false,
      },
    });
    expect(route.callsOf(testApp)).toHaveLength(0);
  });

  it("refuses a restricted model that the list never offered (AC-M3)", async () => {
    const testApp = await build({ config: modelConfig });
    const reply = await send(testApp, route.url, route.bodyWithModel("rits/zai-org/glm-5-3"));
    expect(reply.statusCode).toBe(400);
    expect(JSON.parse(reply.body).error.code).toBe("input_invalid");
    expect(route.callsOf(testApp)).toHaveLength(0);
  });

  it("names the model with word characters only, at most 60 of them", async () => {
    const testApp = await build({ config: modelConfig });
    const slashed = JSON.parse((await send(testApp, route.url, route.bodyWithModel("rits/zai-org:1.5"))).body);
    expect(slashed.error.message).toContain("«rits?zai?org?1?5»");

    const long = JSON.parse((await send(testApp, route.url, route.bodyWithModel("m".repeat(100)))).body);
    expect(long.error.message).toContain(`«${"m".repeat(60)}»`);
    expect(long.error.message).not.toContain("m".repeat(61));
  });

  it("is decided before a slot is taken: a busy server still answers 400, not 429", async () => {
    const gate = deferred<unknown>();
    const testApp = await build({
      ...(({ [route.operation]: () => gate.promise }) as Parameters<typeof buildTestApp>[0]),
      config: { ...modelConfig, maxConcurrentReviews: 1 },
    });

    const pending = send(testApp, route.url, route.bodyWithModel("custom-x"));
    await expect.poll(() => route.callsOf(testApp).length).toBe(1);

    const rejected = await send(testApp, route.url, route.bodyWithModel("other_model"));
    expect(rejected.statusCode).toBe(400);
    expect(route.callsOf(testApp)).toHaveLength(1);

    gate.resolve(route.completed);
    expect((await pending).statusCode).toBe(200);
  });

  it("logs only method, path and status: the model text never reaches the access log", async () => {
    const testApp = await build({ config: modelConfig });
    await send(testApp, route.url, route.bodyWithModel("other_model"));
    expect(testApp.logs).toEqual([
      { method: "POST", path: route.url, statusCode: 400, durationMs: expect.any(Number) },
    ]);
    expect(JSON.stringify(testApp.logs)).not.toContain("other_model");
  });

  it("keeps the schema's own 400 for an id with forbidden characters", async () => {
    const testApp = await build({ config: modelConfig });
    const reply = await send(testApp, route.url, route.bodyWithModel("bad <id>"));
    const { message } = JSON.parse(reply.body).error;

    expect(reply.statusCode).toBe(400);
    expect(message).toContain(route.schemaPath);
    expect(message).not.toContain("no está disponible");
    expect(message).not.toContain("bad <id>");
    expect(route.callsOf(testApp)).toHaveLength(0);
  });
});

describe.each(routes)("POST $url: model that is selectable", (route) => {
  it.each(["gpt-6.1-terra", "claude-sonnet-5-5", "custom-x"])(
    "passes %s through to the agent function intact",
    async (model) => {
      const testApp = await build({ config: modelConfig });
      const body = route.bodyWithModel(model);
      const reply = await send(testApp, route.url, body);

      expect(reply.statusCode).toBe(200);
      expect(route.callsOf(testApp)).toHaveLength(1);
      expect(route.callsOf(testApp)[0]!.input).toEqual(body);
    },
  );

  it("passes a body without a model through unchanged", async () => {
    const testApp = await build({ config: modelConfig });
    const reply = await send(testApp, route.url, route.bodyWithModel(undefined));
    expect(reply.statusCode).toBe(200);
    expect(route.callsOf(testApp)).toHaveLength(1);
  });

  it("matches the id after trimming, as the agent reads it, and forwards the body as sent", async () => {
    const testApp = await build({ config: modelConfig });
    const body = route.bodyWithModel("  custom-x ");
    const reply = await send(testApp, route.url, body);
    expect(reply.statusCode).toBe(200);
    expect(route.callsOf(testApp)[0]!.input).toEqual(body);
  });

  it("compares ids exactly: a different case is not the same model", async () => {
    const testApp = await build({ config: modelConfig });
    expect((await send(testApp, route.url, route.bodyWithModel("Custom-X"))).statusCode).toBe(400);
  });
});
