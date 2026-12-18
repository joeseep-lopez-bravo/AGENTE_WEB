import { describe, expect, it } from "vitest";
import { ConfigError } from "../src/config.js";
import { IcaClient, IcaError } from "../src/ica/index.js";

const API_KEY = "sk-test-secret-1234567890abcdef";

type FetchCall = { url: string; init: RequestInit };

function fakeFetch(respond: (call: FetchCall) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { fn, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const okBody = {
  model: "claude-sonnet-5-5",
  choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "OK" } }],
  usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
};

const messages = [{ role: "user" as const, content: "Say OK" }];

const clientWith = (fn: typeof fetch) =>
  new IcaClient({
    apiKey: API_KEY,
    baseUrl: "https://ica.example.test/v1/",
    allowCustomHost: true,
    fetch: fn,
    timeoutMs: 1000,
  });

describe("IcaClient construction", () => {
  it("refuses a host outside ibm.com unless explicitly allowed", () => {
    expect(() => new IcaClient({ apiKey: API_KEY, baseUrl: "https://evil.example.com/v1" })).toThrow(
      ConfigError,
    );
  });

  it("refuses an empty or malformed API key", () => {
    const baseUrl = "https://api.servicesessentials.ibm.com/v1";
    expect(() => new IcaClient({ apiKey: "", baseUrl })).toThrow(ConfigError);
    expect(() => new IcaClient({ apiKey: "bad key", baseUrl })).toThrow(ConfigError);
  });
});

describe("IcaClient.chat", () => {
  it("posts to the chat-models endpoint with a bearer token and no streaming", async () => {
    const { fn, calls } = fakeFetch(() => json(okBody));
    await clientWith(fn).chat({ model: "claude-sonnet-5-5", messages, temperature: 0, maxTokens: 50 });

    const call = calls[0]!;
    expect(call.url).toBe("https://ica.example.test/v1/chat-models/chat/completions");
    expect(call.init.method).toBe("POST");
    expect(call.init.redirect).toBe("error");
    expect((call.init.headers as Record<string, string>)["Authorization"]).toBe(`Bearer ${API_KEY}`);
    expect(JSON.parse(String(call.init.body))).toEqual({
      model: "claude-sonnet-5-5",
      messages,
      stream: false,
      temperature: 0,
      max_tokens: 50,
    });
  });

  it("returns the content, model and usage", async () => {
    const { fn } = fakeFetch(() => json(okBody));
    const result = await clientWith(fn).chat({ model: "claude-sonnet-5-5", messages });
    expect(result).toMatchObject({
      content: "OK",
      model: "claude-sonnet-5-5",
      finishReason: "stop",
      usage: { promptTokens: 5, completionTokens: 1, totalTokens: 6 },
    });
  });

  it.each([
    [400, "ica_bad_request", false],
    [401, "ica_auth_failed", false],
    [403, "ica_auth_failed", false],
    [404, "ica_bad_request", false],
    [408, "timeout", true],
    [429, "ica_unavailable", true],
    [500, "ica_unavailable", true],
    [503, "ica_unavailable", true],
  ])("maps HTTP %i to %s (retryable: %s)", async (status, code, retryable) => {
    const { fn } = fakeFetch(() => json({ detail: "nope" }, status));
    const error = await clientWith(fn)
      .chat({ model: "m", messages })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IcaError);
    expect(error).toMatchObject({ code, retryable, status });
  });

  it("reports a timeout while reading the body as a timeout error", async () => {
    const { fn } = fakeFetch(
      () =>
        ({
          ok: true,
          status: 200,
          text: () => Promise.reject(new DOMException("The operation timed out.", "TimeoutError")),
        }) as unknown as Response,
    );
    const error = await clientWith(fn)
      .chat({ model: "m", messages })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IcaError);
    expect(error).toMatchObject({ code: "timeout", retryable: true });
  });

  it("reports a connection reset while reading the body as ICA unavailable", async () => {
    const { fn } = fakeFetch(
      () =>
        ({
          ok: true,
          status: 200,
          text: () => Promise.reject(new TypeError("terminated")),
        }) as unknown as Response,
    );
    const error = await clientWith(fn)
      .chat({ model: "m", messages })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "ica_unavailable", retryable: true });
  });

  it("reports a timeout as a retryable timeout error", async () => {
    const { fn } = fakeFetch(() => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    });
    const error = await clientWith(fn)
      .chat({ model: "m", messages })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "timeout", retryable: true });
  });

  it("passes the caller signal to fetch together with the timeout and stops when the caller aborts", async () => {
    const controller = new AbortController();
    const { fn, calls } = fakeFetch(
      (call) =>
        new Promise<Response>((_resolve, reject) => {
          call.init.signal?.addEventListener("abort", () => reject(call.init.signal?.reason), { once: true });
        }),
    );
    const pending = clientWith(fn)
      .chat({ model: "m", messages, signal: controller.signal })
      .catch((e: unknown) => e);
    await Promise.resolve();
    expect(calls[0]?.init.signal?.aborted).toBe(false);

    controller.abort();
    const error = await pending;
    expect(error).toBeInstanceOf(IcaError);
    expect(error).toMatchObject({ code: "internal_error", retryable: false });
    expect((error as IcaError).message).toMatch(/cancelled/i);
  });

  it("does not call ICA when the caller signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const { fn } = fakeFetch((call) => {
      call.init.signal?.throwIfAborted();
      return json(okBody);
    });
    const error = await clientWith(fn)
      .chat({ model: "m", messages, signal: controller.signal })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "internal_error", retryable: false });
  });

  it("still reports a timeout as a timeout when a caller signal is present but not aborted", async () => {
    const controller = new AbortController();
    const { fn } = fakeFetch(() => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    });
    const error = await clientWith(fn)
      .chat({ model: "m", messages, signal: controller.signal })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "timeout", retryable: true });
  });

  it("reports a network failure as ICA unavailable", async () => {
    const { fn } = fakeFetch(() => {
      throw new TypeError("fetch failed");
    });
    const error = await clientWith(fn)
      .chat({ model: "m", messages })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "ica_unavailable", retryable: true });
  });

  it("treats a malformed success body as an error instead of a result", async () => {
    const { fn } = fakeFetch(() => json({ choices: [] }));
    const error = await clientWith(fn)
      .chat({ model: "m", messages })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IcaError);
  });

  it("never exposes the API key in an error message", async () => {
    const { fn } = fakeFetch(() => json({ detail: `Invalid key ${API_KEY}` }, 401));
    const error = (await clientWith(fn)
      .chat({ model: "m", messages })
      .catch((e: unknown) => e)) as IcaError;
    expect(error.message).not.toContain(API_KEY);
  });

  it("converts an error into a failed review response", async () => {
    const { fn } = fakeFetch(() => json({ detail: "down" }, 503));
    const error = (await clientWith(fn)
      .chat({ model: "m", messages })
      .catch((e: unknown) => e)) as IcaError;
    expect(error.toFailedResponse()).toMatchObject({
      status: "failed",
      error: { code: "ica_unavailable", retryable: true },
    });
  });
});
