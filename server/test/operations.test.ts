import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  ImproveResponseSchema,
  ReviewResponseSchema,
  VerifyResponseSchema,
  type ReviewResponse,
} from "@hackaton/qa-agent";
import { OPERATION_BODY_LIMIT_BYTES } from "../src/bodyLimits.js";
import {
  blockedResponse,
  buildTestApp,
  completedImproveResponse,
  completedResponse,
  completedVerifyResponse,
  deferred,
  failedResponse,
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

type Operation = "review" | "improve" | "verify";

interface Route {
  readonly operation: Operation;
  readonly url: string;
  readonly validBody: object;
  readonly completed: unknown;
  readonly schema: { safeParse(input: unknown): { success: boolean } };
  readonly callsOf: (testApp: TestApp) => RecordedCall[];
  /** The same body with `padding` characters appended to the original story's context. */
  readonly withContext: (padding: string) => object;
}

const routes: readonly Route[] = [
  {
    operation: "review",
    url: "/api/review",
    validBody: validRequest,
    completed: completedResponse,
    schema: ReviewResponseSchema,
    callsOf: (testApp) => testApp.calls,
    withContext: (padding) => ({ ...validRequest, context: padding }),
  },
  {
    operation: "improve",
    url: "/api/improve",
    validBody: validImproveRequest,
    completed: completedImproveResponse,
    schema: ImproveResponseSchema,
    callsOf: (testApp) => testApp.improveCalls,
    withContext: (padding) => ({ ...validImproveRequest, original: { ...validRequest, context: padding } }),
  },
  {
    operation: "verify",
    url: "/api/verify",
    validBody: validVerifyRequest,
    completed: completedVerifyResponse,
    schema: VerifyResponseSchema,
    callsOf: (testApp) => testApp.verifyCalls,
    withContext: (padding) => ({ ...validVerifyRequest, original: { ...validRequest, context: padding } }),
  },
];
const newRoutes = routes.filter((route) => route.operation !== "review");

const overrideFor = (operation: Operation, fn: (...args: never[]) => Promise<unknown>) =>
  ({ [operation]: fn }) as Parameters<typeof buildTestApp>[0];

const send = (
  testApp: TestApp,
  url: string,
  payload: string | object | undefined,
  headers: Record<string, string> = jsonHeaders,
) =>
  testApp.app.inject({
    method: "POST",
    url,
    headers,
    ...(payload === undefined ? {} : { payload: typeof payload === "string" ? payload : JSON.stringify(payload) }),
  });

const expectContractBody = (route: Route, body: string): Record<string, any> => {
  const parsed: unknown = JSON.parse(body);
  expect(route.schema.safeParse(parsed).success, `the body must satisfy the ${route.operation} response schema`).toBe(true);
  return parsed as Record<string, any>;
};

describe.each(newRoutes)("POST $url: agent outcomes", (route) => {
  it("answers HTTP 200 with the completed response of the agent, unchanged", async () => {
    const testApp = await build(overrideFor(route.operation, async () => route.completed));
    const reply = await send(testApp, route.url, route.validBody);

    expect(reply.statusCode).toBe(200);
    expect(reply.headers["content-type"]).toMatch(/^application\/json/);
    expect(expectContractBody(route, reply.body)).toEqual(route.completed);
  });

  it("hands the request body to its own agent function, with an abort signal, and not to the others", async () => {
    const testApp = await build();
    await send(testApp, route.url, route.validBody);

    const calls = route.callsOf(testApp);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toEqual(route.validBody);
    expect(calls[0]?.signal).toBeInstanceOf(AbortSignal);
    const others = routes.filter((other) => other !== route).flatMap((other) => other.callsOf(testApp));
    expect(others).toHaveLength(0);
  });

  it("answers HTTP 200 with the blocked response of the agent", async () => {
    const testApp = await build(overrideFor(route.operation, async () => blockedResponse));
    const reply = await send(testApp, route.url, route.validBody);

    expect(reply.statusCode).toBe(200);
    expect(expectContractBody(route, reply.body)).toEqual(blockedResponse);
  });

  it("answers HTTP 200 with the failed response, keeping code and retry flag and replacing the upstream message", async () => {
    const upstream = { ...failedResponse, error: { ...failedResponse.error, message: "UPSTREAM-DETAIL-12345" } };
    const testApp = await build(overrideFor(route.operation, async () => upstream));
    const reply = await send(testApp, route.url, route.validBody);

    expect(reply.statusCode).toBe(200);
    expect(reply.body).not.toContain("UPSTREAM-DETAIL-12345");
    const body = expectContractBody(route, reply.body);
    expect(body).toMatchObject({ status: "failed", error: { code: "timeout", retryable: true } });
    expect(body.error.message).toMatch(/no respondió a tiempo/);
  });

  it("gives the operator the real reason of a failure only when a detail log is configured, never the browser", async () => {
    const upstream = { ...failedResponse, error: { ...failedResponse.error, message: "UPSTREAM-DETAIL-12345" } };
    const details: Array<{ path: string; code: string; message: string }> = [];
    const testApp = await build({
      ...overrideFor(route.operation, async () => upstream),
      options: { failureDetailLog: (detail) => details.push(detail) },
    });
    const reply = await send(testApp, route.url, route.validBody);

    expect(reply.body).not.toContain("UPSTREAM-DETAIL-12345");
    expect(details).toEqual([{ path: route.url, code: "timeout", message: "UPSTREAM-DETAIL-12345" }]);
    expect(JSON.stringify(testApp.logs)).not.toContain("UPSTREAM-DETAIL-12345");
  });

  it("logs no detail for an operation that did not fail", async () => {
    const details: unknown[] = [];
    const testApp = await build({
      ...overrideFor(route.operation, async () => route.completed),
      options: { failureDetailLog: (detail) => details.push(detail) },
    });
    await send(testApp, route.url, route.validBody);
    expect(details).toHaveLength(0);
  });

  it("keeps the token-limit hint for the operator on a cut-off model reply", async () => {
    const cutOff = {
      ...failedResponse,
      error: { code: "invalid_model_output", retryable: true, message: "Cut off. Raise QA_AGENT_MAX_TOKENS (now 99)." },
    };
    const testApp = await build(overrideFor(route.operation, async () => cutOff));
    const body = expectContractBody(route, (await send(testApp, route.url, route.validBody)).body);
    expect(body.error.message).toContain("QA_AGENT_MAX_TOKENS");
    expect(body.error.message).not.toContain("(now 99)");
  });

  it("CH-42: tells which rules a model reply broke, at most 3, shortened and without control characters", async () => {
    const reasons = [
      "Finding F-003 quote is not found verbatim in acceptance_criterion AC-2.",
      `Question Q-001 repeats an earlier question ("${"x".repeat(400)}").`,
      "Test case TC-1 is provisional\u0007, but the story is closed.",
      "A fourth reason that must not appear.",
    ];
    const broken = {
      ...failedResponse,
      error: {
        code: "invalid_model_output",
        retryable: true,
        message: `The model reply did not meet the output contract after 2 attempts: ${reasons.join(" | ")}`,
      },
    };
    const testApp = await build(overrideFor(route.operation, async () => broken));
    const body = expectContractBody(route, (await send(testApp, route.url, route.validBody)).body);
    const message = body.error.message as string;
    expect(message).toContain("no cumple el contrato");
    expect(message).toContain("F-003 quote is not found verbatim");
    expect(message).toContain("Question Q-001 repeats");
    expect(message).toContain("TC-1 is provisional");
    expect(message).not.toContain("fourth reason");
    expect(message).not.toContain("\u0007");
    expect(message).not.toContain("x".repeat(250));
    expect(message).not.toContain("The model reply did not meet");
  });

  it("answers a generic internal_error, without the cause, when the agent output violates its contract", async () => {
    const leaky = { status: "completed", apiKey: "sk-should-never-leave" };
    const testApp = await build(overrideFor(route.operation, async () => leaky));
    const reply = await send(testApp, route.url, route.validBody);

    expect(reply.statusCode).toBe(500);
    expect(reply.body).not.toContain("sk-should-never-leave");
    expect(expectContractBody(route, reply.body)).toMatchObject({
      status: "failed",
      error: { code: "internal_error", retryable: false },
    });
  });

  it("answers a generic internal_error when the agent function throws, and frees the slot", async () => {
    const testApp = await build({
      ...overrideFor(route.operation, async () => {
        throw new Error("secret detail: sk-leaky-1234567890");
      }),
      config: { maxConcurrentReviews: 1 },
    });
    const first = await send(testApp, route.url, route.validBody);
    expect(first.statusCode).toBe(500);
    expect(first.body).not.toContain("sk-leaky");
    expectContractBody(route, first.body);
    expect((await send(testApp, route.url, route.validBody)).statusCode).toBe(500);
  });
});

describe.each(routes)("POST $url: input errors never reach the agent", (route) => {
  const expectInvalid = (testApp: TestApp, reply: { statusCode: number; body: string }, status: number) => {
    expect(reply.statusCode).toBe(status);
    expect(expectContractBody(route, reply.body)).toMatchObject({
      status: "failed",
      error: { code: "input_invalid", retryable: false },
    });
    expect(route.callsOf(testApp)).toHaveLength(0);
  };

  it("answers 400 for malformed JSON", async () => {
    const testApp = await build();
    expectInvalid(testApp, await send(testApp, route.url, '{"original": '), 400);
  });

  it("answers 400 for an empty body", async () => {
    const testApp = await build();
    expectInvalid(testApp, await send(testApp, route.url, undefined), 400);
  });

  it("answers 415 for another content type", async () => {
    const testApp = await build();
    const reply = await send(testApp, route.url, JSON.stringify(route.validBody), { "content-type": "text/plain" });
    expectInvalid(testApp, reply, 415);
  });

  it("answers 400 for a schema violation, naming field paths but never the submitted text", async () => {
    const secret = "CONFIDENTIAL-TEXT-12345";
    const testApp = await build();
    const invalid = { ...route.validBody, unexpected: secret };
    const reply = await send(testApp, route.url, invalid);
    expectInvalid(testApp, reply, 400);
    expect(reply.body).not.toContain(secret);
  });

  it("answers 400 for an array and for null", async () => {
    const testApp = await build();
    expectInvalid(testApp, await send(testApp, route.url, []), 400);
    expectInvalid(testApp, await send(testApp, route.url, "null"), 400);
  });
});

describe("POST /api/review: unknown fields (CH-41)", () => {
  it("names the unknown fields in Spanish with the likely cause and what to do, never their values", async () => {
    const testApp = await build();
    const reply = await send(testApp, "/api/review", { ...validRequest, bogusRound: 2, bogusList: ["secret?"] });
    expect(reply.statusCode).toBe(400);
    const message = JSON.parse(reply.body).error.message as string;
    expect(message).toContain("no reconoce");
    expect(message).toContain("bogusRound");
    expect(message).toContain("bogusList");
    expect(message).toContain("versiones distintas");
    expect(message).toContain("npm start");
    expect(message).not.toContain("secret?");
  });
});

describe("POST /api/improve and /api/verify: contract-specific validation", () => {
  it("rejects an improve request whose answered question carries no answer", async () => {
    const testApp = await build();
    const body = { ...validImproveRequest, questions: [{ id: "Q-001", text: "What?", state: "answered" }] };
    const reply = await send(testApp, "/api/improve", body);
    expect(reply.statusCode).toBe(400);
    expect(reply.body).toContain("questions.0.answer");
    expect(testApp.improveCalls).toHaveLength(0);
  });

  it("rejects a verify request without the improved story", async () => {
    const testApp = await build();
    const reply = await send(testApp, "/api/verify", { original: validRequest, findings: [] });
    expect(reply.statusCode).toBe(400);
    expect(reply.body).toContain("improved");
    expect(testApp.verifyCalls).toHaveLength(0);
  });

  it("does not accept a review body on the new routes, nor an improve body on review", async () => {
    const testApp = await build();
    expect((await send(testApp, "/api/improve", validRequest)).statusCode).toBe(400);
    expect((await send(testApp, "/api/verify", validImproveRequest)).statusCode).toBe(400);
    expect((await send(testApp, "/api/review", validImproveRequest)).statusCode).toBe(400);
  });
});

describe("POST /api/review: modes reach the agent intact", () => {
  const casesInput = {
    closed: true,
    questions: [{ id: "Q-001", text: "What is the maximum amount?", state: "answered", answer: "5000 per day." }],
    findings: [],
    assumptions: [],
    openItems: [{ sourceId: "Q-002", text: "Which currencies?" }],
  };

  it("passes mode analysis through unchanged", async () => {
    const testApp = await build();
    const body = { ...validRequest, mode: "analysis" };
    const reply = await send(testApp, "/api/review", body);

    expect(reply.statusCode).toBe(200);
    expect(testApp.calls).toHaveLength(1);
    expect(testApp.calls[0]?.input).toEqual(body);
  });

  it("passes mode cases and its casesInput through unchanged", async () => {
    const testApp = await build();
    const body = { ...validRequest, mode: "cases", casesInput };
    const reply = await send(testApp, "/api/review", body);

    expect(reply.statusCode).toBe(200);
    expect(testApp.calls[0]?.input).toEqual(body);
    expect(testApp.calls[0]?.input).toMatchObject({ mode: "cases", casesInput: { closed: true } });
  });

  it("answers the analysis and cases responses of the agent, mode included", async () => {
    const analysis = { ...completedResponse, mode: "analysis" } as ReviewResponse;
    const testApp = await build({ review: async () => analysis });
    const reply = await send(testApp, "/api/review", { ...validRequest, mode: "analysis" });
    expect(JSON.parse(reply.body)).toEqual(analysis);
  });

  it("rejects cases without casesInput and casesInput without cases, before the agent", async () => {
    const testApp = await build();
    expect((await send(testApp, "/api/review", { ...validRequest, mode: "cases" })).statusCode).toBe(400);
    expect((await send(testApp, "/api/review", { ...validRequest, mode: "full", casesInput })).statusCode).toBe(400);
    expect((await send(testApp, "/api/review", { ...validRequest, mode: "bogus" })).statusCode).toBe(400);
    expect(testApp.calls).toHaveLength(0);
  });
});

describe.each(routes)("POST $url: body limit", (route) => {
  /** A body of exactly `bytes` bytes: the padding goes into the story context (ASCII, so one byte per character). */
  const bodyOfBytes = (bytes: number): string => {
    const base = JSON.stringify(route.withContext("")).length;
    return JSON.stringify(route.withContext("x".repeat(bytes - base)));
  };

  it("is 256 KB", () => {
    expect(OPERATION_BODY_LIMIT_BYTES).toBe(256 * 1024);
  });

  it("accepts a body of exactly the limit, which a 64 KB limit would refuse", async () => {
    const testApp = await build();
    const body = bodyOfBytes(OPERATION_BODY_LIMIT_BYTES);
    expect(Buffer.byteLength(body)).toBe(OPERATION_BODY_LIMIT_BYTES);
    const reply = await send(testApp, route.url, body);

    expect(reply.statusCode).toBe(200);
    expect(route.callsOf(testApp)).toHaveLength(1);
  });

  it("refuses a body one byte over the limit with a contract failure, before the agent", async () => {
    const testApp = await build();
    const reply = await send(testApp, route.url, bodyOfBytes(OPERATION_BODY_LIMIT_BYTES + 1));

    expect(reply.statusCode).toBe(413);
    expect(expectContractBody(route, reply.body)).toMatchObject({
      status: "failed",
      error: { code: "input_invalid", retryable: false },
    });
    expect(reply.body).toContain("256 KB");
    expect(reply.headers["x-content-type-options"]).toBe("nosniff");
    expect(route.callsOf(testApp)).toHaveLength(0);
  });
});

describe.each(newRoutes)("POST $url: origin and host checks", (route) => {
  it.each(["cross-site", "same-site"])("refuses Sec-Fetch-Site: %s with a contract failure", async (site) => {
    const testApp = await build();
    const reply = await send(testApp, route.url, route.validBody, { ...jsonHeaders, "sec-fetch-site": site });

    expect(reply.statusCode).toBe(403);
    expect(expectContractBody(route, reply.body)).toMatchObject({ status: "failed" });
    expect(route.callsOf(testApp)).toHaveLength(0);
  });

  it.each([{ "sec-fetch-site": "same-origin" }, { "sec-fetch-site": "none" }, {}])("accepts %j", async (headers) => {
    const testApp = await build();
    expect((await send(testApp, route.url, route.validBody, { ...jsonHeaders, ...headers })).statusCode).toBe(200);
  });

  it("refuses a Host that is not loopback, so DNS rebinding cannot reach the agent", async () => {
    const testApp = await build({ options: { allowedHosts: ["127.0.0.1", "localhost"] } });
    const reply = await send(testApp, route.url, route.validBody, { ...jsonHeaders, host: "attacker.example.com" });

    expect(reply.statusCode).toBe(403);
    expectContractBody(route, reply.body);
    expect(route.callsOf(testApp)).toHaveLength(0);

    const ok = await send(testApp, route.url, route.validBody, { ...jsonHeaders, host: "localhost:8787" });
    expect(ok.statusCode).toBe(200);
  });
});

describe.each(newRoutes)("POST $url: security headers", (route) => {
  it("are sent on every kind of answer", async () => {
    const testApp = await build();
    const replies = [
      await send(testApp, route.url, route.validBody),
      await send(testApp, route.url, "{"),
      await send(testApp, route.url, { nope: true }),
      await send(testApp, route.url, route.validBody, { "content-type": "text/plain" }),
    ];
    for (const reply of replies) {
      expect(reply.headers["content-security-policy"]).toContain("default-src 'self'");
      expect(reply.headers["x-content-type-options"]).toBe("nosniff");
      expect(reply.headers["referrer-policy"]).toBe("no-referrer");
      expect(reply.headers["cache-control"]).toBe("no-store");
    }
  });
});

describe("shared concurrency limit", () => {
  const slotHolders = routes.map((route) => route.operation);

  it.each(slotHolders.flatMap((holder) => slotHolders.map((rejected) => [holder, rejected] as const)))(
    "a running %s takes a slot that a %s needs; the busy answer is a retryable Spanish failure of the right type",
    async (holder, rejected) => {
      const gate = deferred<unknown>();
      const holderRoute = routes.find((route) => route.operation === holder)!;
      const rejectedRoute = routes.find((route) => route.operation === rejected)!;
      const testApp = await build({
        ...overrideFor(holder, () => gate.promise as Promise<unknown>),
        config: { maxConcurrentReviews: 1 },
      });

      const pending = send(testApp, holderRoute.url, holderRoute.validBody);
      await expect.poll(() => holderRoute.callsOf(testApp).length).toBe(1);

      const busy = await send(testApp, rejectedRoute.url, rejectedRoute.validBody);
      expect(busy.statusCode).toBe(429);
      expect(expectContractBody(rejectedRoute, busy.body)).toMatchObject({
        status: "failed",
        error: { code: "ica_unavailable", retryable: true },
      });
      expect(JSON.parse(busy.body).error.message).toMatch(/en curso/);
      if (rejected !== holder) expect(rejectedRoute.callsOf(testApp)).toHaveLength(0);

      gate.resolve(holderRoute.completed);
      expect((await pending).statusCode).toBe(200);
      expect((await send(testApp, rejectedRoute.url, rejectedRoute.validBody)).statusCode).toBe(200);
    },
  );

  it("does not spend a slot on an invalid request to a new route", async () => {
    const gate = deferred<unknown>();
    const testApp = await build({ ...overrideFor("improve", () => gate.promise), config: { maxConcurrentReviews: 1 } });
    expect((await send(testApp, "/api/improve", { nope: true })).statusCode).toBe(400);
    expect((await send(testApp, "/api/verify", { nope: true })).statusCode).toBe(400);
    const pending = send(testApp, "/api/improve", validImproveRequest);
    await expect.poll(() => testApp.improveCalls.length).toBe(1);
    gate.resolve(completedImproveResponse);
    expect((await pending).statusCode).toBe(200);
  });
});

describe.each(newRoutes)("POST $url: cancellation", (route) => {
  async function listen(testApp: TestApp): Promise<number> {
    await testApp.app.listen({ host: "127.0.0.1", port: 0 });
    return (testApp.app.server.address() as AddressInfo).port;
  }

  it("aborts the agent call when the client disconnects, and frees the slot", async () => {
    const gate = deferred<unknown>();
    const testApp = await build({
      ...overrideFor(route.operation, (_input: never, options?: { signal?: AbortSignal }) => {
        options?.signal?.addEventListener("abort", () => gate.resolve(failedResponse), { once: true });
        return gate.promise;
      }),
      config: { maxConcurrentReviews: 1 },
    });
    const port = await listen(testApp);

    const clientRequest = httpRequest({ host: "127.0.0.1", port, method: "POST", path: route.url, headers: jsonHeaders });
    clientRequest.on("error", () => undefined);
    clientRequest.end(JSON.stringify(route.validBody));
    await expect.poll(() => route.callsOf(testApp).length).toBe(1);
    expect(route.callsOf(testApp)[0]?.signal?.aborted).toBe(false);

    clientRequest.destroy();
    await expect.poll(() => route.callsOf(testApp)[0]?.signal?.aborted).toBe(true);

    const next = await fetch(`http://127.0.0.1:${port}${route.url}`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify(route.validBody),
    });
    expect(next.status).toBe(200);
  });

  it("aborts the agent call when the server shuts down", async () => {
    const gate = deferred<unknown>();
    const testApp = await build(
      overrideFor(route.operation, (_input: never, options?: { signal?: AbortSignal }) => {
        options?.signal?.addEventListener("abort", () => gate.resolve(failedResponse), { once: true });
        return gate.promise;
      }),
    );
    const port = await listen(testApp);
    const pending = fetch(`http://127.0.0.1:${port}${route.url}`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify(route.validBody),
    }).catch(() => undefined);
    await expect.poll(() => route.callsOf(testApp).length).toBe(1);

    await testApp.app.close();
    expect(route.callsOf(testApp)[0]?.signal?.aborted).toBe(true);
    await pending;
  });
});

