import { afterEach, describe, expect, it } from "vitest";
import { IcaError, type ChatClient, type IcaChatRequest, type IcaChatResult, type ReviewResponse } from "@hackaton/qa-agent";
import { createAgentReview } from "../src/agentReview.js";
import { sanitizeFailure } from "../src/contractFailure.js";
import { parseCreateRun } from "../src/runs/runRequest.js";
import { buildTestApp, jsonHeaders, validRequest, type TestApp } from "./helpers.js";

/**
 * The cases mode runs two stages (K-05, K-06), so one request makes several model calls. These tests drive the REAL
 * agent through the REAL route with a scripted fake ICA: stage 1 (coverage items), then stage 2 (one case per item).
 */

const open: TestApp[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map(({ app }) => app.close()));
});

const casesBody = { ...validRequest, mode: "cases", casesInput: { closed: true } };

const story = { kind: "story" } as const;
const ac1 = { kind: "acceptance_criterion", id: "AC-1" } as const;

const mainFlow = { id: "CI-001", sourceRefs: [story, ac1], technique: "acceptance_criteria_based", kind: "main_flow", description: "A customer transfers a valid amount", risk: "high" };
// The criterion states a numeric limit ("greater than 0"): the story's signals ask for partitions as well as boundaries.
const invalidClass = { id: "CI-002", sourceRefs: [ac1], technique: "equivalence_partitioning", kind: "partition", description: "Invalid class: an amount of zero or less", risk: "medium" };
const validClass = { id: "CI-003", sourceRefs: [ac1], technique: "equivalence_partitioning", kind: "partition", description: "Valid class: an amount above zero", risk: "medium" };
const atLimit = { id: "CI-004", sourceRefs: [ac1], technique: "boundary_value_analysis", kind: "boundary", description: "An amount of 0 is rejected", risk: "medium", group: "minimum amount" };
const aboveLimit = { id: "CI-005", sourceRefs: [ac1], technique: "boundary_value_analysis", kind: "boundary", description: "An amount of 0.01 is accepted", risk: "medium", group: "minimum amount" };
const COMPLETE_ITEMS = [mainFlow, invalidClass, validClass, atLimit, aboveLimit];

const analysisReply = (items: readonly object[]): string => JSON.stringify({ coverageItems: items, coverageGaps: [], assumptions: [] });

interface PromptItem {
  readonly id: string;
  readonly sourceRefs: readonly object[];
  readonly technique: string;
  readonly kind: string;
  readonly description: string;
}

/** The items stage 2 was given, read back from its prompt: what a real model would read. */
function itemsInPrompt(call: IcaChatRequest): PromptItem[] {
  const text = call.messages[1]!.content;
  const json = text.slice(text.indexOf("<story_input>") + "<story_input>".length, text.indexOf("</story_input>"));
  return (JSON.parse(json) as { coverageItems: PromptItem[] }).coverageItems;
}

const designReply = (call: IcaChatRequest): string =>
  JSON.stringify({
    assessment: "ready",
    assumptions: [],
    testCases: itemsInPrompt(call).map((entry) => ({
      id: `TC-${entry.id.slice(3)}`,
      title: entry.description,
      sourceRefs: entry.sourceRefs,
      technique: entry.technique,
      techniqueRationale: `Fits the item: ${entry.kind}`,
      type: entry.kind === "boundary" ? "boundary" : "positive",
      priority: "medium",
      preconditions: [],
      testData: [],
      steps: ["Open the transfer form", "Enter the amount", "Confirm"],
      expectedResult: "The system answers as the criterion says",
      missingInformation: [],
      assumptionIds: [],
      coverageItemId: entry.id,
    })),
  });

const isAnalysis = (call: IcaChatRequest): boolean => call.messages[0]!.content.includes("TEST ANALYSIS");

type Handler = (call: IcaChatRequest, index: number) => string | Error;

function scriptedClient(handler: Handler) {
  const calls: IcaChatRequest[] = [];
  const client: ChatClient = {
    async chat(call): Promise<IcaChatResult> {
      const { signal: _signal, ...recordable } = call;
      calls.push(structuredClone(recordable));
      const reply = handler(call, calls.length - 1);
      if (reply instanceof Error) throw reply;
      return { content: reply, model: "fake-model", finishReason: "stop", usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 } };
    },
  };
  return { client, calls };
}

