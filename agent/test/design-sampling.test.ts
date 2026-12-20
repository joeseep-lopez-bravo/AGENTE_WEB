import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompletedResponse } from "../src/contract/index.js";
import { IcaError } from "../src/ica/index.js";
import {
  DEFAULT_TEMPERATURE,
  TEMPERATURE_VARIABLE,
  isTemperatureRejection,
  resetSamplingMemory,
  resolveTemperature,
  temperatureRejectedFor,
  withSampling,
} from "../src/design/index.js";
import { reviewStory } from "../src/review/index.js";
import { analyzeTestConditions } from "../src/design/index.js";
import {
  FULL_ITEMS,
  analysisReply,
  baseDeps,
  casesRequest,
  designFromPrompt,
  happyHandler,
  kindOf,
  scriptedClient,
  type Handler,
} from "./design-fixtures.js";

beforeEach(() => resetSamplingMemory());
afterEach(() => resetSamplingMemory());

const rejection = (status = 400, detail = "Unsupported parameter: temperature") => new IcaError("ica_bad_request", `ICA responded with HTTP ${status}: ${detail}`, false, status);

describe("resolveTemperature (K-08)", () => {
  it("defaults to 0.2", () => {
    expect(DEFAULT_TEMPERATURE).toBe(0.2);
    expect(resolveTemperature(undefined, {})).toBe(0.2);
  });

  it("lets the environment override it, with off to disable and bad values ignored", () => {
    expect(resolveTemperature(undefined, { [TEMPERATURE_VARIABLE]: "0" })).toBe(0);
    expect(resolveTemperature(undefined, { [TEMPERATURE_VARIABLE]: "0.5" })).toBe(0.5);
    expect(resolveTemperature(undefined, { [TEMPERATURE_VARIABLE]: "OFF" })).toBeUndefined();
    expect(resolveTemperature(undefined, { [TEMPERATURE_VARIABLE]: "hot" })).toBe(0.2);
    expect(resolveTemperature(undefined, { [TEMPERATURE_VARIABLE]: "7" })).toBe(0.2);
    expect(resolveTemperature(undefined, { [TEMPERATURE_VARIABLE]: " " })).toBe(0.2);
  });

  it("lets an explicit value win over the environment", () => {
    expect(resolveTemperature(0.1, { [TEMPERATURE_VARIABLE]: "off" })).toBe(0.1);
    expect(resolveTemperature("off", { [TEMPERATURE_VARIABLE]: "0.5" })).toBeUndefined();
  });
});

describe("isTemperatureRejection", () => {
  it("is true for a 400 or a 422 that names the temperature, and for nothing else", () => {
    expect(isTemperatureRejection(rejection(400))).toBe(true);
    expect(isTemperatureRejection(rejection(422, "'temperature' is not allowed for this model"))).toBe(true);
    expect(isTemperatureRejection(rejection(400, "messages is required"))).toBe(false);
    expect(isTemperatureRejection(rejection(500))).toBe(false);
    expect(isTemperatureRejection(new Error("temperature"))).toBe(false);
  });
});

describe("withSampling", () => {
  const request = { model: "m", messages: [{ role: "user" as const, content: "hi" }] };

  it("adds the temperature and reports it", async () => {
    const { client, calls } = scriptedClient(() => "{}");
    const sampling = withSampling(client, 0.2);
    await sampling.client.chat(request);
    expect(calls[0]!.temperature).toBe(0.2);
    expect(sampling.summary()).toEqual({ temperature: 0.2 });
  });

  it("sends nothing and reports nothing without a temperature", async () => {
    const { client, calls } = scriptedClient(() => "{}");
    const sampling = withSampling(client, undefined);
    await sampling.client.chat(request);
    expect(calls[0]).not.toHaveProperty("temperature");
    expect(sampling.summary()).toBeUndefined();
  });

  it("repeats the call once without the temperature when ICA rejects it, and says so (AC-K6)", async () => {
    const { client, calls } = scriptedClient((call) => (call.temperature === undefined ? "{}" : rejection()));
    const sampling = withSampling(client, 0.2);
    const result = await sampling.client.chat(request);
    expect(result.content).toBe("{}");
    expect(calls.map((call) => call.temperature)).toEqual([0.2, undefined]);
    expect(sampling.summary()).toEqual({ temperatureRejected: true });
    expect(temperatureRejectedFor("m")).toBe(true);
  });

  it("remembers the refusal in the process: later calls and later operations skip the temperature", async () => {
    const first = scriptedClient((call) => (call.temperature === undefined ? "{}" : rejection(422)));
    await withSampling(first.client, 0.2).client.chat(request);
    const second = scriptedClient(() => "{}");
    const later = withSampling(second.client, 0.2);
    await later.client.chat(request);
    await later.client.chat(request);
    expect(second.calls.map((call) => call.temperature)).toEqual([undefined, undefined]);
    expect(later.summary()).toEqual({ temperatureRejected: true });
    // Another model is not affected.
    const other = scriptedClient(() => "{}");
    await withSampling(other.client, 0.2).client.chat({ ...request, model: "other" });
    expect(other.calls[0]!.temperature).toBe(0.2);
  });

  it("does not hide other failures: a 400 that is not about the temperature is thrown, and nothing is remembered", async () => {
    const { client, calls } = scriptedClient(() => rejection(400, "messages is required"));
    const sampling = withSampling(client, 0.2);
    await expect(sampling.client.chat(request)).rejects.toThrow("messages is required");
    expect(calls).toHaveLength(1);
    expect(temperatureRejectedFor("m")).toBe(false);
  });

  it("repeats only once: a second failure is the caller's", async () => {
    const { client, calls } = scriptedClient(() => rejection());
    await expect(withSampling(client, 0.2).client.chat(request)).rejects.toBeInstanceOf(IcaError);
    expect(calls).toHaveLength(2);
  });
});

