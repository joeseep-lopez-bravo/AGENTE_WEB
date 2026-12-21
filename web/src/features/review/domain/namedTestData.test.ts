import { describe, expect, it } from "vitest";
import { linkTestData, slugTestDataName, type TestCase } from "@contract";
import { makeCompleted, makeRequest, makeTestCase } from "../../../test/builders";
import { buildJsonExport, buildMarkdownExport } from "./export";
import { createReviewState, setDecision } from "./reviewState";
import { describeLinked, linkSavedCases } from "./savedCasesEdit";
import { parseSavedCases } from "./savedCases";
import { coverageOf, missingNamesForRun, neededNames, suggestTestData } from "./testDataSuggestions";

const SENTINEL = "Zq7-PANEL-VALUE-6140";

const named = (id: string, overrides: Partial<TestCase> = {}): TestCase =>
  makeTestCase(id, {
    testData: ["usuario: standard_user", "contrasena: <valor de contrasena>"],
    steps: ["Introduce {{usuario}} en Username", "Introduce {{contrasena}} en Password", "Pulsa Login"],
    preconditions: [],
    expectedResult: "Se muestra el catálogo.",
    ...overrides,
  });

describe("the panel proposes the names the steps use (linked lines)", () => {
  it("offers the name and the value exactly as the case wrote them, never renamed, and no suggestion for a description", () => {
    const { suggestions } = suggestTestData([named("TC-001")]);
    expect(suggestions.map((item) => [item.name, item.value])).toEqual([["usuario", "standard_user"]]);
  });

  it("the names equal the ones the agent writes: the same function makes both", () => {
    expect(slugTestDataName("Contraseña")).toBe("contrasena");
    const linked = linkTestData([makeTestCase("TC-001", { testData: ["Contraseña: secret_sauce"], steps: ["Introduce secret_sauce"] })], { language: "es" }).cases[0]!;
    expect(linked.testData).toEqual(["contrasena: secret_sauce"]);
    expect(suggestTestData([linked]).suggestions[0]!.name).toBe("contrasena");
  });

  it("a name the person already typed is never renamed or overwritten: nothing is offered for it, and old lines still get their own names", () => {
    const mine = [{ name: "usuario", value: "mi_propio_usuario" }];
    expect(suggestTestData([named("TC-001")], mine).suggestions).toEqual([]);
    // A line that the steps do not link (an older case) keeps the old behaviour: a free name derived from the label.
    const old = makeTestCase("TC-002", { testData: ["Usuario: standard_user"], steps: ["Introduce el usuario."] });
    expect(suggestTestData([old], mine).suggestions.map((item) => item.name)).toEqual(["usuario_tc_002"]);
  });

  it("a different value of the same linked name in another case is not renamed either (the agent already scoped it)", () => {
    const second = named("TC-004", { testData: ["usuario_tc_004: locked_out_user"], steps: ["Introduce {{usuario_tc_004}}"] });
    expect(suggestTestData([named("TC-001"), second]).suggestions.map((item) => item.name)).toEqual(["usuario", "usuario_tc_004"]);
  });

  it("lists the names that still need a value, with the case's description, and stops listing them when the list has them", () => {
    const [first] = neededNames([named("TC-001")], []);
    expect(neededNames([named("TC-001")], [])).toEqual([
      { name: "usuario", fromCases: ["TC-001"] },
      { name: "contrasena", fromCases: ["TC-001"], description: "valor de contrasena" },
    ]);
    expect(first!.name).toBe("usuario");
    expect(neededNames([named("TC-001")], [{ name: "usuario", value: "u" }, { name: "contrasena", value: "c" }])).toEqual([]);
    // An entry with a name and an empty value is still needed.
    expect(neededNames([named("TC-001")], [{ name: "usuario", value: "u" }, { name: "contrasena", value: " " }]).map((item) => item.name)).toEqual(["contrasena"]);
  });

  it("coverage counts the names the steps use and the lines together, by name", () => {
    const cases = [named("TC-001"), makeTestCase("TC-002", { steps: ["Abre la tienda"], testData: [] })];
    expect(coverageOf(cases, [])).toEqual([
      { caseId: "TC-001", total: 2, covered: 0, missing: ["usuario: standard_user", "{{contrasena}}: valor de contrasena"] },
      { caseId: "TC-002", total: 0, covered: 0, missing: [] },
    ]);
    // Any value under the name covers it, even a different one from the case's line.
    const covered = coverageOf(cases, [{ name: "usuario", value: "otro" }, { name: "contrasena", value: "c" }]);
    expect(covered[0]).toMatchObject({ total: 2, covered: 2, missing: [] });
    // A name the steps use with no line at all counts too.
    const bare = makeTestCase("TC-003", { steps: ["Escribe {{clave}}"], testData: [] });
    expect(coverageOf([bare], [])[0]).toMatchObject({ total: 1, covered: 0, missing: ["{{clave}}"] });
  });

  it("before a run: the names of the chosen cases the list lacks, and none for an outline (its rows give the values)", () => {
    const outline = named("TC-002", { gherkin: { given: [], when: ["x <usuario>"], then: ["y"], examples: { columns: ["usuario", "contrasena"], rows: [["a", "b"]] } } });
    expect(missingNamesForRun([named("TC-001"), outline], [{ name: "usuario", value: "u" }])).toEqual([{ name: "contrasena", fromCases: ["TC-001"] }]);
    expect(missingNamesForRun([named("TC-001")], [{ name: "usuario", value: "u" }, { name: "contrasena", value: "c" }])).toEqual([]);
  });

  it("an old case (literals in the lines, prose steps) behaves exactly as before: the panel derives names from the labels", () => {
    const old = makeTestCase("TC-001", { testData: ["Usuario: standard_user", "Contraseña: secret_sauce"], steps: ["Introduce el usuario y la contraseña."] });
    expect(suggestTestData([old]).suggestions.map((item) => [item.name, item.value])).toEqual([["usuario", "standard_user"], ["contrasena", "secret_sauce"]]);
    expect(neededNames([old], [])).toEqual([]);
    expect(coverageOf([old], [{ name: "u", value: "standard_user" }])[0]).toMatchObject({ total: 2, covered: 1 });
  });
});

