import { describe, expect, it, vi } from "vitest";
import { RESPONSE_FIXTURES } from "../../../fixtures";
import { makeCompleted, makeRequest } from "../../../test/builders";
import { serviceOf } from "../../../test/services";
import { executeReview } from "./executeReview";
import type { ReviewService } from "./ports";

const request = makeRequest();

function serviceReturning(body: unknown): ReviewService {
  return serviceOf(vi.fn().mockResolvedValue(body));
}

describe("executeReview (W-15)", () => {
  it("passes a valid completed response through", async () => {
    const response = makeCompleted();
    const outcome = await executeReview(serviceReturning(response), request, {
      signal: new AbortController().signal,
    });
    expect(outcome).toEqual({ status: "completed", response });
  });

  it("passes a valid blocked response through without results", async () => {
    const outcome = await executeReview(serviceReturning(RESPONSE_FIXTURES.blockedAuthorization), request, {
      signal: new AbortController().signal,
    });
    expect(outcome.status).toBe("blocked");
    if (outcome.status === "blocked") {
      expect(outcome.reason).toBe("authorization_missing");
      expect(outcome.requiredValidation.length).toBeGreaterThan(0);
    }
  });

  it("passes the agent's own failure through, keeping retryability", async () => {
    const retryable = await executeReview(serviceReturning(RESPONSE_FIXTURES.failedRetryable), request, {
      signal: new AbortController().signal,
    });
    expect(retryable).toMatchObject({ status: "failed", error: { code: "timeout", retryable: true } });
    const permanent = await executeReview(serviceReturning(RESPONSE_FIXTURES.failedPermanent), request, {
      signal: new AbortController().signal,
    });
    expect(permanent).toMatchObject({ status: "failed", error: { code: "ica_bad_request", retryable: false } });
  });

  it("turns a non-conforming response into a non-retryable failure and never results", async () => {
    const outcome = await executeReview(serviceReturning(RESPONSE_FIXTURES.invalidContract), request, {
      signal: new AbortController().signal,
    });
    expect(outcome.status).toBe("invalid");
    if (outcome.status === "invalid") {
      expect(outcome.error).toMatchObject({ code: "invalid_response", retryable: false });
      expect(outcome.issues.join(" ")).toContain("A-999");
      expect(outcome).not.toHaveProperty("response");
    }
  });

  it.each([
    ["not an object", "hello"],
    ["null", null],
    ["wrong contract version", { ...makeCompleted(), contractVersion: "0.1.0" }],
    ["missing field", (() => { const { meta: _meta, ...rest } = makeCompleted(); return rest; })()],
    ["extra field", { ...makeCompleted(), surprise: true }],
    ["approved status smuggled in", { ...makeCompleted(), reviewStatus: "approved" }],
  ])("rejects %s", async (_name, body) => {
    const outcome = await executeReview(serviceReturning(body), request, {
      signal: new AbortController().signal,
    });
    expect(outcome.status).toBe("invalid");
  });

  it("maps a service that throws to a retryable failure", async () => {
    const service: ReviewService = serviceOf(vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    const outcome = await executeReview(service, request, { signal: new AbortController().signal });
    expect(outcome).toMatchObject({ status: "failed", error: { code: "service_unreachable", retryable: true } });
  });

  it("returns cancelled when the call is aborted", async () => {
    const controller = new AbortController();
    const service: ReviewService = serviceOf(
      (_request, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    const pending = executeReview(service, request, { signal: controller.signal });
    controller.abort();
    expect(await pending).toEqual({ status: "cancelled" });
  });

  it("returns cancelled when a response arrives after the abort", async () => {
    const controller = new AbortController();
    const service: ReviewService = serviceOf(async () => {
      controller.abort();
      return makeCompleted();
    });
    expect(await executeReview(service, request, { signal: controller.signal })).toEqual({ status: "cancelled" });
  });
});