describe("temperature in the cases pipeline (AC-K6)", () => {
  const completed = (response: unknown) => response as CompletedResponse;

  it("repeats the first call without it, records it in the metadata, and skips it afterwards", async () => {
    const handler: Handler = (call) => {
      if (call.temperature !== undefined) return rejection();
      return happyHandler()(call, 0);
    };
    const first = scriptedClient(handler);
    const response = completed(await reviewStory(casesRequest(), baseDeps(first.client)));
    expect(response.status).toBe("completed");
    expect(response.meta.sampling).toEqual({ temperatureRejected: true });
    // One refused attempt, then the real calls without the parameter for both stages.
    expect(first.calls.map((call) => call.temperature)).toEqual([0.2, undefined, undefined]);

    const second = scriptedClient(handler);
    const again = completed(await reviewStory(casesRequest(), baseDeps(second.client)));
    expect(second.calls.every((call) => call.temperature === undefined)).toBe(true);
    expect(again.meta.sampling).toEqual({ temperatureRejected: true });
    expect(second.calls).toHaveLength(2);
  });
});

describe("analyzeTestConditions (K-05)", () => {
  it("returns the coverage items, gaps and assumptions in the usual envelope", async () => {
    const { client, calls } = scriptedClient(happyHandler());
    const response = await analyzeTestConditions(casesRequest(), baseDeps(client));
    expect(response.status).toBe("completed");
    if (response.status !== "completed") return;
    expect(calls).toHaveLength(1);
    expect(kindOf(calls[0]!)).toBe("analysis");
    expect(response.coverageItems).toHaveLength(FULL_ITEMS.length);
    expect(response.coverageItems[0]).toMatchObject({ id: "CI-001", kind: "main_flow" });
    expect(response.contractVersion).toBe("0.6.0");
    expect(response.reviewStatus).toBe("proposed");
    expect(response.meta.coverage).toMatchObject({ items: FULL_ITEMS.length, covered: 0, mainFlowCovered: true, status: "complete" });
    expect(response.meta.usage).toEqual({ promptTokens: 100, completionTokens: 50, totalTokens: 150 });
    expect(calls[0]!.temperature).toBe(0.2);
  });

  it("is refused for a request that is not a cases request, and for an invalid one", async () => {
    const { client, calls } = scriptedClient(happyHandler());
    expect(await analyzeTestConditions({ ...casesRequest(), mode: undefined, casesInput: undefined }, baseDeps(client))).toMatchObject({ status: "failed", error: { code: "input_invalid" } });
    expect(await analyzeTestConditions({ nope: true }, baseDeps(client))).toMatchObject({ status: "failed", error: { code: "input_invalid" } });
    expect(calls).toHaveLength(0);
  });

  it("is blocked by the gate before any call", async () => {
    const { client, calls } = scriptedClient(happyHandler());
    const blocked = await analyzeTestConditions(casesRequest({ dataAuthorization: undefined }), baseDeps(client));
    expect(blocked.status === "blocked" || blocked.status === "failed").toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("sends a credential in an answer to the analysis intact (product decision: test data)", async () => {
    const { client, calls } = scriptedClient(happyHandler());
    const response = await analyzeTestConditions(casesRequest({}, { questions: [{ id: "Q-001", text: "Key?", state: "answered", answer: "Use sk-abcdef1234567890abcdef" }] }), baseDeps(client));
    expect(response.status).toBe("completed");
    expect(JSON.stringify(calls[0]!.messages)).toContain("sk-abcdef1234567890abcdef");
  });

  it("reports a partial analysis when a check still fails after the one targeted repair", async () => {
    const { client } = scriptedClient((call) => (kindOf(call) === "analysis" ? analysisReply(FULL_ITEMS.slice(1)) : analysisReply([])));
    const response = await analyzeTestConditions(casesRequest(), baseDeps(client));
    expect(response.status).toBe("completed");
    if (response.status === "completed") {
      expect(response.meta.coverage).toMatchObject({ status: "partial", mainFlowCovered: false });
      expect(response.meta.coverage!.failedChecks![0]).toContain("main_flow_missing");
    }
  });

  it("fails with the usual envelope when the reply is invalid after the repair", async () => {
    const { client } = scriptedClient(() => "nope");
    expect(await analyzeTestConditions(casesRequest(), baseDeps(client))).toMatchObject({ status: "failed", error: { code: "invalid_model_output" } });
  });
});

describe("the design reads the items it is given", () => {
  it("writes one case per item for any list of items (AC-K2)", async () => {
    for (const count of [3, 4, 5, 6]) {
      const items = FULL_ITEMS.slice(0, count);
      const handler: Handler = (call) => (kindOf(call) === "analysis" ? analysisReply(items, { coverageGaps: count < 6 ? [{ sourceRef: { kind: "acceptance_criterion", id: "AC-3" }, reason: "not measurable" }] : [] }) : kindOf(call) === "design" ? designFromPrompt(call) : analysisReply([]));
      const { client } = scriptedClient(handler);
      const response = (await reviewStory(casesRequest(), baseDeps(client))) as CompletedResponse;
      expect(response.testCases.length, `${count} items`).toBe(response.meta.coverageItems!.length);
    }
  });
});
