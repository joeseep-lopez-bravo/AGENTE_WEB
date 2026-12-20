import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ImproveRequestSchema,
  ReviewRequestSchema,
  VALIDATED_MODELS,
  VerifyRequestSchema,
  isValidModelId,
  type ReviewResponse,
} from "../src/contract/index.js";
import { improveStory, verifyImprovement } from "../src/chain/index.js";
import { isRestrictedModel } from "../src/gate/index.js";
import * as entryPoint from "../src/index.js";
import type { IcaChatRequest, IcaChatResult } from "../src/ica/index.js";
import { SYSTEM_PROMPT, reviewStory, type ChatClient } from "../src/review/index.js";
import {
  deps,
  fakeClient,
  improveInput,
  improveOutput,
  originalRequest,
  verifyInput,
  verifyOutput,
} from "./chain-fixtures.js";

const DEFAULT_MODEL = "claude-sonnet-5-5";
const CHOSEN_MODEL = "gpt-6.1-terra";

const reviewRequest = {
  title: "Transfer between own accounts",
  story: "As a customer, I want to transfer money between my accounts, so that I can manage my funds.",
  acceptanceCriteria: [
    { id: "AC-1", text: "The transfer amount must be greater than 0 and at most the available balance." },
    { id: "AC-2", text: "The transfer must be fast." },
  ],
  language: "en",
  dataAuthorization: { classification: "synthetic" },
};

const source = { kind: "acceptance_criterion", id: "AC-1" };
const gap = { sourceRef: { kind: "acceptance_criterion", id: "AC-2" }, reason: "Not measurable." };

const testCase = {
  id: "TC-001",
  title: "Transfer the minimum valid amount",
  sourceRefs: [source],
  technique: "boundary_value_analysis",
  techniqueRationale: "AC-1 defines a numeric lower bound for the amount.",
  type: "boundary",
  priority: "high",
  preconditions: ["The customer has two accounts and a balance of 100."],
  testData: ["amount = 0.01"],
  steps: ["Open the transfer form", "Enter amount 0.01", "Confirm the transfer"],
  expectedResult: "The transfer is accepted.",
  missingInformation: [],
  assumptionIds: [],
};

const casesOutput = {
  assessment: "needs_changes",
  findings: [],
  questions: [],
  assumptions: [],
  testCases: [testCase],
  coverageGaps: [gap],
};

const analysisOutput = {
  assessment: "needs_changes",
  findings: [
    {
      id: "F-001",
      severity: "major",
      category: "untestable",
      sourceRef: { kind: "acceptance_criterion", id: "AC-2" },
      quote: "must be fast",
      explanation: "Fast is not measurable.",
    },
  ],
  questions: [{ id: "Q-001", text: "How fast must the transfer be?", sourceRef: { kind: "acceptance_criterion", id: "AC-2" } }],
  assumptions: [],
  coverageGaps: [gap],
};

/** Answers like ICA: it reports no model name of its own, so `meta.model` can only come from the agent. */
function recordingClient(reply: unknown) {
  const calls: IcaChatRequest[] = [];
  const client: ChatClient = {
    async chat(call): Promise<IcaChatResult> {
      const { signal: _signal, ...recordable } = call;
      calls.push(structuredClone(recordable));
      return { content: JSON.stringify(reply), model: undefined, finishReason: "stop", usage: undefined };
    },
  };
  return { client, calls };
}

// The model choice is checked on the original single-call cases path here (one reply, one call); the two-stage design
// uses the same request model and is covered in design-pipeline.test.ts.
const operationDeps = (client: ChatClient) => ({ ...deps(client), model: DEFAULT_MODEL, casesPipeline: "single" as const });

const completed = <T extends { status: string }>(response: T) => {
  if (response.status !== "completed") throw new Error(`expected completed, got ${JSON.stringify(response)}`);
  return response as Extract<T, { status: "completed" }>;
};

const authorized = { classification: "authorized", authorizationRef: "SEC-1" };

