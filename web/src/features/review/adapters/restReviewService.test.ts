import { describe, expect, it, vi } from "vitest";
import type { ImproveRequest, VerifyRequest } from "@contract";
import { makeAnalysis, makeCompleted, makeImproved, makeRequest, makeVerify } from "../../../test/builders";
import { executeImprove, executeReview, executeVerify } from "../application/executeReview";
import { IMPROVE_ENDPOINT, REVIEW_ENDPOINT, VERIFY_ENDPOINT, createRestReviewService } from "./restReviewService";

const request = makeRequest();

const completedBody = {
  status: "completed",
  contractVersion: "0.2.0",
  reviewStatus: "proposed",
  assessment: "ready",
  findings: [],
  questions: [],
  assumptions: [],
  testCases: [],
  coverageGaps: [],
  meta: { model: "fake-model", attempts: 1 },
};

const blockedBody = {
  status: "blocked",
  contractVersion: "0.2.0",
  reason: "credentials_detected",
  requiredValidation: ["Quite las credenciales y vuelva a enviar."],
};

const failedBody = (code: string, message: string, retryable: boolean) => ({
  status: "failed",
  contractVersion: "0.2.0",
  error: { code, message, retryable },
});

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function serviceWith(fetchImpl: typeof fetch) {
  return createRestReviewService({ fetch: fetchImpl });
}

const neverAborted = () => new AbortController().signal;

/** A fetch that stays pending until its signal aborts, then rejects like the real one does. */
function hangingFetch(): typeof fetch {
  return ((_url: string | URL | Request, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      const abort = () => reject(new DOMException("The operation was aborted.", "AbortError"));
      if (init?.signal?.aborted) abort();
      init?.signal?.addEventListener("abort", abort, { once: true });
    })) as typeof fetch;
}

describe("createRestReviewService", () => {
  it("posts the request as JSON to the review endpoint with the caller signal", async () => {
    const fetchSpy = vi.fn(async () => jsonResponse(completedBody));
    const controller = new AbortController();
    await serviceWith(fetchSpy as unknown as typeof fetch).review(request, { signal: controller.signal });

    expect(REVIEW_ENDPOINT).toBe("/api/review");
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/review");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(init.body))).toEqual(request);
    expect(init.signal).toBe(controller.signal);
  });

  it("sends no cookies and does not cache", async () => {
    const fetchSpy = vi.fn(async () => jsonResponse(completedBody));
    await serviceWith(fetchSpy as unknown as typeof fetch).review(request, { signal: neverAborted() });
    const [, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.credentials).toBe("omit");
    expect(init.cache).toBe("no-store");
  });

  it("uses a custom endpoint when one is given", async () => {
    const fetchSpy = vi.fn(async () => jsonResponse(completedBody));
    await createRestReviewService({ fetch: fetchSpy as unknown as typeof fetch, endpoint: "/otra/ruta" }).review(request, {
      signal: neverAborted(),
    });
    expect((fetchSpy.mock.calls[0] as unknown as [string])[0]).toBe("/otra/ruta");
  });

  it("returns the parsed body of a successful review untouched", async () => {
    const body = await serviceWith((async () => jsonResponse(completedBody)) as typeof fetch).review(request, {
      signal: neverAborted(),
    });
    expect(body).toEqual(completedBody);
  });

  it("returns a blocked body", async () => {
    const body = await serviceWith((async () => jsonResponse(blockedBody)) as typeof fetch).review(request, {
      signal: neverAborted(),
    });
    expect(body).toEqual(blockedBody);
  });

  it.each([
    [400, "input_invalid", false],
    [413, "input_invalid", false],
    [415, "input_invalid", false],
    [429, "ica_unavailable", true],
    [500, "internal_error", false],
  ])("returns the contract failure body of an HTTP %i instead of throwing", async (status, code, retryable) => {
    const failure = failedBody(code, "Mensaje del servidor.", retryable);
    const body = await serviceWith((async () => jsonResponse(failure, status)) as typeof fetch).review(request, {
      signal: neverAborted(),
    });
    expect(body).toEqual(failure);
  });

  it("rejects when the network fails", async () => {
    const service = serviceWith((async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch);
    await expect(service.review(request, { signal: neverAborted() })).rejects.toBeInstanceOf(TypeError);
  });

  it.each([
    ["an HTML error page", () => new Response("<html>Bad gateway</html>", { status: 502, headers: { "content-type": "text/html" } })],
    ["an empty body", () => new Response("", { status: 200 })],
    ["plain text", () => new Response("hola", { status: 200, headers: { "content-type": "text/plain" } })],
  ])("rejects when the body is not JSON (%s)", async (_name, make) => {
    const service = serviceWith((async () => make()) as typeof fetch);
    const error = await service.review(request, { signal: neverAborted() }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).not.toBe("AbortError");
  });

  it("rejects with an AbortError when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const error = await serviceWith(hangingFetch())
      .review(request, { signal: controller.signal })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ name: "AbortError" });
  });

  it("rejects with an AbortError when the signal aborts while waiting", async () => {
    const controller = new AbortController();
    const pending = serviceWith(hangingFetch())
      .review(request, { signal: controller.signal })
      .catch((e: unknown) => e);
    controller.abort();
    expect(await pending).toMatchObject({ name: "AbortError" });
  });

  it("rejects with an AbortError when the signal aborts while the body is being read", async () => {
    const controller = new AbortController();
    const slowBody = (async () =>
      ({
        ok: true,
        status: 200,
        json: () =>
          new Promise((_resolve, reject) => {
            controller.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
          }),
      }) as unknown as Response) as typeof fetch;
    const pending = serviceWith(slowBody)
      .review(request, { signal: controller.signal })
      .catch((e: unknown) => e);
    await Promise.resolve();
    controller.abort();
    expect(await pending).toMatchObject({ name: "AbortError" });
  });
});

