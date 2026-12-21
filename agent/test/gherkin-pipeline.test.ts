import { describe, expect, it } from "vitest";
import { CompletedResponseSchema, GherkinCaseSchema, ReviewRequestSchema, type CompletedResponse, type TestCase } from "../src/contract/index.js";
import { GHERKIN_ADDENDUM } from "../src/design/prompts.js";
import { buildClosedCasesRequest, runCasesEvaluation } from "../src/evaluation/cases-run.js";
import { reviewStory } from "../src/review/index.js";
import {
  analysisReply,
  baseDeps,
  casesRequest,
  caseFor,
  FULL_ITEMS,
  itemsInPrompt,
  kindOf,
  scriptedClient,
  seeded,
  stageOfTargeted,
  type Handler,
  type ItemSpec,
} from "./design-fixtures.js";

const CONTEXT = "The test account is ana@example.com with the password Secret-42.";
const request = (patch: Record<string, unknown> = {}) => casesRequest({ gherkin: true, context: CONTEXT, ...patch });

type Lists = { given?: string[]; when?: string[]; then?: string[]; examples?: { columns: string[]; rows: string[][] } };

const GOOD: Lists = { given: ["a registered user"], when: ["the user signs in"], then: ["the account page is shown"] };
const OUTLINE: Lists = {
  given: ["the sign-in page is open"],
  when: ["the user signs in with <email> and <password>"],
  then: ["the account of <email> is shown"],
  examples: { columns: ["email", "password"], rows: [["ana@example.com", "Secret-42"]] },
};

/** A Gherkin case as the model writes it in Gherkin mode: the lists, and none of the fields they replace. */
function gherkinCase(id: string, spec: ItemSpec, lists: Lists): Record<string, unknown> {
  const {
    preconditions: _preconditions,
    steps: _steps,
    expectedResult: _expected,
    testData: _testData,
    ...rest
  } = caseFor(id, spec);
  return { ...rest, gherkin: { given: lists.given ?? [], when: lists.when ?? [], then: lists.then ?? [], ...(lists.examples === undefined ? {} : { examples: lists.examples }) } };
}

const designWith = (call: Parameters<Handler>[0], lists: (index: number) => Lists | undefined): string =>
  JSON.stringify({
    assessment: "ready",
    assumptions: [],
    testCases: itemsInPrompt(call).flatMap((entry, index) => {
      const written = lists(index);
      return written === undefined ? [] : [gherkinCase(entry.id, entry as unknown as ItemSpec, written)];
    }),
  });

/** analysis -> design (`lists`) -> at most one targeted repair of the design (`repaired`). */
function handler(lists: (index: number) => Lists | undefined, repaired: (index: number) => Lists | undefined = lists): Handler {
  return (call) => {
    const kind = kindOf(call);
    if (kind === "analysis") return analysisReply(FULL_ITEMS);
    if (kind === "design") return designWith(call, lists);
    if (kind === "targeted" && stageOfTargeted(call) === "design") return designWith(call, repaired);
    return new Error(`Unexpected ${kind} call`);
  };
}

async function run(patch: Record<string, unknown>, handle: Handler) {
  const { client, calls } = scriptedClient(handle);
  const response = (await reviewStory(request(patch), baseDeps(client))) as CompletedResponse;
  return { response, calls };
}

const textOf = (response: CompletedResponse): string => JSON.stringify(response);

