import { AstBuilder, GherkinClassicTokenMatcher, Parser, compile } from "@cucumber/gherkin";
import { IdGenerator, type GherkinDocument, type Pickle } from "@cucumber/messages";
import { describe, expect, it } from "vitest";
import { escapeCell, featureFileName, renderFeature, type FeatureCase } from "../src/contract/index.js";

/** The official Gherkin parser, with the language of the document read from its `# language:` header. */
function parse(text: string): { document: GherkinDocument; pickles: readonly Pickle[] } {
  const parser = new Parser(new AstBuilder(IdGenerator.uuid()), new GherkinClassicTokenMatcher());
  const document = parser.parse(text);
  const pickles = compile(document, "test.feature", IdGenerator.uuid());
  return { document, pickles };
}

const plain: FeatureCase = {
  id: "TC-001",
  title: "Successful sign in",
  technique: "acceptance_criteria_based",
  priority: "high",
  coverageItemId: "CI-001",
  gherkin: { given: ["a registered user"], when: ["the user signs in", "the user confirms"], then: ["the account page is shown", "the name is displayed"] },
};

const outline: FeatureCase = {
  id: "TC-002",
  title: "Sign in with several accounts",
  technique: "decision_table",
  priority: "medium",
  coverageItemId: "CI-002",
  gherkin: {
    given: ["the sign-in page is open"],
    when: ["the user signs in with <email> and <password>"],
    then: ["the home of <email> is shown"],
    examples: { columns: ["email", "password"], rows: [["ana@example.com", "Secret-42"], ["bob@example.com", ""]] },
  },
};

const ENGLISH = { language: "en", storyTitle: "Sign in", story: "As a user I sign in." } as const;
const SPANISH = { language: "es", storyTitle: "Iniciar sesión", story: "Como usuario quiero entrar." } as const;

