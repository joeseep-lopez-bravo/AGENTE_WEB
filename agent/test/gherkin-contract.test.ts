import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  GHERKIN_CHECK_CODES,
  GHERKIN_CHECK_MESSAGES_ES,
  GHERKIN_LIMITS,
  GherkinCaseSchema,
  GherkinExamplesSchema,
  ResponseMetaSchema,
  ReviewRequestSchema,
  TestCaseSchema,
  deriveFromGherkin,
  fromRunPlaceholders,
  gherkinCheckMessageEs,
  joinThen,
  leadingKeyword,
  paramsOf,
  toRunPlaceholders,
  type GherkinCase,
} from "../src/contract/index.js";
import { ANALYSIS_STAGE_PROMPT, DESIGN_STAGE_PROMPT } from "../src/design/prompts.js";
import { SYSTEM_PROMPT, TEST_DATA_LINK_SECTION } from "../src/review/prompt.js";
import { reviewStory } from "../src/review/index.js";
import { baseDeps, casesRequest, happyHandler, scriptedClient } from "./design-fixtures.js";

const sha = (value: string) => createHash("sha256").update(value).digest("hex");

/**
 * Hashes taken BEFORE the Gherkin work, with today's code: what the two-stage pipeline sends to the model and what it
 * returns for the happy path of the login story. The box is off by default and OFF must change nothing (AC-G2, G-08).
 */
const GOLDEN = {
  calls: "2c09687057cb352cc977594a0266ba2aba4c106313adb1b11f521866daeb29e1",
  response: "a5491ce6a299e247e7c821f81519cd48916d5e8f6df110525fe050a42736ccc0",
  designPrompt: "52f49df1a79c73e5106daea186b6f5730972f4a1d3b7b20a293146e05b3d58e4",
  analysisPrompt: "69ddc3f6d56641501da3a736a694d8454759fe0835dff4b2fa97b0b8c9b085c6",
  fullPrompt: "4f717af06c41829658596de8f8fb18738d072239e428f63a1475a5547f673fa4",
} as const;

async function runOff(patch: Record<string, unknown>) {
  const { client, calls } = scriptedClient(happyHandler());
  const response = (await reviewStory(casesRequest(patch), baseDeps(client))) as { meta: Record<string, unknown> };
  const { latencyMs: _latency, ...meta } = response.meta;
  return { calls, body: JSON.stringify({ ...response, meta }) };
}

describe("the box off changes nothing (AC-G2, G-08)", () => {
  it("the prompts of both stages and the pinned full prompt are byte-identical to before", () => {
    expect(sha(DESIGN_STAGE_PROMPT)).toBe(GOLDEN.designPrompt);
    expect(sha(ANALYSIS_STAGE_PROMPT)).toBe(GOLDEN.analysisPrompt);
    expect(sha(SYSTEM_PROMPT)).toBe(GOLDEN.fullPrompt);
  });

  it.each([
    ["no gherkin field", {}],
    ["gherkin: false", { gherkin: false }],
  ])("%s: every request to the model and the whole response are byte-identical to before", async (_name, patch) => {
    const { calls, body } = await runOff(patch);
    // The only difference from before the Gherkin work is the section "Test data by name" in the design prompt
    // (qa-agent test-data linkage): take it out and the old pin holds, byte for byte.
    const withoutSection = calls.map((call) => ({ ...call, messages: call.messages.map((message) => ({ ...message, content: message.content.replace(`\n\n${TEST_DATA_LINK_SECTION}`, "") })) }));
    expect(calls[1]!.messages[0]!.content).toContain(TEST_DATA_LINK_SECTION);
    expect(sha(JSON.stringify(withoutSection))).toBe(GOLDEN.calls);
    expect(sha(body)).toBe(GOLDEN.response);
    expect(body).not.toContain("gherkin");
  });
});