describe("the REST service seen through executeReview", () => {
  const run = (fetchImpl: typeof fetch) =>
    executeReview(serviceWith(fetchImpl), request, { signal: neverAborted() });

  it("turns a completed body into a completed outcome", async () => {
    const outcome = await run((async () => jsonResponse(completedBody)) as typeof fetch);
    expect(outcome.status).toBe("completed");
  });

  it("turns a blocked body into a blocked outcome", async () => {
    const outcome = await run((async () => jsonResponse(blockedBody)) as typeof fetch);
    expect(outcome).toMatchObject({ status: "blocked", reason: "credentials_detected" });
  });

  it("shows the contract failure of an HTTP 400 as a failure with the server's message", async () => {
    const outcome = await run((async () =>
      jsonResponse(failedBody("input_invalid", "La solicitud no es válida.", false), 400)) as typeof fetch);
    expect(outcome).toMatchObject({
      status: "failed",
      error: { code: "input_invalid", message: "La solicitud no es válida.", retryable: false },
    });
  });

  it("shows a retryable failure of an HTTP 429 as retryable", async () => {
    const outcome = await run((async () =>
      jsonResponse(failedBody("ica_unavailable", "Hay demasiadas revisiones en curso.", true), 429)) as typeof fetch);
    expect(outcome).toMatchObject({ status: "failed", error: { retryable: true } });
  });

  it("shows a network error as the unreachable failure, never as results", async () => {
    const outcome = await run((async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch);
    expect(outcome).toMatchObject({ status: "failed", error: { code: "service_unreachable", retryable: true } });
  });

  it("shows a non-JSON body as the unreachable failure, never as results", async () => {
    const outcome = await run((async () => new Response("<html>502</html>", { status: 502 })) as typeof fetch);
    expect(outcome).toMatchObject({ status: "failed", error: { code: "service_unreachable" } });
  });

  it("shows JSON that breaks the contract as an invalid response", async () => {
    const outcome = await run((async () => jsonResponse({ status: "completed", findings: "nope" })) as typeof fetch);
    expect(outcome.status).toBe("invalid");
  });

  it("reports a cancelled review when the user aborts", async () => {
    const controller = new AbortController();
    const pending = executeReview(serviceWith(hangingFetch()), request, { signal: controller.signal });
    controller.abort();
    expect(await pending).toEqual({ status: "cancelled" });
  });
});

const improveRequest: ImproveRequest = {
  original: request,
  findings: [],
  questions: [{ id: "Q-001", text: "Is there a minimum order?", state: "answered", answer: "No minimum." }],
  assumptions: [],
};

const verifyRequest: VerifyRequest = {
  original: request,
  findings: [],
  improved: { title: "T", story: "S", acceptanceCriteria: [] },
};

describe("the REST service, improvement chain and cases mode", () => {
  it("posts an improve request to /api/improve and a verify request to /api/verify, with the same transport settings", async () => {
    const fetchSpy = vi.fn(async () => jsonResponse(makeImproved()));
    const service = serviceWith(fetchSpy as unknown as typeof fetch);
    const controller = new AbortController();
    await service.improve(improveRequest, { signal: controller.signal });
    await service.verify(verifyRequest, { signal: controller.signal });

    expect([IMPROVE_ENDPOINT, VERIFY_ENDPOINT]).toEqual(["/api/improve", "/api/verify"]);
    const calls = fetchSpy.mock.calls as unknown as [string, RequestInit][];
    const [improveUrl, improveInit] = calls[0] as [string, RequestInit];
    const [verifyUrl, verifyInit] = calls[1] as [string, RequestInit];
    expect(improveUrl).toBe("/api/improve");
    expect(verifyUrl).toBe("/api/verify");
    expect(JSON.parse(String(improveInit.body))).toEqual(improveRequest);
    expect(JSON.parse(String(verifyInit.body))).toEqual(verifyRequest);
    for (const init of [improveInit, verifyInit]) {
      expect(init).toMatchObject({ method: "POST", credentials: "omit", cache: "no-store", signal: controller.signal });
    }
  });

  it("sends a cases request through the review endpoint, mode and casesInput included", async () => {
    const fetchSpy = vi.fn(async () => jsonResponse(makeCompleted({ mode: "cases" })));
    const casesRequest = {
      ...request,
      mode: "cases" as const,
      casesInput: { closed: false, questions: [], findings: [], assumptions: [], openItems: [] },
    };
    await serviceWith(fetchSpy as unknown as typeof fetch).review(casesRequest, { signal: neverAborted() });
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(REVIEW_ENDPOINT);
    expect(JSON.parse(String(init.body))).toEqual(casesRequest);
  });

  it("honors custom endpoints for each call", async () => {
    const fetchSpy = vi.fn(async () => jsonResponse(makeImproved()));
    const service = createRestReviewService({
      fetch: fetchSpy as unknown as typeof fetch,
      improveEndpoint: "/a",
      verifyEndpoint: "/b",
    });
    await service.improve(improveRequest, { signal: neverAborted() });
    await service.verify(verifyRequest, { signal: neverAborted() });
    expect(fetchSpy.mock.calls.map((call) => (call as unknown as [string])[0])).toEqual(["/a", "/b"]);
  });

  it("parses improve and verify bodies with their own schema", async () => {
    const improved = await executeImprove(serviceWith((async () => jsonResponse(makeImproved())) as typeof fetch), improveRequest, {
      signal: neverAborted(),
    });
    expect(improved).toMatchObject({ status: "completed", response: { story: makeImproved().story } });
    const verified = await executeVerify(serviceWith((async () => jsonResponse(makeVerify())) as typeof fetch), verifyRequest, {
      signal: neverAborted(),
    });
    expect(verified).toMatchObject({ status: "completed", response: { verdicts: [{ findingId: "F-001", status: "resolved" }] } });
  });

  it("a review body is not a valid improve or verify response", async () => {
    const wrong = (async () => jsonResponse(makeAnalysis())) as typeof fetch;
    expect((await executeImprove(serviceWith(wrong), improveRequest, { signal: neverAborted() })).status).toBe("invalid");
    expect((await executeVerify(serviceWith(wrong), verifyRequest, { signal: neverAborted() })).status).toBe("invalid");
  });

  it("maps blocked and failed bodies of the chain calls like the review call", async () => {
    const blocked = await executeImprove(serviceWith((async () => jsonResponse(blockedBody)) as typeof fetch), improveRequest, {
      signal: neverAborted(),
    });
    expect(blocked).toMatchObject({ status: "blocked", reason: "credentials_detected" });
    const failed = await executeVerify(
      serviceWith((async () => jsonResponse(failedBody("timeout", "Tardó demasiado.", true), 504)) as typeof fetch),
      verifyRequest,
      { signal: neverAborted() },
    );
    expect(failed).toMatchObject({ status: "failed", error: { code: "timeout", retryable: true } });
  });

  it("a network error or a non-JSON body is the unreachable failure", async () => {
    const network = await executeImprove(
      serviceWith((async () => {
        throw new TypeError("Failed to fetch");
      }) as typeof fetch),
      improveRequest,
      { signal: neverAborted() },
    );
    expect(network).toMatchObject({ status: "failed", error: { code: "service_unreachable", retryable: true } });
    const html = await executeVerify(serviceWith((async () => new Response("<html>502</html>", { status: 502 })) as typeof fetch), verifyRequest, {
      signal: neverAborted(),
    });
    expect(html).toMatchObject({ status: "failed", error: { code: "service_unreachable" } });
  });

  it("aborting either call rejects with an AbortError and reports cancelled", async () => {
    const controller = new AbortController();
    const pending = serviceWith(hangingFetch()).improve(improveRequest, { signal: controller.signal }).catch((e: unknown) => e);
    controller.abort();
    expect(await pending).toMatchObject({ name: "AbortError" });

    const second = new AbortController();
    const run = executeVerify(serviceWith(hangingFetch()), verifyRequest, { signal: second.signal });
    second.abort();
    expect(await run).toEqual({ status: "cancelled" });
  });
});
