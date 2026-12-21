import { AstBuilder, GherkinClassicTokenMatcher, Parser } from "@cucumber/gherkin";
import { IdGenerator } from "@cucumber/messages";
import { describe, expect, it } from "vitest";
import type { GherkinCase, TestCase } from "@contract";
import { deriveFromGherkin, renderScenario } from "@contract";
import { makeCompleted, makeRequest, makeTestCase } from "../../../test/builders";
import { buildCoverageOverview } from "./coverageItems";
import { buildFeatureExport, buildJsonExport, buildMarkdownExport, gherkinCasesToExport } from "./export";
import {
  addExampleRow,
  columnsWithMissingData,
  effectiveExamples,
  examplesLabel,
  executionsOfCases,
  gherkinBlock,
  gherkinClipboardText,
  hasGherkin,
  parseGherkinLists,
  parseScenarioLines,
  remapExamples,
  removeExampleRow,
  reportGherkinMap,
  setExampleCell,
  withExamples,
  withoutExampleData,
  type ExamplesByCase,
  type ExamplesTable,
} from "./gherkinCases";
import { createReviewState, setDecision } from "./reviewState";
import { suggestTestData } from "./testDataSuggestions";
import { parseMarkdownCases } from "./savedCasesMarkdown";
import { parseSavedCases } from "./savedCases";
import { validateRunForm } from "./execution";

const SENTINEL = "Zq7-TYPED-VALUE-5521";

const outline: GherkinCase = {
  given: ["la página de inicio de sesión está abierta"],
  when: ["el usuario inicia sesión con <usuario> y <clave>"],
  then: ['se muestra el mensaje "<mensaje>"'],
  examples: {
    columns: ["usuario", "clave", "mensaje"],
    rows: [
      ["standard_user", "secret_sauce", ""],
      ["locked_out_user", "", ""],
    ],
  },
};
const plain: GherkinCase = { given: ["un usuario registrado"], when: ["abre la tienda"], then: ["ve el catálogo"] };

const gherkinCase = (id: string, gherkin: GherkinCase, overrides: Partial<TestCase> = {}): TestCase =>
  makeTestCase(id, { ...deriveFromGherkin(gherkin), gherkin, ...overrides });

const OUTLINE_CASE = gherkinCase("TC-001", outline);
const PLAIN_CASE = gherkinCase("TC-002", plain);

describe("the block of a case: keywords by language", () => {
  it("writes Dado / Cuando / Entonces / Y in Spanish and Given / When / Then / And in English", () => {
    const es = gherkinBlock({ ...plain, when: ["abre la tienda", "busca un producto"] }, "es");
    expect(es.scenarioKeyword).toBe("Escenario");
    expect(es.lines.map((line) => `${line.keyword} ${line.text}`)).toEqual(["Dado un usuario registrado", "Cuando abre la tienda", "Y busca un producto", "Entonces ve el catálogo"]);
    const en = gherkinBlock(outline, "en");
    expect(en.scenarioKeyword).toBe("Scenario Outline");
    expect(en.examplesKeyword).toBe("Examples");
  });

  it("the clipboard text is the scenario with its tags and the table as it is shown", () => {
    const table = { columns: outline.examples!.columns, rows: [["standard_user", "secret_sauce", "Epic sadface"]] };
    const text = gherkinClipboardText(OUTLINE_CASE as never, "es", table);
    expect(text).toContain("Esquema del escenario:");
    expect(text).toContain("| standard_user | secret_sauce | Epic sadface |");
    expect(text).toContain("@TC-001");
  });
});