describe("Gherkin mode in the design stage (AC-G1, G-02, G-03)", () => {
  it("writes every case in Gherkin, derives the usual fields, and records it in the meta", async () => {
    const { response, calls } = await run({}, handler(() => GOOD));
    expect(response.status).toBe("completed");
    expect(CompletedResponseSchema.safeParse(response).success).toBe(true);
    expect(response.meta.gherkin).toBe(true);
    expect(response.meta.coverage?.status).toBe("complete");
    expect(response.testCases.length).toBe(FULL_ITEMS.length);
    for (const testCase of response.testCases) {
      expect(GherkinCaseSchema.safeParse(testCase.gherkin).success).toBe(true);
      expect(testCase.preconditions).toEqual(["a registered user"]);
      expect(testCase.steps).toEqual(["the user signs in"]);
      expect(testCase.expectedResult).toBe("the account page is shown.");
      expect(testCase.testData).toEqual([]);
    }
    expect(calls).toHaveLength(2);
  });

  it("only the design prompt carries the addendum; the analysis prompt, the data message and the knowledge are as before", async () => {
    const { calls } = await run({}, handler(() => GOOD));
    const [analysis, design] = calls;
    expect(design!.messages[0]!.content).toContain(GHERKIN_ADDENDUM);
    expect(analysis!.messages[0]!.content).not.toContain("Gherkin");
    for (const call of calls) expect(call.messages[1]!.content).not.toMatch(/gherkin/i);
  });

  it("the addendum is compact (under 900 tokens, at 4 characters per token)", () => {
    expect(GHERKIN_ADDENDUM.length / 4).toBeLessThan(900);
  });

  it("the box off writes none of it: no addendum, no gherkin on the cases, no meta flag", async () => {
    const { client, calls } = scriptedClient((call) => {
      const kind = kindOf(call);
      return kind === "analysis" ? analysisReply(FULL_ITEMS) : JSON.stringify({ assessment: "ready", assumptions: [], testCases: itemsInPrompt(call).map((entry) => caseFor(entry.id, entry as unknown as ItemSpec)) });
    });
    const response = (await reviewStory(casesRequest({ gherkin: false }), baseDeps(client))) as CompletedResponse;
    expect(calls[1]!.messages[0]!.content).not.toContain("Gherkin");
    expect(textOf(response)).not.toMatch(/gherkin/i);
  });

  it("an outline keeps a verbatim cell, empties an invented one, marks it missing and derives {{name}} for the executor", async () => {
    const lists: Lists = { ...OUTLINE, examples: { columns: ["email", "password"], rows: [["ana@example.com", "hunter2"], ["bob@invented.org", "Secret-42"]] } };
    const { response } = await run({}, handler((index) => (index === 0 ? lists : GOOD)));
    const first = response.testCases[0]!;
    expect(first.gherkin!.examples).toEqual({ columns: ["email", "password"], rows: [["ana@example.com", ""], ["", "Secret-42"]] });
    expect(first.steps).toEqual(["the user signs in with {{email}} and {{password}}"]);
    expect(first.expectedResult).toBe("the account of {{email}} is shown.");
    expect(first.testData).toEqual(["email: ana@example.com"]);
    expect(first.missingInformation).toEqual(["Data is missing in the examples table: email, password."]);
    // Emptying a cell is a fix by code, not a failed check.
    expect(response.meta.coverage?.status).toBe("complete");
    expect(textOf(response)).not.toContain("hunter2");
    expect(textOf(response)).not.toContain("invented.org");
  });

  it("in Spanish the missing-data note is Spanish", async () => {
    const { response } = await run({ language: "es" }, handler((index) => (index === 0 ? { ...OUTLINE, examples: { columns: ["email", "password"], rows: [["x", "y"]] } } : GOOD)));
    expect(response.testCases[0]!.missingInformation).toEqual(["Faltan datos en la tabla de ejemplos: email, password."]);
  });
});