describe("access log on the new routes", () => {
  it.each(newRoutes)("records method, path, status, duration, outcome and error code of $url, and nothing else", async (route) => {
    const story = "UNIQUE-STORY-TEXT-98765";
    const upstream = { ...failedResponse, error: { ...failedResponse.error, code: "ica_bad_request", message: "SECRET-UPSTREAM-DETAIL" } };
    const testApp = await build(overrideFor(route.operation, async () => upstream));
    await send(testApp, route.url, route.withContext(story));
    await send(testApp, route.url, { nope: story });

    expect(testApp.logs).toHaveLength(2);
    expect(testApp.logs[0]).toEqual({
      method: "POST",
      path: route.url,
      statusCode: 200,
      durationMs: expect.any(Number),
      reviewStatus: "failed",
      errorCode: "ica_bad_request",
    });
    expect(testApp.logs[1]).toMatchObject({ method: "POST", path: route.url, statusCode: 400 });
    const logged = JSON.stringify(testApp.logs);
    expect(logged).not.toContain(story);
    expect(logged).not.toContain("SECRET-UPSTREAM-DETAIL");
  });

  it.each(newRoutes)("records the outcome of a completed and of a blocked $url", async (route) => {
    const completed = await build(overrideFor(route.operation, async () => route.completed));
    await send(completed, route.url, route.validBody);
    expect(completed.logs[0]).toMatchObject({ statusCode: 200, reviewStatus: "completed" });
    expect(completed.logs[0]).not.toHaveProperty("errorCode");

    const blocked = await build(overrideFor(route.operation, async () => blockedResponse));
    await send(blocked, route.url, route.validBody);
    expect(blocked.logs[0]).toMatchObject({ statusCode: 200, reviewStatus: "blocked" });
  });
});

describe("unknown API routes", () => {
  it.each([
    ["GET", "/api/improve"],
    ["GET", "/api/verify"],
    ["PUT", "/api/improve"],
  ])("answers a JSON contract failure with 404 for %s %s", async (method, url) => {
    const testApp = await build();
    const reply = await testApp.app.inject({ method: method as "GET", url });
    expect(reply.statusCode).toBe(404);
    expect(ReviewResponseSchema.safeParse(JSON.parse(reply.body)).success).toBe(true);
  });
});
