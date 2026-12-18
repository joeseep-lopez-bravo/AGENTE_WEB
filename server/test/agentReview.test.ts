import { describe, expect, it } from "vitest";
import { CONTRACT_VERSION, IcaError, type ChatClient, type IcaChatRequest, type IcaChatResult } from "@hackaton/qa-agent";
import { createAgentImprove, createAgentReview, createAgentVerify } from "../src/agentReview.js";
import { validImproveRequest, validRequest, validVerifyRequest } from "./helpers.js";

const settings = { model: "fake-model", authorizedModels: [] as string[], maxTokens: 4000 };

function fakeClient(chat: (request: IcaChatRequest) => Promise<IcaChatResult>) {
  const calls: IcaChatRequest[] = [];
  const client: ChatClient = {
    chat: async (request) => {
      calls.push(request);
      return chat(request);
    },
  };
  return { client, calls };
}

describe("createAgentReview", () => {
  it("blocks credentials without calling ICA", async () => {
    const { client, calls } = fakeClient(async () => {
      throw new Error("must not be called");
    });
    const review = createAgentReview({ client, ...settings });
    const response = await review({
      ...validRequest,
      story: "Use the key sk-EXAMPLE-NOT-A-REAL-KEY-0000 for the calls.",
    });
    expect(response).toMatchObject({ status: "blocked", reason: "credentials_detected" });
    expect(calls).toHaveLength(0);
  });

  it("sends the configured model and token limit and forwards the abort signal", async () => {
    const controller = new AbortController();
    const { client, calls } = fakeClient(async () => {
      throw new IcaError("ica_unavailable", "Could not reach ICA.", true);
    });
    const review = createAgentReview({ client, ...settings });
    const response = await review(validRequest, { signal: controller.signal });

    expect(response).toEqual({
      status: "failed",
      contractVersion: CONTRACT_VERSION,
      error: { code: "ica_unavailable", message: "Could not reach ICA.", retryable: true },
    });
    expect(calls[0]).toMatchObject({ model: "fake-model", maxTokens: 4000 });
    expect(calls[0]?.signal).toBe(controller.signal);
  });

  it("does not add a signal when the caller gave none", async () => {
    const { client, calls } = fakeClient(async () => {
      throw new IcaError("timeout", "slow", true);
    });
    await createAgentReview({ client, ...settings })(validRequest);
    expect(calls[0]).not.toHaveProperty("signal");
  });
});

describe.each([
  ["improve", createAgentImprove, validImproveRequest],
  ["verify", createAgentVerify, validVerifyRequest],
] as const)("agent adapter for %s", (_name, create, validBody) => {
  const credentialsStory = "Use the key sk-EXAMPLE-NOT-A-REAL-KEY-0000 for the calls.";

  it("blocks credentials in the original story without calling ICA", async () => {
    const { client, calls } = fakeClient(async () => {
      throw new Error("must not be called");
    });
    const run = create({ client, ...settings });
    const response = await run({ ...validBody, original: { ...validRequest, story: credentialsStory } });
    expect(response).toMatchObject({ status: "blocked", reason: "credentials_detected" });
    expect(calls).toHaveLength(0);
  });

  it("returns a contract failure for an invalid request, without calling ICA", async () => {
    const { client, calls } = fakeClient(async () => {
      throw new Error("must not be called");
    });
    const response = await create({ client, ...settings })({ nope: true });
    expect(response).toMatchObject({ status: "failed", error: { code: "input_invalid" } });
    expect(calls).toHaveLength(0);
  });

  it("sends the configured model and token limit and forwards the abort signal", async () => {
    const controller = new AbortController();
    const { client, calls } = fakeClient(async () => {
      throw new IcaError("ica_unavailable", "Could not reach ICA.", true);
    });
    const response = await create({ client, ...settings })(validBody, { signal: controller.signal });

    expect(response).toMatchObject({ status: "failed", error: { code: "ica_unavailable", retryable: true } });
    expect(calls[0]).toMatchObject({ model: "fake-model", maxTokens: 4000 });
    expect(calls[0]?.signal).toBe(controller.signal);
  });
});