describe("ReviewRequestSchema model (M-03)", () => {
  it("still validates a request without a model and leaves the field absent", () => {
    const parsed = ReviewRequestSchema.safeParse(reviewRequest);
    expect(parsed.success).toBe(true);
    expect(parsed.success && "model" in parsed.data).toBe(false);
  });

  it.each(["gpt-6.1-terra", "claude-sonnet-5-5", "rits/zai-org/glm-5-3", "a:b_c.d-e/f", "x", "m".repeat(100)])(
    "accepts the model %s",
    (model) => {
      const parsed = ReviewRequestSchema.safeParse({ ...reviewRequest, model });
      expect(parsed.success && parsed.data.model).toBe(model);
    },
  );

  it("trims the model", () => {
    const parsed = ReviewRequestSchema.safeParse({ ...reviewRequest, model: "  gpt-6.1-terra\n" });
    expect(parsed.success && parsed.data.model).toBe("gpt-6.1-terra");
  });

  it.each([
    ["empty", ""],
    ["blank", "   "],
    ["too long", "m".repeat(101)],
    ["with a space", "gpt 6"],
    ["with angle brackets", "<b>gpt</b>"],
    ["with a quote", 'gpt"6'],
    ["with a semicolon", "gpt;rm"],
    ["with a non-ASCII letter", "gpté"],
    ["with a newline inside", "gpt\n6"],
    ["not a string", 6],
    ["null", null],
  ])("rejects a model that is %s", (_name, model) => {
    expect(ReviewRequestSchema.safeParse({ ...reviewRequest, model }).success).toBe(false);
  });

  it("is carried by the chain requests through their original request", () => {
    const original = { ...originalRequest, model: CHOSEN_MODEL };
    const improve = ImproveRequestSchema.safeParse({ ...improveInput, original });
    const verify = VerifyRequestSchema.safeParse({ ...verifyInput, original });
    expect(improve.success && improve.data.original.model).toBe(CHOSEN_MODEL);
    expect(verify.success && verify.data.original.model).toBe(CHOSEN_MODEL);
    expect(ImproveRequestSchema.safeParse({ ...improveInput, original: { ...original, model: "a b" } }).success).toBe(false);
    expect(ImproveRequestSchema.safeParse(improveInput).success).toBe(true);
    expect(VerifyRequestSchema.safeParse(verifyInput).success).toBe(true);
  });
});

describe("model constants", () => {
  it("lists the two models of the phase 2 evaluation as validated", () => {
    expect([...VALIDATED_MODELS]).toEqual(["gpt-6.1-terra", "claude-sonnet-5-5"]);
  });

  it("flags the restricted prefix regardless of case", () => {
    expect(isRestrictedModel("rits/zai-org/glm-5-3")).toBe(true);
    expect(isRestrictedModel("RITS/x")).toBe(true);
    expect(isRestrictedModel("gpt-6.1-terra")).toBe(false);
    expect(isRestrictedModel("not-rits/x")).toBe(false);
  });

  it("validates a model id with the same rule as the request", () => {
    expect(isValidModelId("gpt-6.1-terra")).toBe(true);
    expect(isValidModelId("gpt 6")).toBe(false);
    expect(isValidModelId("")).toBe(false);
    expect(isValidModelId("m".repeat(101))).toBe(false);
  });

  it("are exported by the library entry point", () => {
    expect(entryPoint.VALIDATED_MODELS).toEqual(VALIDATED_MODELS);
    expect(entryPoint.isRestrictedModel).toBeTypeOf("function");
    expect(entryPoint.isValidModelId).toBeTypeOf("function");
  });
});

