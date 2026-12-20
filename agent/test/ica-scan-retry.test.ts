import { describe, expect, it } from "vitest";
import { CANCELLED_MESSAGE, IcaClient, IcaError } from "../src/ica/index.js";
import { reviewStory, type ChatClient } from "../src/review/index.js";
import { baseDeps, designFromPrompt, analysisReply, casesRequest, FULL_ITEMS, kindOf, scriptedClient } from "./design-fixtures.js";

/**
 * ICA's gateway sometimes refuses a valid call with `HTTP 400: Security scan failed - configuration error` (once in each of
 * the three real evaluation files, always transient). The shared client repeats the call ONCE for that exact message.
 */

const SCAN = "Security scan failed - configuration error";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (detail = SCAN) => json({ detail }, 400);
const ok = () =>
  json({
    model: "m",
    choices: [{ finish_reason: "stop", message: { content: "OK" } }],
    usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 },
  });
const messages = [{ role: "user" as const, content: "Say OK" }];

function clientWith(responses: Array<() => Response>, scanRetryDelayMs = 0) {
  const calls: RequestInit[] = [];
  let index = 0;
  const fn = (async (_url: string | URL | Request, init?: RequestInit) => {
    calls.push(init ?? {});
    return responses[Math.min(index++, responses.length - 1)]!();
  }) as typeof fetch;
  const client = new IcaClient({ apiKey: "sk-test-secret-1234567890abcdef", baseUrl: "https://ica.example.test/v1/", allowCustomHost: true, fetch: fn, timeoutMs: 1000, scanRetryDelayMs });
  return { client, calls };
}

describe("the security-scan refusal is retried once (all operations share this client)", () => {
  it("repeats the call after the pause, answers with the second reply and says it retried once", async () => {
    const { client, calls } = clientWith([() => refusal(), ok]);
    const result = await client.chat({ model: "m", messages });
    expect(calls).toHaveLength(2);
    expect(result).toMatchObject({ content: "OK", retries: 1 });
    // The refused call generated nothing: the usage is that of the call that answered, not summed twice.
    expect(result.usage).toEqual({ promptTokens: 7, completionTokens: 2, totalTokens: 9 });
  });

  it("sends the same request both times", async () => {
    const { client, calls } = clientWith([() => refusal(), ok]);
    await client.chat({ model: "m", messages, maxTokens: 50 });
    expect(calls[1]!.body).toBe(calls[0]!.body);
  });

  it("waits before the retry (about 1.5 s by default; here 40 ms)", async () => {
    const { client } = clientWith([() => refusal(), ok], 40);
    const started = performance.now();
    await client.chat({ model: "m", messages });
    expect(performance.now() - started).toBeGreaterThanOrEqual(35);
  });

  it("reports a second refusal as it is, with no third call", async () => {
    const { client, calls } = clientWith([() => refusal(), () => refusal()]);
    await expect(client.chat({ model: "m", messages })).rejects.toMatchObject({ code: "ica_bad_request", status: 400 });
    expect(calls).toHaveLength(2);
  });

  it("does not retry any other 400, nor another status", async () => {
    for (const response of [() => refusal("Unsupported parameter: temperature"), () => refusal("Invalid model"), () => json({ detail: "boom" }, 503), () => json({}, 401)]) {
      const { client, calls } = clientWith([response, ok]);
      await expect(client.chat({ model: "m", messages })).rejects.toBeInstanceOf(IcaError);
      expect(calls).toHaveLength(1);
    }
  });

  it("does not wait out the pause when the caller cancels", async () => {
    const controller = new AbortController();
    const { client, calls } = clientWith([() => refusal(), ok], 5000);
    const started = performance.now();
    const pending = client.chat({ model: "m", messages, signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await expect(pending).rejects.toMatchObject({ message: CANCELLED_MESSAGE });
    expect(performance.now() - started).toBeLessThan(1000);
    expect(calls).toHaveLength(1);
  });

  it("never carries the key or the refused text into the error of a second refusal", async () => {
    const { client } = clientWith([() => refusal(`${SCAN} sk-test-secret-1234567890abcdef`), () => refusal(`${SCAN} sk-test-secret-1234567890abcdef`)]);
    const error = await client.chat({ model: "m", messages }).catch((caught: unknown) => caught);
    expect((error as Error).message).not.toContain("sk-test-secret");
  });
});

describe("meta.retries counts the repeated calls without inventing attempts or tokens", () => {
  const handler = (call: Parameters<typeof kindOf>[0]) => (kindOf(call) === "analysis" ? analysisReply(FULL_ITEMS) : designFromPrompt(call));

  it("adds up the retries a call reports, and leaves attempts, repairs and usage as they were", async () => {
    const inner = scriptedClient(handler);
    // The real client reports `retries: 1` when its first HTTP call was refused; here the design call does.
    const client: ChatClient = {
      chat: async (request) => {
        const result = await inner.client.chat(request);
        return kindOf(request) === "design" ? { ...result, retries: 1 } : result;
      },
    };
    const response = await reviewStory(casesRequest(), baseDeps(client));
    expect(response.status).toBe("completed");
    if (response.status !== "completed") return;
    expect(response.meta.retries).toBe(1);
    expect(response.meta.attempts).toBe(2);
    expect(response.meta.repairs).toBe(0);
    expect(response.meta.usage?.totalTokens).toBe(300);
  });

  it("has no retries field when nothing was repeated", async () => {
    const { client } = scriptedClient(handler);
    const response = await reviewStory(casesRequest(), baseDeps(client));
    expect(response.status === "completed" && "retries" in response.meta).toBe(false);
  });
});