describe("the Examples table the person sees (G-13)", () => {
  it("a generated outline with the panel's column names takes the first row from the saved data (usuario / contrasena)", () => {
    // What the agent writes now: columns are the names the panel proposes, the cells the story does not state are empty.
    const generated = gherkinCase("TC-007", {
      given: [],
      when: ["el cliente inicia sesión con <usuario> y <contrasena>"],
      then: ["se muestra el catálogo"],
      examples: { columns: ["usuario", "contrasena"], rows: [["", ""]] },
    });
    // The panel proposes exactly those names for the data the case states (its lines are derived from the columns).
    const stated = gherkinCase("TC-007", { ...generated.gherkin!, examples: { columns: ["usuario", "contrasena"], rows: [["standard_user", "secret_sauce"]] } });
    expect(suggestTestData([stated]).suggestions.map((entry) => [entry.name, entry.value])).toEqual([["usuario", "standard_user"], ["contrasena", "secret_sauce"]]);
    const table = effectiveExamples(generated, {}, [
      { name: "usuario", value: "standard_user" },
      { name: "contrasena", value: "secret_sauce" },
    ]);
    expect(table!.rows).toEqual([["standard_user", "secret_sauce"]]);
  });

  it("is the case's own table, with the first row completed by the execution test data of the same name, only where the cell is empty", () => {
    const table = effectiveExamples(OUTLINE_CASE, {}, [
      { name: "usuario", value: "IGNORED-because-the-cell-has-a-value" },
      { name: "mensaje", value: "Epic sadface: Sorry" },
    ]);
    expect(table!.rows[0]).toEqual(["standard_user", "secret_sauce", "Epic sadface: Sorry"]);
    // Only the first row is completed.
    expect(table!.rows[1]).toEqual(["locked_out_user", "", ""]);
  });

  it("the table the person edited wins while it still has the columns of the case, and is ignored when the columns changed", () => {
    const typed: ExamplesByCase = { "TC-001": { columns: outline.examples!.columns, rows: [["a", "b", "c"]] } };
    expect(effectiveExamples(OUTLINE_CASE, typed, [{ name: "usuario", value: "other" }])!.rows).toEqual([["a", "b", "c"]]);
    const stale: ExamplesByCase = { "TC-001": { columns: ["usuario"], rows: [["a"]] } };
    expect(effectiveExamples(OUTLINE_CASE, stale)!.columns).toEqual(["usuario", "clave", "mensaje"]);
  });

  it("a case without a table has none", () => {
    expect(effectiveExamples(PLAIN_CASE, {})).toBeUndefined();
    expect(effectiveExamples(makeTestCase("TC-009"), {})).toBeUndefined();
  });

  it("edits one cell, adds a row up to the limit of 10, removes one but never the last, and remaps by column name", () => {
    let table = effectiveExamples(OUTLINE_CASE, {})!;
    table = setExampleCell(table, 1, 1, "x");
    expect(table.rows[1]).toEqual(["locked_out_user", "x", ""]);
    for (let index = 0; index < 20; index += 1) table = addExampleRow(table);
    expect(table.rows).toHaveLength(10);
    let single: ExamplesTable = { columns: ["a"], rows: [["1"]] };
    single = removeExampleRow(single, 0);
    expect(single.rows).toHaveLength(1);
    expect(removeExampleRow(table, 0).rows).toHaveLength(9);
    const remapped = remapExamples({ columns: ["usuario", "clave"], rows: [["u", "c"]] }, ["clave", "nuevo"]);
    expect(remapped).toEqual({ columns: ["clave", "nuevo"], rows: [["c", ""]] });
  });

  it("says which columns still have an empty cell, and how many runs a set of cases makes", () => {
    expect(columnsWithMissingData(effectiveExamples(OUTLINE_CASE, {}))).toEqual(["clave", "mensaje"]);
    expect(columnsWithMissingData(undefined)).toEqual([]);
    expect(executionsOfCases([OUTLINE_CASE, PLAIN_CASE, makeTestCase("TC-003")], {})).toBe(4);
    expect(examplesLabel(OUTLINE_CASE, {})).toBe("2 ejemplos (falta dato: clave, mensaje; esas filas no se ejecutan)");
    expect(examplesLabel(PLAIN_CASE, {})).toBe("");
  });

  it("a run with too many executions says so in Spanish, counting every row", () => {
    const limits = { maxCases: 20, maxExecutions: 30, maxActionsPerCase: 25, stepTimeoutMs: 10_000, runTimeoutMs: 1_800_000, maxTestData: 30, tokenBudget: 400_000 };
    const form = { url: "https://www.saucedemo.com/", selectedCaseIds: ["TC-001", "TC-002"], rows: [], headed: false };
    expect(validateRunForm({ ...form, selectedExecutions: 31 }, limits, null)).toMatchObject({ ok: false, errors: { cases: expect.stringContaining("como máximo 30 ejecuciones") } });
    expect(validateRunForm({ ...form, selectedExecutions: 30 }, limits, null).ok).toBe(true);
    // Without the count (an older caller) it is one per case: nothing changes.
    expect(validateRunForm(form, limits, null).ok).toBe(true);
  });

  it("the case with its table in place of its own, and with the cells emptied, keep everything else", () => {
    const filled = withExamples(OUTLINE_CASE, { columns: outline.examples!.columns, rows: [[SENTINEL, "p", "m"]] });
    expect(filled.gherkin!.examples!.rows).toEqual([[SENTINEL, "p", "m"]]);
    expect(filled.title).toBe(OUTLINE_CASE.title);
    const blank = withoutExampleData(OUTLINE_CASE);
    expect(blank.gherkin!.examples).toEqual({ columns: outline.examples!.columns, rows: [["", "", ""], ["", "", ""]] });
    expect(withoutExampleData(PLAIN_CASE)).toBe(PLAIN_CASE);
    expect(withExamples(PLAIN_CASE, undefined)).toBe(PLAIN_CASE);
  });
});

