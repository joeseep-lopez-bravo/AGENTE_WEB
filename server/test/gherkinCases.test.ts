import { afterEach, describe, expect, it } from "vitest";
import { type ChatClient, type IcaChatRequest, type IcaChatResult, type ReviewResponse, renderFeature } from "@hackaton/qa-agent";
import { createAgentReview } from "../src/agentReview.js";
import { parseCreateRun } from "../src/runs/runRequest.js";
import { buildTestApp, jsonHeaders, validRequest, type TestApp } from "./helpers.js";

/**
 * Gherkin cases (G-01 to G-15, part A): the route accepts and validates `gherkin`, passes it through to the REAL agent and
 * answers what the agent produced. Stage 2 returns Gherkin lists from a scripted fake ICA.
 */

const open: TestApp[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map(({ app }) => app.close()));
});

const CONTEXT = "La cuenta de prueba es ana@example.com con la clave Secret-42.";
const gherkinBody = { ...validRequest, mode: "cases", casesInput: { closed: true }, context: CONTEXT, gherkin: true };

const story = { kind: "story" } as const;
const ac1 = { kind: "acceptance_criterion", id: "AC-1" } as const;
const mainFlow = { id: "CI-001", sourceRefs: [story, ac1], technique: "acceptance_criteria_based", kind: "main_flow", description: "Un cliente transfiere un monto válido", risk: "high" };
const invalidClass = { id: "CI-002", sourceRefs: [ac1], technique: "equivalence_partitioning", kind: "partition", description: "Clase inválida: un monto de cero o menos", risk: "medium" };
const validClass = { id: "CI-003", sourceRefs: [ac1], technique: "equivalence_partitioning", kind: "partition", description: "Clase válida: un monto mayor que cero", risk: "medium" };
const atLimit = { id: "CI-004", sourceRefs: [ac1], technique: "boundary_value_analysis", kind: "boundary", description: "Un monto de 0 se rechaza", risk: "medium", group: "monto mínimo" };
const aboveLimit = { id: "CI-005", sourceRefs: [ac1], technique: "boundary_value_analysis", kind: "boundary", description: "Un monto de 0.01 se acepta", risk: "medium", group: "monto mínimo" };
const ITEMS = [mainFlow, invalidClass, validClass, atLimit, aboveLimit];

interface PromptItem {
  readonly id: string;
  readonly sourceRefs: readonly object[];
  readonly technique: string;
  readonly kind: string;
  readonly description: string;
}

function itemsInPrompt(call: IcaChatRequest): PromptItem[] {
  const text = call.messages[1]!.content;
  const json = text.slice(text.indexOf("<story_input>") + "<story_input>".length, text.indexOf("</story_input>"));
  return (JSON.parse(json) as { coverageItems: PromptItem[] }).coverageItems;
}

type Lists = { given: string[]; when: string[]; then: string[]; examples?: { columns: string[]; rows: string[][] } };
const PLAIN: Lists = { given: ["un cliente con dos cuentas"], when: ["el cliente transfiere un monto"], then: ["la transferencia queda confirmada"] };
const OUTLINE: Lists = {
  given: ["el formulario de transferencia está abierto"],
  when: ["el cliente inicia sesión con <usuario> y <clave>"],
  then: ["se muestra la cuenta de <usuario>"],
  examples: { columns: ["usuario", "clave"], rows: [["ana@example.com", "Secret-42"], ["otro@inventado.com", "Secret-42"]] },
};

/** A Gherkin case as a model writes it in Gherkin mode: the lists and none of the fields they replace. */
const gherkinCase = (entry: PromptItem, lists: Lists) => ({
  id: `TC-${entry.id.slice(3)}`,
  title: entry.description,
  sourceRefs: entry.sourceRefs,
  technique: entry.technique,
  techniqueRationale: `Encaja con el elemento: ${entry.kind}`,
  type: entry.kind === "boundary" ? "boundary" : "positive",
  priority: "medium",
  missingInformation: [],
  assumptionIds: [],
  coverageItemId: entry.id,
  gherkin: lists,
});

const isAnalysis = (call: IcaChatRequest): boolean => call.messages[0]!.content.includes("TEST ANALYSIS");
const isTargeted = (call: IcaChatRequest): boolean => call.messages[call.messages.length - 1]!.content.startsWith("Your previous reply is accepted except");
const analysisReply = JSON.stringify({ coverageItems: ITEMS, coverageGaps: [], assumptions: [] });
const designReply = (call: IcaChatRequest, lists: (position: number) => Lists): string =>
  JSON.stringify({ assessment: "ready", assumptions: [], testCases: itemsInPrompt(call).map((entry, position) => gherkinCase(entry, lists(position))) });