describe("request model in the review (M-04, AC-M1)", () => {
  it.each([
    ["full", {}, casesOutput],
    ["analysis", { mode: "analysis" }, analysisOutput],
    ["cases", { mode: "cases", casesInput: { closed: true } }, casesOutput],
  ])("uses the request model for the call and for meta.model in %s mode", async (_name, extra, output) => {
    const { client, calls } = recordingClient(output);
    const response = completed(
      await reviewStory({ ...reviewRequest, ...extra, model: CHOSEN_MODEL }, operationDeps(client)),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.model).toBe(CHOSEN_MODEL);
    expect(response.meta.model).toBe(CHOSEN_MODEL);
  });

  it.each([
    ["full", {}, casesOutput],
    ["analysis", { mode: "analysis" }, analysisOutput],
    ["cases", { mode: "cases", casesInput: { closed: true } }, casesOutput],
  ])("uses the configured model when the request has none in %s mode (AC-M1)", async (_name, extra, output) => {
    const { client, calls } = recordingClient(output);
    const response = completed(await reviewStory({ ...reviewRequest, ...extra }, operationDeps(client)));
    expect(calls[0]!.model).toBe(DEFAULT_MODEL);
    expect(response.meta.model).toBe(DEFAULT_MODEL);
  });

  it("keeps not sending a temperature", async () => {
    const { client, calls } = recordingClient(casesOutput);
    await reviewStory({ ...reviewRequest, model: CHOSEN_MODEL }, operationDeps(client));
    expect(calls[0]).not.toHaveProperty("temperature");
  });

  it("repairs on the same request model", async () => {
    const { client, calls } = fakeClient(["not json", JSON.stringify(casesOutput)]);
    const response = completed(await reviewStory({ ...reviewRequest, model: CHOSEN_MODEL }, operationDeps(client)));
    expect(calls.map((call) => call.model)).toEqual([CHOSEN_MODEL, CHOSEN_MODEL]);
    expect(response.meta.attempts).toBe(2);
  });
});

describe("request model in improve and verify (M-04)", () => {
  it("improve uses original.model, and the configured model without it", async () => {
    const chosen = recordingClient(improveOutput);
    const response = completed(
      await improveStory({ ...improveInput, original: { ...originalRequest, model: CHOSEN_MODEL } }, operationDeps(chosen.client)),
    );
    expect(chosen.calls[0]!.model).toBe(CHOSEN_MODEL);
    expect(response.meta.model).toBe(CHOSEN_MODEL);

    const fallback = recordingClient(improveOutput);
    const other = completed(await improveStory(improveInput, operationDeps(fallback.client)));
    expect(fallback.calls[0]!.model).toBe(DEFAULT_MODEL);
    expect(other.meta.model).toBe(DEFAULT_MODEL);
  });

  it("verify uses original.model, and the configured model without it", async () => {
    const chosen = recordingClient(verifyOutput);
    const response = completed(
      await verifyImprovement({ ...verifyInput, original: { ...originalRequest, model: CHOSEN_MODEL } }, operationDeps(chosen.client)),
    );
    expect(chosen.calls[0]!.model).toBe(CHOSEN_MODEL);
    expect(response.meta.model).toBe(CHOSEN_MODEL);

    const fallback = recordingClient(verifyOutput);
    const other = completed(await verifyImprovement(verifyInput, operationDeps(fallback.client)));
    expect(fallback.calls[0]!.model).toBe(DEFAULT_MODEL);
    expect(other.meta.model).toBe(DEFAULT_MODEL);
  });
});