describe("editing the three lists (G-09)", () => {
  const lists = (given: string, when: string, then: string) => ({ given, when, then });

  it("derives the usual fields (with {{name}} for the executor) and keeps the table cells of the columns that stay", () => {
    const result = parseGherkinLists(
      lists("la página está abierta", "el usuario inicia sesión con <usuario>\nel usuario confirma", "se muestra la cuenta de <usuario>"),
      { columns: ["usuario", "clave"], rows: [["standard_user", "x"]] },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.gherkin.examples).toEqual({ columns: ["usuario"], rows: [["standard_user"]] });
    expect(result.derived.steps).toEqual(["el usuario inicia sesión con {{usuario}}", "el usuario confirma"]);
    expect(result.derived.expectedResult).toBe("se muestra la cuenta de {{usuario}}.");
    expect(result.derived.testData).toEqual(["usuario: standard_user"]);
  });

  it("a plain list has no table; a new parameter adds a column with one empty row", () => {
    const plainResult = parseGherkinLists(lists("", "abre la tienda", "ve el catálogo"), undefined);
    expect(plainResult.ok && plainResult.gherkin.examples).toBeUndefined();
    const added = parseGherkinLists(lists("", "escribe <texto>", "ve <texto>"), undefined);
    expect(added.ok && added.gherkin.examples).toEqual({ columns: ["texto"], rows: [[""]] });
  });

  it.each([
    ["sin Cuando", lists("a", "", "b"), "Cuando"],
    ["sin Entonces", lists("a", "b", ""), "Entonces"],
    ["con una palabra clave", lists("a", "Cuando el usuario entra", "ve"), "palabra clave"],
    ["con un paso repetido", lists("", "entra\nentra", "ve"), "repetido"],
    ["con un parámetro mal escrito", lists("", "entra con <Usuario>", "ve"), "parámetros"],
  ])("refuses a Gherkin %s with a Spanish message", (_name, input, fragment) => {
    const result = parseGherkinLists(input, undefined);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain(fragment);
  });

  it("refuses more than 12 steps in a list and more than 8 parameters", () => {
    const many = Array.from({ length: 13 }, (_, index) => `paso ${index} del usuario`).join("\n");
    expect(parseGherkinLists(lists("", many, "ve"), undefined).ok).toBe(false);
    const params = Array.from({ length: 9 }, (_, index) => `<p${index}>`).join(" ");
    expect(parseGherkinLists(lists("", `usa ${params}`, "ve"), undefined).ok).toBe(false);
  });
});