type Handler = (call: IcaChatRequest) => string;

function scriptedClient(handler: Handler) {
  const calls: IcaChatRequest[] = [];
  const client: ChatClient = {
    async chat(call): Promise<IcaChatResult> {
      const { signal: _signal, ...recordable } = call;
      calls.push(structuredClone(recordable));
      return { content: handler(call), model: "fake-model", finishReason: "stop", usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 } };
    },
  };
  return { client, calls };
}

async function serverWith(handler: Handler) {
  const { client, calls } = scriptedClient(handler);
  const agent = createAgentReview({ client, model: "fake-model", authorizedModels: [], maxTokens: 4000 });
  const captured: { response: ReviewResponse | undefined } = { response: undefined };
  const testApp = await buildTestApp({
    review: async (input, options) => {
      captured.response = await agent(input, options);
      return captured.response;
    },
    config: { model: "fake-model", selectableModels: ["fake-model"] },
  });
  open.push(testApp);
  const send = async (body: unknown) => testApp.app.inject({ method: "POST", url: "/api/review", headers: jsonHeaders, payload: JSON.stringify(body) });
  return { send, calls, captured };
}

type Completed = Extract<ReviewResponse, { status: "completed" }>;
const happy: Handler = (call) => (isAnalysis(call) ? analysisReply : designReply(call, (position) => (position === 0 ? OUTLINE : PLAIN)));

describe("POST /api/review, mode cases with gherkin: true", () => {
  it("accepts the flag, runs the two stages and answers the Gherkin cases the agent produced, byte for byte", async () => {
    const { send, calls, captured } = await serverWith(happy);
    const reply = await send(gherkinBody);
    expect(reply.statusCode).toBe(200);
    expect(JSON.parse(reply.body)).toEqual(captured.response);
    const body = JSON.parse(reply.body) as Completed;
    expect(calls.map(isAnalysis)).toEqual([true, false]);
    expect(body.meta.gherkin).toBe(true);
    expect(body.meta.coverage?.status).toBe("complete");
    expect(body.testCases).toHaveLength(5);
    expect(body.testCases.every((testCase) => testCase.gherkin !== undefined)).toBe(true);
  });

  it("derives the usual fields, keeps the verbatim cell, empties the invented one and says so", async () => {
    const { send } = await serverWith(happy);
    const body = JSON.parse((await send(gherkinBody)).body) as Completed;
    const [outline, plain] = body.testCases;
    expect(outline!.gherkin!.examples).toEqual({ columns: ["usuario", "clave"], rows: [["ana@example.com", "Secret-42"], ["", "Secret-42"]] });
    expect(outline!.steps).toEqual(["el cliente inicia sesión con {{usuario}} y {{clave}}"]);
    expect(outline!.expectedResult).toBe("se muestra la cuenta de {{usuario}}.");
    expect(outline!.testData).toEqual(["usuario: ana@example.com", "clave: Secret-42"]);
    expect(outline!.missingInformation).toEqual(["Faltan datos en la tabla de ejemplos: usuario."]);
    expect(plain!.steps).toEqual(["el cliente transfiere un monto"]);
    expect(plain!.testData).toEqual([]);
    expect(JSON.stringify(body)).not.toContain("inventado.com");
  });

  it("sends the addendum to the design stage only, and nothing of the Gherkin in the data of either call", async () => {
    const { send, calls } = await serverWith(happy);
    await send(gherkinBody);
    expect(calls[0]!.messages[0]!.content).not.toContain("Gherkin");
    expect(calls[1]!.messages[0]!.content).toContain("## Gherkin mode");
    for (const call of calls) expect(call.messages[1]!.content).not.toMatch(/gherkin/i);
  });

  it("ends partial, as a normal 200, with the code of the list that stayed wrong, after exactly one targeted repair", async () => {
    const noThen: Lists = { given: [], when: ["el cliente transfiere"], then: [] };
    const { send, calls } = await serverWith((call) => (isAnalysis(call) ? analysisReply : designReply(call, (position) => (position === 1 ? noThen : PLAIN))));
    const reply = await send(gherkinBody);
    const body = JSON.parse(reply.body) as Completed;
    expect(reply.statusCode).toBe(200);
    expect(calls.filter(isTargeted)).toHaveLength(1);
    expect(body.meta.coverage?.status).toBe("partial");
    expect(body.meta.coverage?.failedChecks?.some((line) => line.startsWith("gherkin_missing_then:"))).toBe(true);
    expect(body.testCases[1]!.expectedResult).toBeNull();
  });

  it("the Gherkin of the answer renders to a .feature with the shared renderer (the web and the server use one)", async () => {
    const { send } = await serverWith(happy);
    const body = JSON.parse((await send(gherkinBody)).body) as Completed;
    const text = renderFeature(body.testCases, { language: "es", storyTitle: validRequest.title, story: validRequest.story, includeData: true });
    expect(text.startsWith("# language: es\n")).toBe(true);
    expect(text).toContain("Esquema del escenario:");
    expect(text).toContain("| ana@example.com |");
  });
});