describe("the placeholders survive a file (export and import)", () => {
  const request = makeRequest({ language: "es" });
  const response = makeCompleted({ testCases: [named("TC-001"), named("TC-002", { testData: ["usuario: standard_user"], steps: ["Escribe {{usuario}}"] })], assumptions: [] });
  const approved = ["TC-001", "TC-002"].reduce((review, id) => setDecision(review, "testCase", id, "approved"), createReviewState(response));
  const input = { request, response, review: approved, reviewerName: "", exportedAt: new Date(2026, 11, 17, 12, 0, 0), scope: "approved_test_cases" as const };

  it("JSON keeps the names in the steps and the lines, and loads them back unchanged", () => {
    const load = parseSavedCases(buildJsonExport(input), "casos.json");
    expect(load.ok).toBe(true);
    if (!load.ok) return;
    expect(load.load.cases[0]!.steps).toEqual(["Introduce {{usuario}} en Username", "Introduce {{contrasena}} en Password", "Pulsa Login"]);
    expect(load.load.cases[0]!.testData).toEqual(["usuario: standard_user", "contrasena: <valor de contrasena>"]);
  });

  it("Markdown escapes the braces and the angle brackets, and the importer restores them", () => {
    const markdown = buildMarkdownExport(input);
    const load = parseSavedCases(markdown, "casos.md");
    expect(load.ok).toBe(true);
    if (!load.ok) return;
    expect(load.load.cases[0]!.steps).toEqual(["Introduce {{usuario}} en Username", "Introduce {{contrasena}} en Password", "Pulsa Login"]);
    expect(load.load.cases[0]!.testData).toEqual(["usuario: standard_user", "contrasena: <valor de contrasena>"]);
  });

  it("the values typed in the panel are not in the file without the option, and are in the existing section with it", () => {
    const without = buildJsonExport(input);
    expect(without).not.toContain(SENTINEL);
    const withData = buildMarkdownExport({ ...input, executionTestData: [{ name: "contrasena", value: SENTINEL }] });
    expect(withData.split("\n").filter((line) => line.includes(SENTINEL))).toHaveLength(1);
    expect(withData).toContain("## Datos de prueba de la ejecución");
  });
});

describe("«Enlazar datos con los pasos» (in memory, restorable)", () => {
  const old = makeTestCase("TC-001", { testData: ["Usuario: standard_user", "Contraseña: secret_sauce"], steps: ["Introducir standard_user en Username", "Introducir secret_sauce en Password"], expectedResult: "Se muestra el catálogo." });
  const plain = makeTestCase("TC-002", { testData: [], steps: ["Abre la tienda"], preconditions: [] });

  it("updates the cases that repeat a value, counts them, and leaves the others and the file alone", () => {
    const result = linkSavedCases([old, plain], {});
    expect(result.updated).toBe(1);
    const edited = result.edits["TC-001"]!;
    expect(edited.steps).toEqual(["Introducir {{usuario}} en Username", "Introducir {{contrasena}} en Password"]);
    expect(edited.testData).toEqual(["usuario: standard_user", "contrasena: secret_sauce"]);
    expect(result.edits["TC-002"]).toBeUndefined();
    expect(old.steps).toEqual(["Introducir standard_user en Username", "Introducir secret_sauce en Password"]);
    expect(describeLinked(1)).toBe("1 caso actualizado.");
    expect(describeLinked(3)).toBe("3 casos actualizados.");
  });

  it("a second press changes nothing", () => {
    const first = linkSavedCases([old], {});
    const second = linkSavedCases([old], first.edits);
    expect(second.updated).toBe(0);
    expect(describeLinked(0)).toContain("Ningún caso necesitaba cambios");
  });
});