/** A server around the real agent. `captured` holds what the agent returned, to compare with what the route sent. */
async function serverWith(handler: Handler, model = "fake-model") {
  const { client, calls } = scriptedClient(handler);
  const agent = createAgentReview({ client, model, authorizedModels: [], maxTokens: 4000 });
  const captured: { response: ReviewResponse | undefined } = { response: undefined };
  const testApp = await buildTestApp({
    review: async (input, options) => {
      captured.response = await agent(input, options);
      return captured.response;
    },
    config: { model, selectableModels: [model] },
  });
  open.push(testApp);
  const send = async (body: unknown = casesBody) => testApp.app.inject({ method: "POST", url: "/api/review", headers: jsonHeaders, payload: JSON.stringify(body) });
  return { send, calls, captured };
}

const happy: Handler = (call) => (isAnalysis(call) ? analysisReply(COMPLETE_ITEMS) : designReply(call));

describe("POST /api/review, mode cases: the two stages reach the browser untouched (K-11)", () => {
  it("makes the stage 1 call and then the stage 2 call, and answers what the agent produced, byte for byte", async () => {
    const { send, calls, captured } = await serverWith(happy);
    const reply = await send();

    expect(reply.statusCode).toBe(200);
    expect(calls.map(isAnalysis)).toEqual([true, false]);
    expect(JSON.parse(reply.body)).toEqual(captured.response);
  });

  it("keeps the 0.6.0 fields: coverageItems, coverage, knowledgeModules, knowledgeVersion and the case fields", async () => {
    const { send } = await serverWith(happy);
    const body = JSON.parse((await send()).body) as Extract<ReviewResponse, { status: "completed" }>;

    expect(body.status).toBe("completed");
    expect(body.testCases).toHaveLength(5);
    expect(body.meta.coverageItems?.map((entry) => entry.id)).toEqual(["CI-001", "CI-002", "CI-003", "CI-004", "CI-005"]);
    expect(body.meta.coverage).toEqual({ items: 5, covered: 5, mainFlowCovered: true, status: "complete" });
    // The two stages are two calls and no repair (`attempts` counts calls, `repairs` only the ones that fixed a reply).
    expect(body.meta.attempts).toBe(2);
    expect(body.meta.repairs).toBe(0);
    expect(body.meta.knowledgeVersion).toEqual(expect.any(String));
    expect(body.meta.knowledgeModules?.length).toBeGreaterThan(0);
    expect(body.meta.sampling).toEqual({ temperature: 0.2 });
    expect(body.testCases.map((testCase) => [testCase.coverageItemId, testCase.riskLevel])).toEqual([
      ["CI-001", "high"],
      ["CI-002", "medium"],
      ["CI-003", "medium"],
      ["CI-004", "medium"],
      ["CI-005", "medium"],
    ]);
  });

  it("sends the temperature on both stages and adds up the usage of every call", async () => {
    const { send, calls } = await serverWith(happy);
    const body = JSON.parse((await send()).body) as Extract<ReviewResponse, { status: "completed" }>;

    expect(calls.map((call) => call.temperature)).toEqual([0.2, 0.2]);
    expect(body.meta.usage?.totalTokens).toBe(300);
    expect(body.meta.attempts).toBe(2);
  });

  it("answers a partial result as a normal 200 with its failedChecks, never as an error", async () => {
    // Stage 1 never produces the main flow: the targeted repair repeats the same items, so the check stays failed.
    const { send, calls, captured } = await serverWith((call) => (isAnalysis(call) ? analysisReply([aboveLimit, atLimit]) : designReply(call)));
    const reply = await send();
    const body = JSON.parse(reply.body) as Extract<ReviewResponse, { status: "completed" }>;

    expect(reply.statusCode).toBe(200);
    expect(calls.map(isAnalysis)).toEqual([true, true, false]);
    expect(body.status).toBe("completed");
    expect(body.meta.coverage?.status).toBe("partial");
    expect(body.meta.coverage?.mainFlowCovered).toBe(false);
    expect(body.meta.coverage?.failedChecks?.some((check) => check.startsWith("main_flow_missing:"))).toBe(true);
    // The targeted repair that did not help still counts as a repair, and the route sends the number untouched.
    expect(body.meta.repairs).toBe(1);
    expect(body).toEqual(captured.response);
  });

  it("passes meta.sampling.temperatureRejected when ICA refuses the parameter (the call is repeated without it)", async () => {
    // A model name of its own: the agent remembers per process which models refuse the temperature.
    const model = "model-that-refuses-temperature";
    const { send, calls } = await serverWith((call) => {
      if (call.temperature !== undefined) return new IcaError("ica_bad_request", "ICA rejected the request: temperature is not supported", false, 400);
      return isAnalysis(call) ? analysisReply(COMPLETE_ITEMS) : designReply(call);
    }, model);
    const body = JSON.parse((await send()).body) as Extract<ReviewResponse, { status: "completed" }>;

    expect(body.status).toBe("completed");
    expect(body.meta.sampling?.temperatureRejected).toBe(true);
    expect(calls[0]?.temperature).toBe(0.2);
    expect(calls.slice(1).every((call) => call.temperature === undefined)).toBe(true);
  });
});