describe("the .feature export (G-06, G-15, AC-G4, AC-G6, AC-G10)", () => {
  const request = makeRequest({ title: "Iniciar sesión", story: "Como usuario quiero entrar.", language: "es" });
  const response = makeCompleted({ testCases: [OUTLINE_CASE, PLAIN_CASE, makeTestCase("TC-003")], assumptions: [] });
  const input = (extra: Record<string, unknown> = {}) => ({
    request,
    response,
    review: createReviewState(response),
    reviewerName: "",
    exportedAt: new Date(2026, 11, 17, 12, 0, 0),
    scope: "full" as const,
    ...extra,
  });
  const parse = (text: string) => new Parser(new AstBuilder(IdGenerator.uuid()), new GherkinClassicTokenMatcher()).parse(text);

  it("writes only the Gherkin cases, in the language of the story, and the file parses with the official parser", () => {
    const feature = buildFeatureExport(input())!;
    expect(feature.fileName).toBe("iniciar-sesion.feature");
    const document = parse(feature.content);
    expect(document.feature!.language).toBe("es");
    expect(document.feature!.children.map((child) => child.scenario!.keyword)).toEqual(["Esquema del escenario", "Escenario"]);
    expect(feature.content).toContain("@TC-001");
    expect(feature.content).not.toContain("TC-003");
  });

  it("without the test data option every table keeps its header and rows, with empty cells: no value at all", () => {
    const typed: ExamplesByCase = { "TC-001": { columns: outline.examples!.columns, rows: [[SENTINEL, SENTINEL, SENTINEL]] } };
    const feature = buildFeatureExport(input({ executionExamples: undefined }))!;
    expect(feature.content).not.toContain("standard_user");
    const rows = parse(feature.content).feature!.children[0]!.scenario!.examples[0]!.tableBody;
    expect(rows).toHaveLength(2);
    expect(rows.flatMap((row) => row.cells.map((cell) => cell.value))).toEqual(["", "", "", "", "", ""]);
    // Typed values are never read when the option is off.
    expect(feature.content).not.toContain(typed["TC-001"]!.rows[0]![0]!);
  });

  it("with the option on, the values the person typed appear only in the Examples table, and the file still parses", () => {
    const typed: ExamplesByCase = { "TC-001": { columns: outline.examples!.columns, rows: [[SENTINEL, "p | q", "Epic sadface"], ["otro", "x", "y"]] } };
    const feature = buildFeatureExport(input({ executionTestData: [], executionExamples: typed }))!;
    expect(feature.content).toContain(SENTINEL);
    const lines = feature.content.split("\n").filter((line) => line.includes(SENTINEL));
    expect(lines).toHaveLength(1);
    expect(lines[0]!.trim().startsWith("|")).toBe(true);
    const cells = parse(feature.content).feature!.children[0]!.scenario!.examples[0]!.tableBody.map((row) => row.cells.map((cell) => cell.value));
    expect(cells).toEqual([[SENTINEL, "p | q", "Epic sadface"], ["otro", "x", "y"]]);
  });

  it("the test data saved for the run fills the first row of the file (by name) when the option is on", () => {
    const feature = buildFeatureExport(input({ executionTestData: [{ name: "mensaje", value: "Epic sadface: locked" }], executionExamples: {} }))!;
    expect(feature.content).toContain("Epic sadface: locked");
  });

  it("is not offered when no case of the file has Gherkin", () => {
    const none = makeCompleted({ testCases: [makeTestCase("TC-003")], assumptions: [] });
    expect(buildFeatureExport({ ...input(), response: none, review: createReviewState(none) })).toBeNull();
    expect(gherkinCasesToExport(input())).toHaveLength(2);
  });
});