describe("the .feature text read by the official Gherkin parser (G-06, G-15, AC-G6)", () => {
  it("English: a plain scenario and an outline parse, with the steps, the tags and the table", () => {
    const text = renderFeature([plain, outline], { ...ENGLISH, includeData: true });
    const { document, pickles } = parse(text);
    const feature = document.feature!;
    expect(feature.language).toBe("en");
    expect(feature.name).toBe("Sign in");
    const [scenario, scenarioOutline] = feature.children.map((child) => child.scenario!);
    expect(scenario!.keyword).toBe("Scenario");
    expect(scenario!.tags.map((tag) => tag.name)).toEqual(["@TC-001", "@CI-001", "@priority-high", "@acceptance_criteria_based"]);
    expect(scenario!.steps.map((step) => `${step.keyword.trim()} ${step.text}`)).toEqual([
      "Given a registered user",
      "When the user signs in",
      "And the user confirms",
      "Then the account page is shown",
      "And the name is displayed",
    ]);
    expect(scenarioOutline!.keyword).toBe("Scenario Outline");
    const table = scenarioOutline!.examples[0]!.tableBody.map((row) => row.cells.map((cell) => cell.value));
    expect(scenarioOutline!.examples[0]!.tableHeader!.cells.map((cell) => cell.value)).toEqual(["email", "password"]);
    expect(table).toEqual([["ana@example.com", "Secret-42"], ["bob@example.com", ""]]);
    // The compiler expands the outline: one pickle per row, with the values in the steps.
    expect(pickles.map((pickle) => pickle.name)).toEqual(["Successful sign in", "Sign in with several accounts", "Sign in with several accounts"]);
    expect(pickles[1]!.steps.map((step) => step.text)).toContain("the user signs in with ana@example.com and Secret-42");
  });

  it("Spanish: the header, the Spanish keywords and the outline parse with the same structure", () => {
    const text = renderFeature([plain, outline], SPANISH);
    expect(text.startsWith("# language: es\n")).toBe(true);
    const { document } = parse(text);
    const feature = document.feature!;
    expect(feature.language).toBe("es");
    expect(feature.keyword).toBe("Característica");
    const [scenario, scenarioOutline] = feature.children.map((child) => child.scenario!);
    expect(scenario!.keyword).toBe("Escenario");
    expect(scenario!.steps.map((step) => step.keyword.trim())).toEqual(["Dado", "Cuando", "Y", "Entonces", "Y"]);
    expect(scenarioOutline!.keyword).toBe("Esquema del escenario");
    expect(scenarioOutline!.examples[0]!.keyword).toBe("Ejemplos");
    expect(scenarioOutline!.examples[0]!.tableBody).toHaveLength(2);
  });

  it("escapes pipes, backslashes and line breaks in a cell, and the parser reads the original text back", () => {
    const tricky = ["a | b", "c\\d", "line1\nline2", "  padded  ", "ñandú | ü"];
    const testCase: FeatureCase = {
      ...outline,
      gherkin: { given: [], when: ["types <text>"], then: ["sees <text>"], examples: { columns: ["text"], rows: tricky.map((value) => [value]) } },
    };
    const { document } = parse(renderFeature([testCase], { ...ENGLISH, includeData: true }));
    const rows = document.feature!.children[0]!.scenario!.examples[0]!.tableBody.map((row) => row.cells[0]!.value);
    expect(rows).toEqual(["a | b", "c\\d", "line1\nline2", "padded", "ñandú | ü"]);
    expect(escapeCell("a|b")).toBe("a\\|b");
    expect(escapeCell("x\ny")).toBe("x\\ny");
  });

  it("without the data (the default) the tables keep their header and rows, with empty cells, and still parse", () => {
    const text = renderFeature([outline], { ...ENGLISH, includeData: false });
    expect(text).not.toContain("ana@example.com");
    expect(text).not.toContain("Secret-42");
    const rows = parse(text).document.feature!.children[0]!.scenario!.examples[0]!.tableBody;
    expect(rows).toHaveLength(2);
    expect(rows.flatMap((row) => row.cells.map((cell) => cell.value))).toEqual(["", "", "", ""]);
    expect(renderFeature([outline], ENGLISH)).not.toContain("ana@example.com");
    expect(renderFeature([outline], { ...ENGLISH, includeData: true })).toContain("ana@example.com");
  });

  it("is UTF-8 text with LF only, ends with one newline, and is deterministic", () => {
    const text = renderFeature([plain, outline], SPANISH);
    expect(text).not.toContain("\r");
    expect(text.endsWith("\n")).toBe(true);
    expect(text.endsWith("\n\n")).toBe(false);
    expect(renderFeature([plain, outline], SPANISH)).toBe(text);
    expect(Buffer.from(text, "utf8").toString("utf8")).toBe(text);
  });

  it("keeps the table pipes aligned in columns", () => {
    const lines = renderFeature([outline], { ...ENGLISH, includeData: true }).split("\n").filter((line) => line.trim().startsWith("|"));
    expect(lines).toHaveLength(3);
    const positions = (line: string) => [...line].flatMap((char, index) => (char === "|" ? [index] : []));
    expect(positions(lines[1]!)).toEqual(positions(lines[0]!));
    expect(positions(lines[2]!)).toEqual(positions(lines[0]!));
  });

  it("a text that looks like a keyword, a tag or a comment in a title or the story does not break the structure", () => {
    const text = renderFeature([{ ...plain, title: "Scenario: tricky" }], { language: "en", storyTitle: "Feature: x", story: "Given a line\n@tag\n# comment\nreal text" });
    const { document } = parse(text);
    expect(document.feature!.children).toHaveLength(1);
    expect(document.feature!.children[0]!.scenario!.steps).toHaveLength(5);
    expect(document.comments.filter((comment) => comment.text.includes("comment"))).toHaveLength(0);
  });

  it("cases without Gherkin are left out; with none at all the text is empty", () => {
    const { gherkin: _gherkin, ...ordinary } = plain;
    expect(renderFeature([ordinary], ENGLISH)).toBe("");
    const { document } = parse(renderFeature([ordinary, outline], ENGLISH));
    expect(document.feature!.children).toHaveLength(1);
  });

  it("names the file after the story, safe for any file system", () => {
    expect(featureFileName("Iniciar sesión: ¿ok?/\\")).toMatch(/^[\w.-]+\.feature$/);
    expect(featureFileName("")).toMatch(/\.feature$/);
  });
});
