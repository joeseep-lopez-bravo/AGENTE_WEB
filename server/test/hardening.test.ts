import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { ReviewResponseSchema, CONTRACT_VERSION, type ChatClient, type ErrorCode, type ReviewResponse } from "@hackaton/qa-agent";
import { abortWhenClientLeaves } from "../src/abortOnClientLeave.js";
import { createAgentReview } from "../src/agentReview.js";
import { buildTestApp, completedResponse, jsonHeaders, validRequest } from "./helpers.js";

const failedWith = (code: ErrorCode, message: string, retryable = true): ReviewResponse => ({
  status: "failed",
  contractVersion: CONTRACT_VERSION,
  error: { code, message, retryable },
});

const post = (app: Awaited<ReturnType<typeof buildTestApp>>, headers: Record<string, string> = {}) =>
  app.app.inject({
    method: "POST",
    url: "/api/review",
    headers: { ...jsonHeaders, ...headers },
    payload: JSON.stringify(validRequest),
  });

describe("what a failure tells the browser", () => {
  it.each<ErrorCode>([
    "ica_auth_failed",
    "ica_bad_request",
    "ica_unavailable",
    "timeout",
    "invalid_model_output",
    "internal_error",
  ])("replaces the message of a %s failure so upstream error text never reaches the page", async (code) => {
    const secret = "SECRET-UPSTREAM-DETAIL";
    const testApp = await buildTestApp({
      review: async () => failedWith(code, `ICA responded with HTTP 400: ${secret}`, true),
    });
    const reply = await post(testApp);

    expect(reply.statusCode).toBe(200);
    expect(reply.body).not.toContain(secret);
    const body = ReviewResponseSchema.parse(JSON.parse(reply.body));
    expect(body).toMatchObject({ status: "failed", error: { code, retryable: true } });
    expect(body.status === "failed" && body.error.message.length > 0).toBe(true);
    await testApp.app.close();
  });

  it("keeps the field-level message of an invalid request, which only names the user's own fields", async () => {
    const message = "The request is invalid. title: Invalid input";
    const testApp = await buildTestApp({ review: async () => failedWith("input_invalid", message, false) });
    const body = JSON.parse((await post(testApp)).body);
    expect(body.error.message).toBe(message);
    await testApp.app.close();
  });

  it("keeps telling the operator to raise the token limit when the real agent reports a cut-off reply", async () => {
    const cutOff: ChatClient = {
      chat: async () => ({ content: '{"assessment": "needs_', model: "m", finishReason: "length", usage: undefined }),
    };
    const testApp = await buildTestApp({
      review: createAgentReview({
        client: cutOff,
        model: "fake-model",
        authorizedModels: [],
        maxTokens: 1234,
      }),
    });
    const reply = await post(testApp);
    const body = JSON.parse(reply.body);

    expect(body.error.code).toBe("invalid_model_output");
    expect(body.error.message).toContain("QA_AGENT_MAX_TOKENS");
    expect(body.error.message).not.toMatch(/The model reply/);
    await testApp.app.close();
  });

  it("leaves completed and blocked responses untouched", async () => {
    const testApp = await buildTestApp({ review: async () => completedResponse });
    expect(JSON.parse((await post(testApp)).body)).toEqual(completedResponse);
    await testApp.app.close();
  });

  it("logs the error code of a failed review, never its message", async () => {
    const testApp = await buildTestApp({
      review: async () => failedWith("ica_bad_request", "SECRET-UPSTREAM-DETAIL", false),
    });
    await post(testApp);
    const entry = testApp.logs.find((log) => log.path === "/api/review");
    expect(entry).toMatchObject({ reviewStatus: "failed", errorCode: "ica_bad_request" });
    expect(JSON.stringify(testApp.logs)).not.toContain("SECRET-UPSTREAM-DETAIL");
    await testApp.app.close();
  });
});

describe("a malformed address", () => {
  it("is reported as a bad address, not as an unreadable JSON body", async () => {
    const testApp = await buildTestApp();
    const reply = await testApp.app.inject({ method: "GET", url: "/%zz" });

    expect(reply.statusCode).toBe(400);
    expect(ReviewResponseSchema.safeParse(JSON.parse(reply.body)).success).toBe(true);
    expect(reply.body).not.toMatch(/JSON/);
    expect(reply.headers["x-content-type-options"]).toBe("nosniff");
    expect(reply.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(reply.headers["cache-control"]).toBe("no-store");
    await testApp.app.close();
  });
});

describe("requests that do not come from this application's own page", () => {
  it.each(["cross-site", "same-site"])("refuses an API request marked Sec-Fetch-Site: %s", async (site) => {
    const testApp = await buildTestApp();
    const reply = await post(testApp, { "sec-fetch-site": site });

    expect(reply.statusCode).toBe(403);
    expect(ReviewResponseSchema.safeParse(JSON.parse(reply.body)).success).toBe(true);
    expect(testApp.calls).toHaveLength(0);
    await testApp.app.close();
  });

  it.each([{ "sec-fetch-site": "same-origin" }, { "sec-fetch-site": "none" }, {}])(
    "accepts an API request with %j",
    async (headers) => {
      const testApp = await buildTestApp();
      expect((await post(testApp, headers)).statusCode).toBe(200);
      await testApp.app.close();
    },
  );

  it("applies the rule to every API route", async () => {
    const testApp = await buildTestApp();
    const reply = await testApp.app.inject({
      method: "GET",
      url: "/api/health",
      headers: { "sec-fetch-site": "cross-site" },
    });
    expect(reply.statusCode).toBe(403);
    await testApp.app.close();
  });
});

class FakeConnection extends EventEmitter {
  writableFinished = false;
  destroyed = false;
  socket: { destroyed: boolean } | null = { destroyed: false };
}

describe("abortWhenClientLeaves", () => {
  it("aborts when the connection closes before the response finished", () => {
    const connection = new FakeConnection();
    const controller = new AbortController();
    abortWhenClientLeaves(connection, controller);
    connection.emit("close");
    expect(controller.signal.aborted).toBe(true);
  });

  it("does not abort when the close follows a finished response", () => {
    const connection = new FakeConnection();
    const controller = new AbortController();
    abortWhenClientLeaves(connection, controller);
    connection.writableFinished = true;
    connection.emit("close");
    expect(controller.signal.aborted).toBe(false);
  });

  it("aborts at once when the client had already left, because close will not fire again", () => {
    const gone = new FakeConnection();
    gone.destroyed = true;
    const first = new AbortController();
    abortWhenClientLeaves(gone, first);
    expect(first.signal.aborted).toBe(true);

    const socketGone = new FakeConnection();
    socketGone.socket = { destroyed: true };
    const second = new AbortController();
    abortWhenClientLeaves(socketGone, second);
    expect(second.signal.aborted).toBe(true);
  });

  it("stops listening once disposed", () => {
    const connection = new FakeConnection();
    const controller = new AbortController();
    const dispose = abortWhenClientLeaves(connection, controller);
    dispose();
    connection.emit("close");
    expect(connection.listenerCount("close")).toBe(0);
    expect(controller.signal.aborted).toBe(false);
  });
});
