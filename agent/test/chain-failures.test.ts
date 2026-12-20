import { describe, expect, it } from "vitest";
import { improveStory, verifyImprovement } from "../src/chain/index.js";
import { reviewStory, type ChatClient } from "../src/review/index.js";
import { IcaError, type IcaChatRequest, type IcaChatResult } from "../src/ica/index.js";
import { ReviewResponseSchema, ImproveResponseSchema, VerifyResponseSchema } from "../src/contract/index.js";
import {
  deps,
  fakeClient,
  improveInput,
  originalRequest,
  verifyInput,
} from "./chain-fixtures.js";

import type { OperationDeps } from "../src/chain/index.js";

const reviewCasesInput = {
  ...originalRequest,
  mode: "cases",
  casesInput: { closed: true },
};

type Deps = OperationDeps;
const operations = [
  ["improveStory", (d: Deps) => improveStory(improveInput, d), ImproveResponseSchema],
  ["verifyImprovement", (d: Deps) => verifyImprovement(verifyInput, d), VerifyResponseSchema],
  ["reviewStory (analysis)", (d: Deps) => reviewStory({ ...originalRequest, mode: "analysis" }, d), ReviewResponseSchema],
  ["reviewStory (cases)", (d: Deps) => reviewStory(reviewCasesInput, d), ReviewResponseSchema],
] as const;

describe.each(operations)("%s never throws (CH-09)", (_name, run, schema) => {
  it.each([
    ["an ICA error", new IcaError("ica_unavailable", "ICA is down.", true, 503), "ica_unavailable", true],
    ["an ICA timeout", new IcaError("timeout", "ICA did not respond within 180000 ms.", true), "timeout", true],
    ["an ICA auth failure", new IcaError("ica_auth_failed", "ICA rejected the key.", false, 401), "ica_auth_failed", false],
    ["an unexpected error", new Error("boom with details"), "internal_error", false],
  ])("returns failed on %s", async (_label, error, code, retryable) => {
    const { client, calls } = fakeClient([error]);
    const response = await run(deps(client));
    expect(response).toMatchObject({
      status: "failed",
      contractVersion: "0.6.0",
      error: { code, retryable },
    });
    expect(schema.safeParse(response).success).toBe(true);
    expect(JSON.stringify(response)).not.toContain("boom with details");
    expect(calls).toHaveLength(1);
  });

  it("returns failed without calling ICA when the signal is already aborted", async () => {
    const calls: IcaChatRequest[] = [];
    const client: ChatClient = {
      async chat(call): Promise<IcaChatResult> {
        calls.push(call);
        return { content: "{}", model: undefined, finishReason: "stop", usage: undefined };
      },
    };
    const controller = new AbortController();
    controller.abort();
    const response = await run({ ...deps(client), signal: controller.signal });
    expect(calls).toHaveLength(0);
    expect(response).toMatchObject({ status: "failed", error: { code: "internal_error", retryable: false } });
  });

  it("does not start a repair attempt after the signal aborted during a call", async () => {
    const controller = new AbortController();
    let count = 0;
    const client: ChatClient = {
      async chat(): Promise<IcaChatResult> {
        count += 1;
        controller.abort();
        return { content: "not json", model: undefined, finishReason: "stop", usage: undefined };
      },
    };
    const response = await run({ ...deps(client), signal: controller.signal });
    expect(count).toBe(1);
    expect(response).toMatchObject({ status: "failed", error: { code: "internal_error" } });
  });

  it("passes the caller signal to the client", async () => {
    const seen: Array<AbortSignal | undefined> = [];
    const client: ChatClient = {
      async chat(call): Promise<IcaChatResult> {
        seen.push(call.signal);
        return { content: "not json", model: undefined, finishReason: "stop", usage: undefined };
      },
    };
    const controller = new AbortController();
    await run({ ...deps(client), signal: controller.signal });
    expect(seen[0]).toBe(controller.signal);
  });

  it("returns invalid_model_output without echoing a bad reply", async () => {
    const { client } = fakeClient(["SECRET-LOOKING-REPLY not json"]);
    const response = await run(deps(client));
    expect(response).toMatchObject({ status: "failed", error: { code: "invalid_model_output" } });
    expect(JSON.stringify(response)).not.toContain("SECRET-LOOKING-REPLY");
  });
});