describe("POST /api/review: credential-like text is not limited (product decision: test data)", () => {
  const text = 'Usuario vacío: "Epic sadface: Username is required". Contraseña: secret_sauce. password: hunter2. Bearer abc.def.ghi.0123456789.abcdef. sk-ZQ7SENTINEL8841abcdef0123';

  it("answers 200 and gives the model the text of the story, the context and an answer, intact, in both stages", async () => {
    const { send, calls, captured } = await serverWith(happy);
    const reply = await send({
      ...casesBody,
      story: `${validRequest.story} ${text}`,
      context: text,
      casesInput: { closed: true, questions: [{ id: "Q-001", text: "Which message?", state: "answered", answer: text }] },
    });

    expect(reply.statusCode).toBe(200);
    expect(JSON.parse(reply.body)).toMatchObject({ status: "completed" });
    expect(captured.response?.status).toBe("completed");
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      const sent = call.messages.map((message) => message.content).join("\n");
      for (const piece of ["Epic sadface: Username is required", "secret_sauce", "password: hunter2", "Bearer abc.def.ghi.0123456789.abcdef", "sk-ZQ7SENTINEL8841abcdef0123"]) {
        expect(sent).toContain(piece);
      }
    }
  });

  it("never prints the request body in the access log (the log redaction is untouched)", async () => {
    const lines: string[] = [];
    const { client } = scriptedClient(happy);
    const agent = createAgentReview({ client, model: "fake-model", authorizedModels: [], maxTokens: 4000 });
    const testApp = await buildTestApp({ review: async (input, options) => agent(input, options), options: { accessLog: (entry) => lines.push(JSON.stringify(entry)) } });
    open.push(testApp);
    const reply = await testApp.app.inject({ method: "POST", url: "/api/review", headers: jsonHeaders, payload: JSON.stringify({ ...casesBody, context: text }) });
    expect(reply.statusCode).toBe(200);
    const logged = [...lines, ...testApp.logs.map((entry) => JSON.stringify(entry))].join("\n");
    expect(logged).not.toContain("secret_sauce");
    expect(logged).not.toContain("Epic sadface");
  });
});

describe("POST /api/review, mode cases: failures name the stage, in Spanish (K-12)", () => {
  const garbage = "this is not json at all, and it quotes SECRET-STORY-TEXT";

  it("a stage 1 failure after its repair names the analysis, and the model's text never reaches the browser", async () => {
    const { send, calls } = await serverWith(() => garbage);
    const reply = await send();
    const body = JSON.parse(reply.body) as Extract<ReviewResponse, { status: "failed" }>;

    expect(reply.statusCode).toBe(200);
    expect(body.status).toBe("failed");
    expect(body.error.code).toBe("invalid_model_output");
    expect(body.error.message).toContain("el análisis de pruebas (etapa 1 de 2)");
    expect(body.error.message).toContain("también tras un intento de reparación");
    expect(body.error.message).not.toContain("SECRET-STORY-TEXT");
    expect(calls).toHaveLength(2);
  });

  it("a stage 2 failure after its repair names the case design, and stage 1 ran only once", async () => {
    const { send, calls } = await serverWith((call) => (isAnalysis(call) ? analysisReply(COMPLETE_ITEMS) : garbage));
    const body = JSON.parse((await send()).body) as Extract<ReviewResponse, { status: "failed" }>;

    expect(body.status).toBe("failed");
    expect(body.error.message).toContain("el diseño de los casos (etapa 2 de 2)");
    expect(body.error.message).not.toContain("SECRET-STORY-TEXT");
    expect(calls.map(isAnalysis)).toEqual([true, false, false]);
  });

  it("an ICA failure inside a stage keeps its own code and its usual message", async () => {
    const { send } = await serverWith(() => new IcaError("timeout", "ICA did not respond within 180000 ms.", true));
    const body = JSON.parse((await send()).body) as Extract<ReviewResponse, { status: "failed" }>;

    expect(body.error).toEqual({ code: "timeout", message: "El servicio de IA no respondió a tiempo. Inténtelo de nuevo.", retryable: true });
  });
});