describe("the one targeted repair of the lists (AC-G3, G-04)", () => {
  const noThen = (index: number): Lists => (index === 1 ? { given: [], when: ["the user signs in"], then: [] } : GOOD);
  const keyword = (index: number): Lists => (index === 2 ? { given: [], when: ["When the user signs in"], then: ["the account page is shown"] } : GOOD);

  it("asks once for the cases that fail, naming the rule, and keeps the rest", async () => {
    const { response, calls } = await run({}, handler(noThen, () => GOOD));
    expect(calls.filter((call) => kindOf(call) === "targeted")).toHaveLength(1);
    const repair = calls[2]!.messages[calls[2]!.messages.length - 1]!.content;
    expect(repair).toContain('at least one "then" step');
    expect(repair).toContain("CI-002");
    expect(repair).toContain('complete "gherkin" object');
    expect(response.meta.coverage?.status).toBe("complete");
    expect(response.testCases[1]!.expectedResult).toBe("the account page is shown.");
  });

  it("a second failure is partial: the code is named, the case still holds what could be kept, and there is no second repair", async () => {
    const { response, calls } = await run({}, handler(noThen));
    expect(calls.filter((call) => kindOf(call) === "targeted")).toHaveLength(1);
    expect(response.meta.coverage?.status).toBe("partial");
    expect(response.meta.coverage?.failedChecks?.some((line) => line.startsWith("gherkin_missing_then:"))).toBe(true);
    expect(response.testCases[1]!.expectedResult).toBeNull();
    expect(response.testCases[1]!.gherkin).toBeUndefined();
    expect(response.testCases[1]!.missingInformation).toEqual(["The Gherkin has no Then step."]);
  });

  it("a step that starts with a keyword is repaired, or reported as partial with its code", async () => {
    const repaired = await run({}, handler(keyword, () => GOOD));
    expect(repaired.response.meta.coverage?.status).toBe("complete");
    const stuck = await run({}, handler(keyword));
    expect(stuck.response.meta.coverage?.failedChecks?.some((line) => line.startsWith("gherkin_step_starts_with_keyword:"))).toBe(true);
  });

  it("a case with no gherkin at all is asked for again, and the model's own fields hold until then", async () => {
    const own = (call: Parameters<Handler>[0]) => JSON.stringify({ assessment: "ready", assumptions: [], testCases: itemsInPrompt(call).map((entry) => caseFor(entry.id, entry as unknown as ItemSpec)) });
    const { response } = await run({}, (call) => (kindOf(call) === "analysis" ? analysisReply(FULL_ITEMS) : kindOf(call) === "design" ? own(call) : designWith(call, () => GOOD)));
    expect(response.meta.coverage?.status).toBe("complete");
    expect(response.testCases.every((testCase) => testCase.gherkin !== undefined)).toBe(true);
    const { response: stuck } = await run({}, (call) => (kindOf(call) === "analysis" ? analysisReply(FULL_ITEMS) : own(call)));
    expect(stuck.meta.coverage?.failedChecks?.some((line) => line.startsWith("gherkin_missing:"))).toBe(true);
    expect(stuck.testCases[0]!.steps).toEqual(["Do the thing"]);
  });

  it("a parameter without a column is a failed check; a case the pipeline drops as a duplicate never fails one", async () => {
    const bad: Lists = { given: [], when: ["signs in as <user>"], then: ["the account page is shown"] };
    const { response } = await run({}, handler((index) => (index === 0 ? bad : GOOD)));
    expect(response.meta.coverage?.failedChecks?.some((line) => line.startsWith("gherkin_param_without_column:"))).toBe(true);

    const duplicate = (call: Parameters<Handler>[0]) => {
      const [first] = itemsInPrompt(call);
      const cases = itemsInPrompt(call).map((entry) => gherkinCase(entry.id, entry as unknown as ItemSpec, GOOD));
      return JSON.stringify({ assessment: "ready", assumptions: [], testCases: [...cases, { ...gherkinCase(first!.id, first as unknown as ItemSpec, { given: [], when: ["Given a keyword"], then: [] }), id: "TC-099" }] });
    };
    const { response: dropped } = await run({}, (call) => (kindOf(call) === "analysis" ? analysisReply(FULL_ITEMS) : duplicate(call)));
    expect(dropped.meta.coverage?.status).toBe("complete");
    expect(dropped.testCases.length).toBe(FULL_ITEMS.length);
  });
});