describe("the contract of a Gherkin case (G-01, G-02, G-11)", () => {
  const plain: GherkinCase = { given: ["a registered user"], when: ["the user signs in"], then: ["the account page is shown"] };
  const outline: GherkinCase = {
    given: ["the sign-in page"],
    when: ["the user signs in with <email> and <password>"],
    then: ["the account of <email> is shown"],
    examples: { columns: ["email", "password"], rows: [["ana@example.com", ""]] },
  };

  it("the request accepts an optional boolean, only in the cases mode", () => {
    const base = { title: "T", story: "S", dataAuthorization: { classification: "synthetic" } };
    expect(ReviewRequestSchema.safeParse({ ...base, mode: "cases", casesInput: { closed: true }, gherkin: true }).success).toBe(true);
    expect(ReviewRequestSchema.safeParse({ ...base, gherkin: true }).success).toBe(false);
    expect(ReviewRequestSchema.safeParse({ ...base, mode: "cases", casesInput: { closed: true }, gherkin: "yes" }).success).toBe(false);
  });

  it("needs at least one When and one Then, and a plain scenario has no examples", () => {
    expect(GherkinCaseSchema.safeParse(plain).success).toBe(true);
    expect(GherkinCaseSchema.safeParse({ ...plain, when: [] }).success).toBe(false);
    expect(GherkinCaseSchema.safeParse({ ...plain, then: [] }).success).toBe(false);
    expect(GherkinCaseSchema.safeParse({ ...plain, given: [] }).success).toBe(true);
    expect(GherkinCaseSchema.safeParse({ ...plain, extra: true }).success).toBe(false);
  });

  it("an Examples table has unique snake_case columns, one cell per column, 1 to 10 rows, and may hold an empty cell", () => {
    const ok = outline.examples!;
    expect(GherkinExamplesSchema.safeParse(ok).success).toBe(true);
    expect(GherkinExamplesSchema.safeParse({ columns: ["Email"], rows: [["x"]] }).success).toBe(false);
    expect(GherkinExamplesSchema.safeParse({ columns: ["a", "a"], rows: [["x", "y"]] }).success).toBe(false);
    expect(GherkinExamplesSchema.safeParse({ columns: ["a", "b"], rows: [["x"]] }).success).toBe(false);
    expect(GherkinExamplesSchema.safeParse({ columns: ["a"], rows: [] }).success).toBe(false);
    expect(GherkinExamplesSchema.safeParse({ columns: ["a"], rows: Array.from({ length: GHERKIN_LIMITS.maxRows + 1 }, () => ["x"]) }).success).toBe(false);
    expect(GherkinExamplesSchema.safeParse({ columns: Array.from({ length: GHERKIN_LIMITS.maxColumns + 1 }, (_, index) => `c${index}`), rows: [["x"]] }).success).toBe(false);
    expect(GherkinExamplesSchema.safeParse({ columns: ["a"], rows: [["x".repeat(GHERKIN_LIMITS.maxCellLength + 1)]] }).success).toBe(false);
  });

  it("a test case and the response meta carry the optional fields", () => {
    const testCase = {
      id: "TC-001", title: "T", sourceRefs: [{ kind: "story" }], technique: "acceptance_criteria_based", techniqueRationale: "r", type: "positive", priority: "high",
      preconditions: [], testData: [], steps: ["s"], expectedResult: "e", missingInformation: [], assumptionIds: [], reviewStatus: "proposed",
    };
    expect(TestCaseSchema.safeParse({ ...testCase, gherkin: plain }).success).toBe(true);
    expect(TestCaseSchema.safeParse(testCase).success).toBe(true);
    expect(ResponseMetaSchema.safeParse({ model: "m", attempts: 1, gherkin: true }).success).toBe(true);
  });
});

describe("derivation and the data reference (G-02, G-11)", () => {
  it("a plain scenario: given -> preconditions, when -> steps, then joined -> expected result, no test data", () => {
    expect(deriveFromGherkin({ given: ["a registered user"], when: ["the user signs in", "the user opens the account"], then: ["the account page is shown", "the name is visible."] })).toEqual({
      preconditions: ["a registered user"],
      steps: ["the user signs in", "the user opens the account"],
      expectedResult: "the account page is shown. the name is visible.",
      testData: [],
    });
  });

  it("an outline: <name> becomes {{name}} in every derived field and the filled cells of the first row become test data lines", () => {
    const derived = deriveFromGherkin({
      given: ["the page of <role>"],
      when: ["the user signs in as <user>"],
      then: ["the home of <user> is shown"],
      examples: { columns: ["user", "role"], rows: [["ana", ""], ["bob", "admin"]] },
    });
    expect(derived).toEqual({
      preconditions: ["the page of {{role}}"],
      steps: ["the user signs in as {{user}}"],
      expectedResult: "the home of {{user}} is shown.",
      testData: ["user: ana"],
    });
  });

  it("a plain scenario keeps a literal <...> as written; only a valid name of an outline is turned", () => {
    expect(deriveFromGherkin({ given: [], when: ["enter <b> in the field"], then: ["see x"] }).steps).toEqual(["enter <b> in the field"]);
    expect(toRunPlaceholders("use <name> and <Bad> and <a b>")).toBe("use {{name}} and <Bad> and <a b>");
    expect(fromRunPlaceholders("use {{name}} and {{Bad}}")).toBe("use <name> and {{Bad}}");
  });

  it("finds the parameters of a step, in order and once, and ignores comparisons", () => {
    expect(paramsOf("<user> logs in with <pass> and <user> again")).toEqual(["user", "pass"]);
    expect(paramsOf("when x < 5 and y > 3")).toEqual([]);
  });

  it("joins the Then lines into sentences", () => {
    expect(joinThen(["It works", "Nothing else!"])).toBe("It works. Nothing else!");
    expect(joinThen(["  ", ""])).toBe("");
  });
});

describe("keywords in Spanish and English (G-04)", () => {
  it.each(["Given a user", "when the user", "THEN it works", "And more", "but not", "Dado que el usuario", "Cuando el usuario", "Entonces se muestra", "Y el usuario", "Pero no", "* a step", "Dada una cuenta"])(
    "%s starts with a keyword",
    (text) => {
      expect(leadingKeyword(text)).toBeDefined();
    },
  );

  it.each(["The user signs in", "El usuario inicia sesión", "Yes is shown", "Email is sent", "Entonces-like word", "Yo escribo", "Dando clic", "Anda"])("%s does not", (text) => {
    expect(leadingKeyword(text)).toBeUndefined();
  });

  it("an accented or capitalised keyword is still one", () => {
    expect(leadingKeyword("Entónces se ve")).toBeDefined();
    expect(leadingKeyword("CUANDO el usuario")).toBeDefined();
  });
});

describe("the Spanish sentences of the failed checks", () => {
  it("every code has one, with no emoji, and an unknown gherkin_ code gets the generic sentence", () => {
    for (const code of GHERKIN_CHECK_CODES) {
      expect(GHERKIN_CHECK_MESSAGES_ES[code].length).toBeGreaterThan(20);
      expect(GHERKIN_CHECK_MESSAGES_ES[code]).not.toMatch(/\p{Extended_Pictographic}/u);
    }
    expect(gherkinCheckMessageEs("gherkin_future")).toContain("Gherkin");
    expect(gherkinCheckMessageEs("case_missing")).toBeUndefined();
  });
});