describe("POST /api/runs: cases of the two-stage design can be run (K-11)", () => {
  const runnableCase = {
    id: "TC-001",
    title: "A customer transfers a valid amount",
    sourceRefs: [story, ac1],
    technique: "acceptance_criteria_based",
    techniqueRationale: "Fits the item: main_flow",
    type: "positive",
    priority: "medium",
    preconditions: [],
    testData: [],
    steps: ["Open the transfer form"],
    expectedResult: "The transfer is confirmed",
    missingInformation: [],
    assumptionIds: [],
    reviewStatus: "proposed",
  };
  const body = (testCase: object) => ({ baseUrl: "https://www.saucedemo.com/", cases: [testCase], dataAuthorization: { classification: "synthetic" } });

  it("accepts the coverageItemId and the riskLevel a case carries", () => {
    const parsed = parseCreateRun(body({ ...runnableCase, coverageItemId: "CI-001", riskLevel: "high" }));
    expect(parsed.ok).toBe(true);
    expect(parsed.ok && parsed.data.cases[0]).toMatchObject({ coverageItemId: "CI-001", riskLevel: "high" });
  });

  it("still refuses a malformed coverageItemId or an unknown field, naming the field and never its value", () => {
    const badId = parseCreateRun(body({ ...runnableCase, coverageItemId: "SECRET-VALUE" }));
    expect(badId.ok).toBe(false);
    expect(JSON.stringify(badId)).not.toContain("SECRET-VALUE");
    expect(parseCreateRun(body({ ...runnableCase, somethingElse: true })).ok).toBe(false);
  });
});

describe("sanitizeFailure: the stage messages (K-12)", () => {
  const failure = (message: string, code = "invalid_model_output"): ReviewResponse =>
    ({ status: "failed", contractVersion: "0.6.0", error: { code, message, retryable: false } }) as ReviewResponse;
  const messageOf = (response: ReviewResponse): string => (response.status === "failed" ? response.error.message : "");

  it("lists the broken rules of a stage, cut and as plain text", () => {
    const text = messageOf(sanitizeFailure(failure("The test analysis (stage 1) failed. The model output did not meet the contract after 2 attempts: coverageItems.0.id: Invalid | coverageItems.1.kind: Invalid option")));
    expect(text).toBe(
      "No se pudo completar el análisis de pruebas (etapa 1 de 2): el modelo devolvió una respuesta que no cumple el contrato, también tras un intento de reparación. Reglas incumplidas: coverageItems.0.id: Invalid | coverageItems.1.kind: Invalid option",
    );
  });

  it("asks to try again when there are no rules to list", () => {
    expect(messageOf(sanitizeFailure(failure("The test design (stage 2) failed. The model replied with nothing.")))).toBe(
      "No se pudo completar el diseño de los casos (etapa 2 de 2): el modelo devolvió una respuesta que no cumple el contrato, también tras un intento de reparación. Inténtelo de nuevo.",
    );
  });

  it("restates the output token limit with the stage that hit it", () => {
    const text = messageOf(sanitizeFailure(failure("The test design (stage 2) failed. The reply was cut off at 4000 tokens; raise QA_AGENT_MAX_TOKENS.")));
    expect(text).toContain("durante el diseño de los casos (etapa 2 de 2)");
    expect(text).toContain("QA_AGENT_MAX_TOKENS");
  });

  it("does not take a stage from text in the middle of the message, nor for another code", () => {
    const spoof = messageOf(sanitizeFailure(failure("Something broke. The test analysis (stage 1) failed. after 2 attempts: a | b")));
    expect(spoof).not.toContain("etapa");
    expect(spoof).toBe("El modelo devolvió una respuesta que no cumple el contrato, también tras un intento de reparación. Reglas incumplidas: a | b");
    expect(messageOf(sanitizeFailure(failure("The test analysis (stage 1) failed. x", "timeout")))).toBe("El servicio de IA no respondió a tiempo. Inténtelo de nuevo.");
  });

  it("leaves a message without a stage as before", () => {
    expect(messageOf(sanitizeFailure(failure("The model output did not meet the contract after 2 attempts: a | b")))).toBe(
      "El modelo devolvió una respuesta que no cumple el contrato, también tras un intento de reparación. Reglas incumplidas: a | b",
    );
  });
});