describe("the test data of the execution never reaches the model (G-08, X-27)", () => {
  it("the cases request carries no test data: values appear nowhere in the prompts, and a value of the user's own is emptied from a cell", async () => {
    const sentinel = "ZQ-USER-TYPED-VALUE-9931";
    const { response, calls } = await run({}, handler((index) => (index === 0 ? { ...OUTLINE, examples: { columns: ["email", "password"], rows: [[sentinel, sentinel]] } } : GOOD)));
    expect(JSON.stringify(calls)).not.toContain(sentinel);
    expect(textOf(response)).not.toContain(sentinel);
    expect(response.testCases[0]!.gherkin!.examples!.rows).toEqual([["", ""]]);
  });
});

describe("evaluate --mode cases --gherkin", () => {
  const story = ReviewRequestSchema.parse({ ...casesRequest(), mode: undefined, casesInput: undefined });
  const analysis = { questions: [], findings: [], assumptions: [] } as unknown as CompletedResponse;

  it("asks for Gherkin only in the cases request: the analysis request stays as it is", async () => {
    const seen: Array<Record<string, unknown>> = [];
    await runCasesEvaluation("login", { ...story, gherkin: undefined } as never, async (next) => {
      seen.push(next as unknown as Record<string, unknown>);
      return { status: "failed", contractVersion: "0.6.0", error: { code: "internal_error", message: "stop", retryable: false } };
    }, { gherkin: true });
    expect(seen).toHaveLength(1);
    expect(seen[0]!["mode"]).toBe("analysis");
    expect(seen[0]).not.toHaveProperty("gherkin");
    expect(buildClosedCasesRequest(story, analysis, { gherkin: true }).gherkin).toBe(true);
    expect(buildClosedCasesRequest(story, analysis).gherkin).toBeUndefined();
    expect(buildClosedCasesRequest(story, analysis, { gherkin: false })).not.toHaveProperty("gherkin");
  });
});

describe("a model that varies (20 seeded variations)", () => {
  const pick = <T>(random: () => number, options: readonly T[]): T => options[Math.floor(random() * options.length)]!;
  const variants: readonly Lists[] = [
    GOOD,
    OUTLINE,
    { given: [], when: ["Given a keyword"], then: ["x is shown"] },
    { given: [], when: ["the user signs in"], then: [] },
    { ...OUTLINE, examples: { columns: ["email", "password"], rows: [["invented@x.io", "nope"], ["ana@example.com"]] } },
    { given: [], when: ["signs in as <missing>"], then: ["the account page is shown"] },
    { given: [], when: ["opens"], then: ["the user clicks the button"] },
  ];

  it.each(Array.from({ length: 20 }, (_, seed) => seed + 1))("seed %i: never throws, repairs at most once, cells always come from the input, and partial is honest", async (seed) => {
    const random = seeded(seed);
    const first = FULL_ITEMS.map(() => pick(random, variants));
    const second = FULL_ITEMS.map(() => pick(random, variants));
    const { response, calls } = await run({}, handler((index) => first[index], (index) => second[index]));
    expect(response.status).toBe("completed");
    expect(calls.filter((call) => kindOf(call) === "targeted").length).toBeLessThanOrEqual(1);
    expect(CompletedResponseSchema.safeParse(response).success).toBe(true);
    const checks = response.meta.coverage?.failedChecks ?? [];
    expect(response.meta.coverage?.status).toBe(checks.length === 0 ? "complete" : "partial");
    for (const testCase of response.testCases as TestCase[]) {
      if (testCase.gherkin === undefined) continue;
      expect(GherkinCaseSchema.safeParse(testCase.gherkin).success).toBe(true);
      for (const row of testCase.gherkin.examples?.rows ?? []) for (const cell of row) expect(cell === "" || CONTEXT.includes(cell)).toBe(true);
    }
    expect(textOf(response)).not.toMatch(/invented@x\.io|nope/);
  });
});
