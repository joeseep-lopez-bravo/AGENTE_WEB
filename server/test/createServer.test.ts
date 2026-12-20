import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { ReviewResponseSchema, type ReviewResponse } from "@hackaton/qa-agent";
import {
  blockedResponse,
  buildTestApp,
  completedResponse,
  deferred,
  failedResponse,
  jsonHeaders,
  validRequest,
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

const post = (testApp: TestApp, payload: string | object | undefined, headers: Record<string, string> = jsonHeaders) =>
  testApp.app.inject({
    method: "POST",
    url: "/api/review",
    headers,
    ...(payload === undefined ? {} : { payload: typeof payload === "string" ? payload : JSON.stringify(payload) }),
  });

const expectContractBody = (body: string): ReviewResponse => {
  const parsed = ReviewResponseSchema.safeParse(JSON.parse(body));
  expect(parsed.success, "the body must satisfy ReviewResponseSchema").toBe(true);
  return parsed.data as ReviewResponse;
};

describe("POST /api/review: agent outcomes", () => {
  it.each([
    ["completed", completedResponse],
    ["blocked", blockedResponse],
  ])("answers HTTP 200 with the %s response of the agent", async (_name, response) => {
    const testApp = await build({ review: async () => response });
    const reply = await post(testApp, validRequest);

    expect(reply.statusCode).toBe(200);
    expect(reply.headers["content-type"]).toMatch(/^application\/json/);
    expect(expectContractBody(reply.body)).toEqual(response);
  });

  it("answers HTTP 200 with the failed response of the agent, keeping its code and retry flag", async () => {
    const testApp = await build({ review: async () => failedResponse });
    const reply = await post(testApp, validRequest);

    expect(reply.statusCode).toBe(200);
    expect(expectContractBody(reply.body)).toMatchObject({
      status: "failed",
      error: { code: "timeout", retryable: true },
    });
  });

  it("hands the request body to the agent with an abort signal", async () => {
    const testApp = await build();
    await post(testApp, validRequest);

    expect(testApp.calls).toHaveLength(1);
    expect(testApp.calls[0]?.input).toEqual(validRequest);
    expect(testApp.calls[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("accepts a content type with a charset parameter", async () => {
    const testApp = await build();
    const reply = await post(testApp, validRequest, { "content-type": "application/json; charset=utf-8" });
    expect(reply.statusCode).toBe(200);
  });

  it("never caches an API response", async () => {
    const testApp = await build();
    const reply = await post(testApp, validRequest);
    expect(reply.headers["cache-control"]).toBe("no-store");
  });
});

describe("POST /api/review: input errors never reach the agent", () => {
  const invalidBodies: Array<[string, string | object | undefined]> = [
    ["a missing story", { ...validRequest, story: undefined }],
    ["an unknown field", { ...validRequest, extra: "x" }],
    ["authorized data without a reference", { ...validRequest, dataAuthorization: { classification: "authorized" } }],
    ["duplicated criterion ids", { ...validRequest, acceptanceCriteria: [
      { id: "AC-1", text: "a" },
      { id: "AC-1", text: "b" },
    ] }],
    ["an array", []],
    ["null", "null"],
    ["a string", '"hello"'],
  ];

  it.each(invalidBodies)("answers 400 with a contract failure for %s", async (_name, payload) => {
    const testApp = await build();
    const reply = await post(testApp, payload);

    expect(reply.statusCode).toBe(400);
    const body = expectContractBody(reply.body);
    expect(body).toMatchObject({ status: "failed", error: { code: "input_invalid", retryable: false } });
    expect(testApp.calls).toHaveLength(0);
  });

  it("answers 400 for malformed JSON", async () => {
    const testApp = await build();
    const reply = await post(testApp, '{"title": ');
    expect(reply.statusCode).toBe(400);
    expect(expectContractBody(reply.body)).toMatchObject({ status: "failed", error: { code: "input_invalid" } });
    expect(testApp.calls).toHaveLength(0);
  });

  it("answers 400 for an empty body", async () => {
    const testApp = await build();
    const reply = await post(testApp, undefined);
    expect(reply.statusCode).toBe(400);
    expectContractBody(reply.body);
  });

  it("does not echo the submitted story text in the error", async () => {
    const secretStory = "CONFIDENTIAL-STORY-TEXT-12345";
    const testApp = await build();
    const reply = await post(testApp, { ...validRequest, story: secretStory, title: 42 });
    expect(reply.statusCode).toBe(400);
    expect(reply.body).not.toContain(secretStory);
  });

  it.each([
    ["text/plain", "text/plain"],
    ["form data", "application/x-www-form-urlencoded"],
    ["XML", "application/xml"],
  ])("answers 415 for %s", async (_name, contentType) => {
    const testApp = await build();
    const reply = await post(testApp, JSON.stringify(validRequest), { "content-type": contentType });
    expect(reply.statusCode).toBe(415);
    expect(expectContractBody(reply.body)).toMatchObject({ status: "failed", error: { code: "input_invalid" } });
    expect(testApp.calls).toHaveLength(0);
  });

  it("answers 415 when a body arrives without a content type", async () => {
    const testApp = await build();
    const reply = await post(testApp, JSON.stringify(validRequest), {});
    expect(reply.statusCode).toBe(415);
    expectContractBody(reply.body);
  });

  it("answers 413 above the 256 KB body limit", async () => {
    const testApp = await build();
    const reply = await post(testApp, { ...validRequest, context: "x".repeat(257 * 1024) });
    expect(reply.statusCode).toBe(413);
    expect(expectContractBody(reply.body)).toMatchObject({ status: "failed", error: { code: "input_invalid" } });
    expect(testApp.calls).toHaveLength(0);
  });

  it("accepts a body well above the former 64 KB limit and under 256 KB", async () => {
    const testApp = await build();
    const reply = await post(testApp, { ...validRequest, context: "x".repeat(200 * 1024) });
    expect(reply.statusCode).toBe(200);
  });

  it("keeps the 64 KB default on routes that take no operation body", async () => {
    const testApp = await build();
    const reply = await testApp.app.inject({
      method: "POST",
      url: "/api/nope",
      headers: jsonHeaders,
      payload: JSON.stringify({ filler: "x".repeat(70 * 1024) }),
    });
    expect(reply.statusCode).toBe(413);
    expectContractBody(reply.body);
  });
});

describe("POST /api/review: concurrency limit", () => {
  it("answers 429 with a retryable Spanish failure when the limit is reached, and recovers", async () => {
    const gates = [deferred<ReviewResponse>(), deferred<ReviewResponse>()];
    let started = 0;
    const testApp = await build({
      review: async () => {
        const gate = gates[started];
        started += 1;
        return gate ? gate.promise : completedResponse;
      },
      config: { maxConcurrentReviews: 2 },
    });

    const first = post(testApp, validRequest);
    const second = post(testApp, validRequest);
    await expect.poll(() => testApp.calls.length).toBe(2);

    const rejected = await post(testApp, validRequest);
    expect(rejected.statusCode).toBe(429);
    const body = expectContractBody(rejected.body);
    expect(body).toMatchObject({ status: "failed", error: { retryable: true } });
    expect(JSON.stringify(body)).toMatch(/revisiones en curso/i);
    expect(testApp.calls).toHaveLength(2);

    gates[0]?.resolve(completedResponse);
    expect((await first).statusCode).toBe(200);

    const accepted = post(testApp, validRequest);
    gates[1]?.resolve(completedResponse);
    expect((await accepted).statusCode).toBe(200);
    expect((await second).statusCode).toBe(200);
  });

  it("releases the slot when the review throws", async () => {
    const testApp = await build({
      review: async () => {
        throw new Error("boom");
      },
      config: { maxConcurrentReviews: 1 },
    });
    expect((await post(testApp, validRequest)).statusCode).toBe(500);
    expect((await post(testApp, validRequest)).statusCode).toBe(500);
  });

  it("does not spend a slot on an invalid request", async () => {
    const gate = deferred<ReviewResponse>();
    const testApp = await build({ review: () => gate.promise, config: { maxConcurrentReviews: 1 } });
    expect((await post(testApp, { nope: true })).statusCode).toBe(400);
    const pending = post(testApp, validRequest);
    await expect.poll(() => testApp.calls.length).toBe(1);
    gate.resolve(completedResponse);
    expect((await pending).statusCode).toBe(200);
  });
});

describe("POST /api/review: safety net on the outgoing body", () => {
  it("answers a generic internal_error when the agent output violates the contract", async () => {
    const leaky = { status: "completed", apiKey: "sk-should-never-leave", findings: "nope" };
    const testApp = await build({ review: async () => leaky as unknown as ReviewResponse });
    const reply = await post(testApp, validRequest);

    expect(reply.statusCode).toBe(500);
    expect(reply.body).not.toContain("sk-should-never-leave");
    expect(expectContractBody(reply.body)).toMatchObject({
      status: "failed",
      error: { code: "internal_error", retryable: false },
    });
  });

  it("answers a generic internal_error when the review function throws, without its message", async () => {
    const testApp = await build({
      review: async () => {
        throw new Error("secret detail: sk-leaky-1234567890");
      },
    });
    const reply = await post(testApp, validRequest);
    expect(reply.statusCode).toBe(500);
    expect(reply.body).not.toContain("sk-leaky");
    expectContractBody(reply.body);
  });
});

describe("GET /api/health", () => {
  it("reports ok, the model and the contract version, and nothing else", async () => {
    const testApp = await build({ config: { model: "some-model" } });
    const reply = await testApp.app.inject({ method: "GET", url: "/api/health" });

    expect(reply.statusCode).toBe(200);
    expect(JSON.parse(reply.body)).toEqual({ status: "ok", model: "some-model", contractVersion: "0.6.0" });
  });
});

describe("unknown API routes", () => {
  it.each([
    ["GET", "/api/nope"],
    ["GET", "/api/review"],
    ["PUT", "/api/review"],
  ])("answers a JSON contract failure with 404 for %s %s", async (method, url) => {
    const testApp = await build();
    const reply = await testApp.app.inject({ method: method as "GET", url });
    expect(reply.statusCode).toBe(404);
    expect(reply.headers["content-type"]).toMatch(/^application\/json/);
    expectContractBody(reply.body);
  });
});

describe("security headers", () => {
  const expected = {
    "content-security-policy": expect.stringContaining("default-src 'self'"),
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  };

  it.each([
    ["a review", () => ({ method: "POST" as const, url: "/api/review", headers: jsonHeaders, payload: JSON.stringify(validRequest) })],
    ["a bad request", () => ({ method: "POST" as const, url: "/api/review", headers: jsonHeaders, payload: "{" })],
    ["health", () => ({ method: "GET" as const, url: "/api/health" })],
    ["a missing route", () => ({ method: "GET" as const, url: "/api/missing" })],
  ])("are sent on %s", async (_name, build_) => {
    const testApp = await build();
    const reply = await testApp.app.inject(build_());
    expect(reply.headers).toMatchObject(expected);
    const csp = String(reply.headers["content-security-policy"]);
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
  });
});

describe("access log", () => {
  it("records method, path, status, duration and the review outcome, and nothing from the bodies", async () => {
    const story = "UNIQUE-STORY-TEXT-98765";
    const testApp = await build({ review: async () => blockedResponse });
    await post(testApp, { ...validRequest, story });
    await testApp.app.inject({ method: "GET", url: "/api/health?token=abc" });
    await post(testApp, { nope: true });

    expect(testApp.logs).toHaveLength(3);
    const [review, health, invalid] = testApp.logs;
    expect(review).toEqual({
      method: "POST",
      path: "/api/review",
      statusCode: 200,
      durationMs: expect.any(Number),
      reviewStatus: "blocked",
    });
    expect(health).toEqual({
      method: "GET",
      path: "/api/health",
      statusCode: 200,
      durationMs: expect.any(Number),
    });
    expect(invalid).toMatchObject({ statusCode: 400 });
    expect(JSON.stringify(testApp.logs)).not.toContain(story);
    expect(JSON.stringify(testApp.logs)).not.toContain("token");
  });
});

describe("host header check", () => {
  const allowedHosts = ["127.0.0.1", "localhost"] as const;
  const getWithHost = (testApp: TestApp, host: string) =>
    testApp.app.inject({ method: "GET", url: "/api/health", headers: { host } });

  it("accepts the loopback names, with or without the port", async () => {
    const testApp = await build({ options: { allowedHosts } });
    expect((await getWithHost(testApp, "127.0.0.1:8787")).statusCode).toBe(200);
    expect((await getWithHost(testApp, "localhost:5173")).statusCode).toBe(200);
    expect((await getWithHost(testApp, "localhost")).statusCode).toBe(200);
  });

  it("refuses another host name with 403 and a contract failure, so DNS rebinding cannot reach the agent", async () => {
    const testApp = await build({ options: { allowedHosts } });
    const reply = await getWithHost(testApp, "attacker.example.com:8787");
    expect(reply.statusCode).toBe(403);
    expectContractBody(reply.body);
    expect(reply.headers["x-content-type-options"]).toBe("nosniff");

    const review = await testApp.app.inject({
      method: "POST",
      url: "/api/review",
      headers: { ...jsonHeaders, host: "attacker.example.com" },
      payload: JSON.stringify(validRequest),
    });
    expect(review.statusCode).toBe(403);
    expect(testApp.calls).toHaveLength(0);
  });

  it("does not check the host when no allowlist is given (a deliberate non-loopback bind)", async () => {
    const testApp = await build();
    expect((await getWithHost(testApp, "anything.example.com")).statusCode).toBe(200);
  });
});

describe("timeouts", () => {
  it("keep the HTTP server open longer than two attempts of the ICA timeout", async () => {
    const testApp = await build({ config: { icaTimeoutMs: 120_000 } });
    const server = testApp.app.server;
    const worstCaseMs = 2 * 120_000;
    expect(server.requestTimeout).toBeGreaterThan(worstCaseMs);
    expect(server.keepAliveTimeout).toBeGreaterThan(worstCaseMs);
    expect(server.timeout).toBeGreaterThan(worstCaseMs);
    expect(server.headersTimeout).toBeLessThanOrEqual(server.requestTimeout);
  });
});

describe("cancellation", () => {
  async function listen(testApp: TestApp): Promise<number> {
    await testApp.app.listen({ host: "127.0.0.1", port: 0 });
    return (testApp.app.server.address() as AddressInfo).port;
  }

  it("aborts the review when the client disconnects, and frees the slot", async () => {
    const gate = deferred<ReviewResponse>();
    const testApp = await build({
      review: (_input, options) => {
        options?.signal?.addEventListener("abort", () => gate.resolve(failedResponse), { once: true });
        return gate.promise;
      },
      config: { maxConcurrentReviews: 1 },
    });
    const port = await listen(testApp);

    const clientRequest = httpRequest({
      host: "127.0.0.1",
      port,
      method: "POST",
      path: "/api/review",
      headers: jsonHeaders,
    });
    clientRequest.on("error", () => undefined);
    clientRequest.end(JSON.stringify(validRequest));
    await expect.poll(() => testApp.calls.length).toBe(1);
    expect(testApp.calls[0]?.signal?.aborted).toBe(false);

    clientRequest.destroy();
    await expect.poll(() => testApp.calls[0]?.signal?.aborted).toBe(true);

    const next = await fetch(`http://127.0.0.1:${port}/api/review`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify(validRequest),
    });
    expect(next.status).toBe(200);
  });

  it("does not abort a review whose client stays connected", async () => {
    const testApp = await build({
      review: async (_input, options) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return options?.signal?.aborted ? failedResponse : completedResponse;
      },
    });
    const port = await listen(testApp);
    const reply = await fetch(`http://127.0.0.1:${port}/api/review`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify(validRequest),
    });
    expect(await reply.json()).toMatchObject({ status: "completed" });
  });

  it("aborts reviews in flight when the server shuts down", async () => {
    const gate = deferred<ReviewResponse>();
    const testApp = await build({
      review: (_input, options) => {
        options?.signal?.addEventListener("abort", () => gate.resolve(failedResponse), { once: true });
        return gate.promise;
      },
    });
    const port = await listen(testApp);
    const pending = fetch(`http://127.0.0.1:${port}/api/review`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify(validRequest),
    }).catch(() => undefined);
    await expect.poll(() => testApp.calls.length).toBe(1);

    await testApp.app.close();
    expect(testApp.calls[0]?.signal?.aborted).toBe(true);
    await pending;
  });
});
