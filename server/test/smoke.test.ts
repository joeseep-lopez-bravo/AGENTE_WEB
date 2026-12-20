import { describe, expect, it } from "vitest";
import { CONTRACT_VERSION } from "@hackaton/qa-agent";
import { runSmoke } from "../src/smokeCheck.js";

const blocked = {
  status: "blocked",
  contractVersion: CONTRACT_VERSION,
  reason: "authorization_missing",
  requiredValidation: ["No model is approved for authorized data."],
};

const fakeFetch = (status: number, body: unknown): typeof fetch =>
  (async () =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;

describe("runSmoke", () => {
  it("passes when the server blocks the authorization-gate example", async () => {
    const result = await runSmoke({ fetch: fakeFetch(200, blocked), baseUrl: "http://127.0.0.1:1", request: {} });
    expect(result).toMatchObject({ ok: true, outcome: "blocked", httpStatus: 200 });
    expect(result.summary).toContain("blocked");
  });

  it("fails when the review is not blocked, so a missing gate is noticed", async () => {
    const failed = { status: "failed", contractVersion: CONTRACT_VERSION, error: { code: "timeout", message: "x", retryable: true } };
    const result = await runSmoke({ fetch: fakeFetch(200, failed), baseUrl: "http://127.0.0.1:1", request: {} });
    expect(result.ok).toBe(false);
    expect(result.outcome).toBe("failed");
  });

  it("fails when the body is not a contract response", async () => {
    const result = await runSmoke({ fetch: fakeFetch(200, { hello: "world" }), baseUrl: "http://127.0.0.1:1", request: {} });
    expect(result.ok).toBe(false);
    expect(result.outcome).toBe("invalid");
  });

  it("fails with a clear message when the server is not reachable", async () => {
    const unreachable = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    const result = await runSmoke({ fetch: unreachable, baseUrl: "http://127.0.0.1:1", request: {} });
    expect(result.ok).toBe(false);
    expect(result.outcome).toBe("unreachable");
    expect(result.summary).toMatch(/http:\/\/127\.0\.0\.1:1/);
  });

  it("posts the request as JSON to /api/review", async () => {
    let seen: { url: string; init: RequestInit | undefined } | undefined;
    const spy = (async (url: string | URL | Request, init?: RequestInit) => {
      seen = { url: String(url), init };
      return new Response(JSON.stringify(blocked), { status: 200 });
    }) as typeof fetch;
    await runSmoke({ fetch: spy, baseUrl: "http://127.0.0.1:8787", request: { title: "t" } });
    expect(seen?.url).toBe("http://127.0.0.1:8787/api/review");
    expect(seen?.init?.method).toBe("POST");
    expect(new Headers(seen?.init?.headers).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(seen?.init?.body))).toEqual({ title: "t" });
  });
});