describe("JSON and Markdown keep the Gherkin and read it back (G-10, AC-G10)", () => {
  const request = makeRequest({ language: "es" });
  const response = makeCompleted({ testCases: [OUTLINE_CASE, PLAIN_CASE], assumptions: [] });
  // A cases file keeps the approved cases: the loaders read those.
  const approvedReview = ["TC-001", "TC-002"].reduce((review, id) => setDecision(review, "testCase", id, "approved"), createReviewState(response));
  const base = {
    request,
    response,
    review: approvedReview,
    reviewerName: "",
    exportedAt: new Date(2026, 11, 17, 12, 0, 0),
    scope: "full" as const,
  };

  it("JSON keeps the lists and the table; without the option the cells are empty (and no typed value is read)", () => {
    const typed: ExamplesByCase = { "TC-001": { columns: outline.examples!.columns, rows: [[SENTINEL, "x", "y"]] } };
    const without = JSON.parse(buildJsonExport({ ...base })) as { testCases: TestCase[] };
    expect(without.testCases[0]!.gherkin!.examples).toEqual({ columns: outline.examples!.columns, rows: [["", "", ""], ["", "", ""]] });
    expect(without.testCases[0]!.gherkin!.when).toEqual(outline.when);
    expect(without.testCases[1]!.gherkin).toEqual(plain);
    expect(JSON.stringify(without)).not.toContain("standard_user");
    const withData = JSON.parse(buildJsonExport({ ...base, executionTestData: [], executionExamples: typed })) as { testCases: TestCase[] };
    expect(withData.testCases[0]!.gherkin!.examples!.rows).toEqual([[SENTINEL, "x", "y"]]);
  });

  it("a cases file written as JSON loads back with the lists, and a case without Gherkin is untouched", () => {
    const load = parseSavedCases(buildJsonExport({ ...base, scope: "approved_test_cases" }), "casos.json");
    expect(load.ok).toBe(true);
    if (!load.ok) return;
    const cases = load.load.cases;
    expect(cases.map((testCase: TestCase) => hasGherkin(testCase))).toEqual([true, true]);
    expect(cases[0]!.gherkin!.examples!.columns).toEqual(["usuario", "clave", "mensaje"]);
    expect(cases[1]!.gherkin).toEqual(plain);
  });

  it("Markdown writes a fenced gherkin block per case and the importer restores the lists and the table", () => {
    const markdown = buildMarkdownExport({ ...base, executionTestData: [], executionExamples: { "TC-001": { columns: outline.examples!.columns, rows: [["a|b", "c", "d"]] } } });
    expect(markdown).toContain("- Gherkin:");
    expect(markdown).toContain("```gherkin");
    const parsed = parseMarkdownCases(markdown);
    const [first, second] = parsed.entries.map((entry) => entry.testCase);
    expect(first!.gherkin).toEqual({ ...outline, examples: { columns: outline.examples!.columns, rows: [["a|b", "c", "d"]] } });
    expect(second!.gherkin).toEqual(plain);
  });

  it("Markdown without the option writes the table with empty cells, never a value", () => {
    const markdown = buildMarkdownExport({ ...base });
    expect(markdown).not.toContain("standard_user");
    const first = parseMarkdownCases(markdown).entries[0]!.testCase;
    expect(first.gherkin!.examples!.rows).toEqual([["", "", ""], ["", "", ""]]);
  });

  it("the scenario of renderScenario is what the importer reads: round trip for both languages", () => {
    for (const language of ["es", "en"] as const) {
      const block = renderScenario({ ...OUTLINE_CASE, gherkin: outline }, { language, includeData: true });
      expect(parseScenarioLines(block.split("\n"))).toEqual(outline);
    }
    expect(parseScenarioLines(["nothing useful"])).toBeNull();
  });
});

describe("the reports and the coverage tab speak Spanish about Gherkin", () => {
  it("lists the Gherkin of each case by id with its keywords and the column names, never a value", () => {
    const map = reportGherkinMap([OUTLINE_CASE, PLAIN_CASE, makeTestCase("TC-003")], "es");
    expect(Object.keys(map)).toEqual(["TC-001", "TC-002"]);
    expect(map["TC-001"]).toMatchObject({ scenarioKeyword: "Esquema del escenario", columns: ["usuario", "clave", "mensaje"] });
    expect(map["TC-001"]!.lines[0]).toEqual({ keyword: "Dado", text: "la página de inicio de sesión está abierta" });
    expect(JSON.stringify(map)).not.toContain("standard_user");
  });

  it("the partial warning names a failed Gherkin check in Spanish", () => {
    const response = makeCompleted({ testCases: [], assumptions: [] });
    const overview = buildCoverageOverview(
      { ...response.meta, coverage: { items: 1, covered: 0, mainFlowCovered: false, status: "partial", failedChecks: ["gherkin_missing_then: x", "gherkin_row_width: y"] } },
      [],
    );
    expect(overview!.problems).toEqual([
      "Hay casos de Gherkin sin ningún paso Entonces (el resultado observable).",
      "Hay filas de la tabla de ejemplos con más o menos celdas que columnas.",
    ]);
  });
});