describe("the gate applies to the model actually used (M-04, AC-M3 agent side)", () => {
  const restricted = "rits/zai-org/glm-5-3";

  it("blocks a restricted request model before any ICA call, in every operation", async () => {
    const original = { ...originalRequest, model: restricted };
    const review = recordingClient(casesOutput);
    const improve = recordingClient(improveOutput);
    const verify = recordingClient(verifyOutput);

    const responses = [
      await reviewStory({ ...reviewRequest, model: restricted }, operationDeps(review.client)),
      await improveStory({ ...improveInput, original }, operationDeps(improve.client)),
      await verifyImprovement({ ...verifyInput, original }, operationDeps(verify.client)),
    ];
    for (const response of responses) {
      expect(response).toMatchObject({ status: "blocked", reason: "model_not_permitted" });
    }
    expect(review.calls.length + improve.calls.length + verify.calls.length).toBe(0);
  });

  it("blocks a restricted request model even when the configured model is fine", async () => {
    const { client, calls } = recordingClient(casesOutput);
    const response: ReviewResponse = await reviewStory(
      { ...reviewRequest, model: restricted },
      { ...operationDeps(client), model: CHOSEN_MODEL },
    );
    expect(response).toMatchObject({ status: "blocked", reason: "model_not_permitted" });
    expect(calls).toHaveLength(0);
  });

  it("lets a request model replace a restricted configured model", async () => {
    const { client, calls } = recordingClient(casesOutput);
    const response = await reviewStory(
      { ...reviewRequest, model: CHOSEN_MODEL },
      { ...operationDeps(client), model: restricted },
    );
    expect(response.status).toBe("completed");
    expect(calls[0]!.model).toBe(CHOSEN_MODEL);
  });

  it("checks the authorized-data list against the request model, not the configured one", async () => {
    const policy = { ...operationDeps(recordingClient(casesOutput).client), authorizedModels: [DEFAULT_MODEL] };

    const blocked = recordingClient(casesOutput);
    const notApproved = await reviewStory(
      { ...reviewRequest, dataAuthorization: authorized, model: CHOSEN_MODEL },
      { ...policy, client: blocked.client },
    );
    expect(notApproved).toMatchObject({ status: "blocked", reason: "model_not_permitted" });
    expect(blocked.calls).toHaveLength(0);

    const allowed = recordingClient(casesOutput);
    const approved = await reviewStory(
      { ...reviewRequest, dataAuthorization: authorized, model: DEFAULT_MODEL },
      { ...policy, model: CHOSEN_MODEL, client: allowed.client },
    );
    expect(approved.status).toBe("completed");
    expect(allowed.calls[0]!.model).toBe(DEFAULT_MODEL);
  });

  it("applies the authorized-data list to the request model in improve and verify", async () => {
    const original = { ...originalRequest, dataAuthorization: authorized, model: CHOSEN_MODEL };
    const policy = { authorizedModels: [DEFAULT_MODEL] };
    const improve = recordingClient(improveOutput);
    const verify = recordingClient(verifyOutput);
    expect(
      await improveStory({ ...improveInput, original }, { ...operationDeps(improve.client), ...policy }),
    ).toMatchObject({ status: "blocked", reason: "model_not_permitted" });
    expect(
      await verifyImprovement({ ...verifyInput, original }, { ...operationDeps(verify.client), ...policy }),
    ).toMatchObject({ status: "blocked", reason: "model_not_permitted" });
    expect(improve.calls.length + verify.calls.length).toBe(0);
  });
});

describe("the model never changes the prompts (M-04)", () => {
  const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

  it("keeps the full system prompt byte for byte", () => {
    expect(sha256(SYSTEM_PROMPT)).toBe("4f717af06c41829658596de8f8fb18738d072239e428f63a1475a5547f673fa4");
  });

  it("sends the same messages with and without a request model", async () => {
    const plain = recordingClient(casesOutput);
    const chosen = recordingClient(casesOutput);
    await reviewStory(reviewRequest, operationDeps(plain.client));
    await reviewStory({ ...reviewRequest, model: CHOSEN_MODEL }, operationDeps(chosen.client));
    expect(chosen.calls[0]!.messages).toEqual(plain.calls[0]!.messages);
    expect(JSON.stringify(chosen.calls[0]!.messages)).not.toContain(CHOSEN_MODEL);

    const plainImprove = recordingClient(improveOutput);
    const chosenImprove = recordingClient(improveOutput);
    await improveStory(improveInput, operationDeps(plainImprove.client));
    await improveStory(
      { ...improveInput, original: { ...originalRequest, model: CHOSEN_MODEL } },
      operationDeps(chosenImprove.client),
    );
    expect(chosenImprove.calls[0]!.messages).toEqual(plainImprove.calls[0]!.messages);
  });

  it("keeps the run tag working with a request model", async () => {
    const { client, calls } = recordingClient(casesOutput);
    await reviewStory({ ...reviewRequest, model: CHOSEN_MODEL }, { ...operationDeps(client), runTag: "run-7" });
    expect(calls[0]!.messages[1]!.content).toContain("Evaluation run tag: run-7.");
    expect(calls[0]!.model).toBe(CHOSEN_MODEL);
  });
});