describe("POST /api/review without the flag, or with it off", () => {
  it.each([
    ["no gherkin field", {}],
    ["gherkin: false", { gherkin: false }],
  ])("%s: no addendum, no Gherkin in the answer", async (_name, patch) => {
    const { gherkin: _gherkin, ...rest } = gherkinBody;
    const plainCase = (entry: PromptItem) => {
      const { gherkin: _lists, ...fields } = gherkinCase(entry, PLAIN);
      return { ...fields, preconditions: [], testData: [], steps: ["Abrir el formulario"], expectedResult: "El sistema responde" };
    };
    const { send, calls } = await serverWith((call) => (isAnalysis(call) ? analysisReply : JSON.stringify({ assessment: "ready", assumptions: [], testCases: itemsInPrompt(call).map(plainCase) })));
    const reply = await send({ ...rest, ...patch });
    expect(reply.statusCode).toBe(200);
    expect(calls[1]!.messages[0]!.content).not.toContain("Gherkin");
    expect(reply.body).not.toMatch(/gherkin/i);
  });
});

describe("POST /api/review: the flag is validated", () => {
  it.each([
    ["a string", { gherkin: "yes" }],
    ["a number", { gherkin: 1 }],
    ["in review mode", { mode: "review", casesInput: undefined }],
  ])("answers 400 for gherkin %s, naming the field and not the value", async (_name, patch) => {
    const { send, calls } = await serverWith(happy);
    const reply = await send({ ...gherkinBody, ...patch });
    expect(reply.statusCode).toBe(400);
    expect(calls).toHaveLength(0);
    expect(reply.body).not.toContain("Secret-42");
  });

  it("still refuses an unknown field next to it", async () => {
    const { send, calls } = await serverWith(happy);
    expect((await send({ ...gherkinBody, gherkins: true })).statusCode).toBe(400);
    expect(calls).toHaveLength(0);
  });
});

describe("POST /api/runs: a Gherkin case can be run (part B reads it per row)", () => {
  const runnable = {
    id: "TC-001",
    title: "Sign in with several accounts",
    sourceRefs: [story, ac1],
    technique: "decision_table",
    techniqueRationale: "Fits the item",
    type: "positive",
    priority: "medium",
    preconditions: ["the sign-in page is open"],
    testData: [],
    steps: ["the user signs in with {{usuario}} and {{clave}}"],
    expectedResult: "the home of {{usuario}} is shown.",
    missingInformation: [],
    assumptionIds: [],
    reviewStatus: "proposed",
    gherkin: { given: ["the sign-in page is open"], when: ["the user signs in with <usuario> and <clave>"], then: ["the home of <usuario> is shown"], examples: { columns: ["usuario", "clave"], rows: [["ana", "x"]] } },
  };
  const body = (testCase: object) => ({ baseUrl: "https://www.saucedemo.com/", cases: [testCase], dataAuthorization: { classification: "synthetic" } });

  it("accepts and keeps the gherkin a case carries", () => {
    const parsed = parseCreateRun(body(runnable));
    expect(parsed.ok).toBe(true);
    expect(parsed.ok && parsed.data.cases[0]?.gherkin?.examples?.columns).toEqual(["usuario", "clave"]);
  });

  it("refuses a malformed gherkin (no When, a row of the wrong width), naming the field and never the value", () => {
    const noWhen = parseCreateRun(body({ ...runnable, gherkin: { ...runnable.gherkin, when: [] } }));
    expect(noWhen.ok).toBe(false);
    const wide = parseCreateRun(body({ ...runnable, gherkin: { ...runnable.gherkin, examples: { columns: ["usuario"], rows: [["SECRET-A", "SECRET-B"]] } } }));
    expect(wide.ok).toBe(false);
    expect(JSON.stringify(wide)).not.toContain("SECRET-A");
  });
});
