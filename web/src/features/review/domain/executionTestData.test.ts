import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  EXECUTION_TEST_DATA_FILE_NOTICE,
  EXECUTION_TEST_DATA_HEADING,
  describeLoadedTestData,
  describeSkippedTestData,
  validateExecutionTestData,
  type ExecutionTestDataEntry,
} from "./executionTestData";
import { buildExportDocument, buildJsonExport, buildMarkdownExport, escapeMarkdownValue, type ExportInput } from "./export";
import { parseSavedCases } from "./savedCases";
import { MAX_MARKDOWN_TEST_DATA_LINES, parseMarkdownCases } from "./savedCasesMarkdown";
import { createReviewState, setDecision } from "./reviewState";
import { validateRunForm, type TestDataRow } from "./execution";
import { makeCompleted, makeRequest } from "../../../test/builders";
import { makeSavedExport, makeSavedMarkdown } from "../../../test/savedExport";

const SENTINEL = "Zq7-SENTINEL-value";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

const input = (scope: ExportInput["scope"], data?: readonly ExecutionTestDataEntry[]): ExportInput => {
  const response = makeCompleted();
  let review = createReviewState(response);
  review = setDecision(review, "testCase", "TC-001", "approved");
  review = setDecision(review, "testCase", "TC-002", "rejected");
  return { request: makeRequest(), response, review, reviewerName: "Ana Pérez", exportedAt: new Date(2026, 11, 17, 13, 30), scope, ...(data === undefined ? {} : { executionTestData: data }) };
};

/** Values that stress the Markdown escaping, the first-colon split and the spaces (AC-X54). */
const SPECIAL: readonly ExecutionTestDataEntry[] = [
  { name: "usuario_valido", value: "standard_user" },
  { name: "clave_2", value: "con: dos puntos: y más" },
  { name: "espacios", value: "  inicio, doble  espacio y final  " },
  { name: "marcas", value: "*negrita* _cursiva_ `codigo` ~tachado~ | tubo | {llaves} [corchetes] (paréntesis) <etiqueta> & # ! \\ barra" },
  { name: "acentos", value: "ñandú café ÁÉÍÓÚ 日本語 😀" },
  { name: "lista", value: "1. no es una lista" },
  { name: "guion", value: "- no es un ítem" },
  { name: "titulo", value: "# no es un título" },
  { name: "dos_puntos", value: ":::" },
  { name: "largo", value: "v".repeat(200) },
];
/** More of the same, in a second list because a file carries at most 10 entries. */
const SPECIAL_MORE: readonly ExecutionTestDataEntry[] = [
  { name: "citas", value: "> no es una cita" },
  { name: "escapes", value: "\\* \\_ \\\\ \\# ya escapado" },
];

describe("validateExecutionTestData: the rules of the run dialog (X-86)", () => {
  it("keeps valid entries in order with the names trimmed, and the values untouched", () => {
    const result = validateExecutionTestData([{ name: " usuario ", value: " con espacios " }, { name: "clave", value: "x" }]);
    expect(result.valid).toEqual([{ name: "usuario", value: " con espacios " }, { name: "clave", value: "x" }]);
    expect(result.skipped).toBe(0);
  });

  it("skips and counts, by category and without any content: bad names, empty or too long values, control characters, duplicates, shape, more than 30", () => {
    const list = [
      { name: "ok_1", value: "a" },
      { name: "Mal Nombre", value: "a" },
      { name: "1empieza", value: "a" },
      { name: "sin_valor", value: "" },
      { name: "largo", value: "v".repeat(201) },
      { name: "control", value: "a\nb" },
      { name: "control2", value: "a\u0000b" },
      { name: "ok_1", value: "otro" },
      { name: "ok_2", value: "b" },
      "texto",
      null,
      { name: 5, value: "x" },
      { name: "", value: "" },
      ...Array.from({ length: 32 }, (_, index) => ({ name: `extra_${index}`, value: "x" })),
    ];
    const result = validateExecutionTestData(list);
    expect(result.valid.map((entry) => entry.name)).toEqual(["ok_1", "ok_2", ...Array.from({ length: 28 }, (_, index) => `extra_${index}`)]);
    expect(result.reasons).toEqual({ shape: 4, name: 2, value: 2, control: 2, duplicate: 1, too_many: 4 });
    expect(result.skipped).toBe(15);
  });

  it("keeps the first of a duplicated name", () => {
    expect(validateExecutionTestData([{ name: "a", value: "1" }, { name: "a", value: "2" }]).valid).toEqual([{ name: "a", value: "1" }]);
  });

  it("does not fail on a value that is not a list: nothing for an absent field, one skipped for a wrong one", () => {
    expect(validateExecutionTestData(undefined)).toMatchObject({ valid: [], skipped: 0 });
    expect(validateExecutionTestData(null)).toMatchObject({ valid: [], skipped: 0 });
    expect(validateExecutionTestData("texto")).toMatchObject({ valid: [], skipped: 1 });
    expect(validateExecutionTestData({ name: "a", value: "b" })).toMatchObject({ valid: [], skipped: 1 });
  });

  it("scans a bounded number of entries and counts the rest", () => {
    const huge = Array.from({ length: 100_000 }, () => ({ name: "a", value: "b" }));
    const startedAt = performance.now();
    const result = validateExecutionTestData(huge);
    expect(performance.now() - startedAt).toBeLessThan(500);
    expect(result.valid).toHaveLength(1);
    expect(result.skipped).toBe(99_999);
  });

  it("uses the same row rules as the run form: a control character is refused there too", () => {
    const row = (name: string, value: string): TestDataRow => ({ key: name, name, value });
    const checked = validateRunForm({ url: "https://www.ejemplo.com/", selectedCaseIds: ["TC-001"], rows: [row("a", "x\ny")], headed: true }, { maxCases: 20, maxActionsPerCase: 25, stepTimeoutMs: 1, runTimeoutMs: 1, maxTestData: 10, tokenBudget: 1 }, null);
    expect(checked.ok).toBe(false);
    expect(!checked.ok && checked.errors.rows["a"]?.value).toContain("caracteres de control");
  });

  it("describes what was skipped with counts and categories only, and the loaded names without the values", () => {
    const text = describeSkippedTestData(validateExecutionTestData([{ name: "Mal", value: SENTINEL }, { name: "a", value: "1" }, { name: "a", value: SENTINEL }, { name: "b", value: "" }]));
    expect(text).toBe("Se omitieron 3 datos de prueba del archivo: 1 con un nombre no válido, 1 con el valor vacío o demasiado largo, 1 repetido.");
    expect(text).not.toContain(SENTINEL);
    expect(describeSkippedTestData(validateExecutionTestData([{ name: "Mal", value: "x" }]))).toBe("Se omitió 1 dato de prueba del archivo: 1 con un nombre no válido.");
    expect(describeLoadedTestData([{ name: "username", value: SENTINEL }, { name: "password", value: "p" }])).toBe("Datos de prueba cargados: username, password");
  });
});

describe("export with the test data (X-84, X-85, AC-X53, AC-X54)", () => {
  it("is byte-identical to the previous output when the data are not asked for, absent, empty or all invalid (regression)", () => {
    // The hashes are those of the exporter BEFORE the test data existed, for this exact input. The Markdown ones were
    // renewed once on purpose for CH-55: the problems line of the summary says "descartados" and omits "aprobados" at zero.
    // Renewed again for the contract 0.6.0 bump: the files carry the contract version and it is the ONLY difference
    // (the previous hashes are reproduced byte for byte by putting "0.5.0" back in the output).
    const expected = {
      full: { json: "0b08dc6fdf7ee0955a0c224b04815866f9387f7cca5c7fbf0508a522b49502b9", md: "4618a917a44251b29dfce8ee6cd8deced08b7711dda70cfb8c2025f175b4164a" },
      approved_test_cases: { json: "84febd48e029cfcda85039815ddd27fcb9143d12a8d1171cc6aecfce6d03c432", md: "e75e536cdbad72086914c138aa5923d461817b74bdc645cebe0f4ccb00b13a2f" },
    } as const;
    for (const scope of ["full", "approved_test_cases"] as const) {
      for (const data of [undefined, [], [{ name: "Mal Nombre", value: "x" }]]) {
        expect(sha(buildJsonExport(input(scope, data))), `${scope} json`).toBe(expected[scope].json);
        expect(sha(buildMarkdownExport(input(scope, data))), `${scope} md`).toBe(expected[scope].md);
      }
    }
  });

  it("adds to the JSON a top-level executionTestData and its notice, and nothing else changes", () => {
    for (const scope of ["full", "approved_test_cases"] as const) {
      const plain = JSON.parse(buildJsonExport(input(scope)));
      const withData = JSON.parse(buildJsonExport(input(scope, [{ name: "username", value: SENTINEL }])));
      expect(withData.executionTestData).toEqual([{ name: "username", value: SENTINEL }]);
      expect(withData.executionTestDataNotice).toBe(EXECUTION_TEST_DATA_FILE_NOTICE);
      const { executionTestData: _data, executionTestDataNotice: _notice, ...rest } = withData;
      expect(rest).toEqual(plain);
    }
    expect(buildExportDocument(input("full", [{ name: "a", value: "b" }])).executionTestData).toEqual([{ name: "a", value: "b" }]);
  });

  it("adds to the Markdown the section with its blockquote warning and one `- name: value` line per entry, and nothing else changes", () => {
    for (const scope of ["full", "approved_test_cases"] as const) {
      const plain = buildMarkdownExport(input(scope));
      const withData = buildMarkdownExport(input(scope, [{ name: "user_name", value: `a: ${SENTINEL}` }]));
      expect(plain).not.toContain(EXECUTION_TEST_DATA_HEADING);
      const section = `## ${EXECUTION_TEST_DATA_HEADING}\n\n> ${EXECUTION_TEST_DATA_FILE_NOTICE}\n\n- user\\_name: a: ${SENTINEL}\n`;
      expect(withData).toBe(`${plain}\n${section}`);
    }
  });

  it("only writes the valid entries, in plain text, and the sentinel appears only with the data on", () => {
    expect(buildJsonExport(input("full"))).not.toContain(SENTINEL);
    expect(buildMarkdownExport(input("full"))).not.toContain(SENTINEL);
    const withData = buildJsonExport(input("full", [{ name: "ok", value: SENTINEL }, { name: "MAL", value: "oculto" }]));
    expect(withData).toContain(SENTINEL);
    expect(withData).not.toContain("oculto");
  });

  it.each(["full", "approved_test_cases"] as const)("round trip in JSON (%s): names and values come back identical, special characters included", (scope) => {
    const result = parseSavedCases(buildJsonExport(input(scope, SPECIAL)), "casos.json");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.load.executionTestData.valid).toEqual(SPECIAL);
    expect(result.load.executionTestData.skipped).toBe(0);
    const more = parseSavedCases(buildJsonExport(input(scope, SPECIAL_MORE)), "casos.json");
    expect(more.ok && more.load.executionTestData.valid).toEqual(SPECIAL_MORE);
  });

  it.each(["full", "approved_test_cases"] as const)("round trip in Markdown (%s): names and values come back identical, special characters included", (scope) => {
    const markdown = buildMarkdownExport(input(scope, SPECIAL));
    const result = parseSavedCases(markdown, "casos.md");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.load.executionTestData.valid).toEqual(SPECIAL);
    expect(result.load.executionTestData.skipped).toBe(0);
    // The cases are read exactly as before the section existed.
    expect(result.load.cases.map((item) => item.id)).toEqual(["TC-001"]);
    const more = parseSavedCases(buildMarkdownExport(input(scope, SPECIAL_MORE)), "casos.md");
    expect(more.ok && more.load.executionTestData.valid).toEqual(SPECIAL_MORE);
  });

  it("escapes a value with the exporter's specials and keeps the spaces", () => {
    expect(escapeMarkdownValue("  a *b* _c_  ")).toBe("  a \\*b\\* \\_c\\_  ");
    expect(escapeMarkdownValue("1. x")).toBe("1\\. x");
  });
});

describe("loading files with and without the test data (X-86, X-87, AC-X55, AC-X57)", () => {
  it("a file without the section loads exactly as before, with no data and nothing skipped", () => {
    for (const result of [parseSavedCases(makeSavedExport("approved_test_cases", { decisions: { "TC-001": "approved" } }), "a.json"), parseSavedCases(makeSavedMarkdown("approved_test_cases", { decisions: { "TC-001": "approved" } }), "a.md")]) {
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.load.executionTestData).toMatchObject({ valid: [], skipped: 0 });
        expect(result.load.cases.length).toBeGreaterThan(0);
      }
    }
  });

  it("the JSON reader tolerates the unknown field, and a wrong one only counts as skipped: the cases still load", () => {
    const base = JSON.parse(makeSavedExport("approved_test_cases", { decisions: { "TC-001": "approved" } }));
    const wrong = parseSavedCases(JSON.stringify({ ...base, executionTestData: "no es una lista", something: { new: true } }), "a.json");
    expect(wrong.ok && wrong.load.executionTestData.skipped).toBe(1);
    expect(wrong.ok && wrong.load.cases).toHaveLength(1);
    const mixed = parseSavedCases(JSON.stringify({ ...base, executionTestData: [{ name: "ok", value: "1" }, { name: "Mal", value: "2" }, 7, { name: "ok", value: "3" }] }), "a.json");
    expect(mixed.ok && mixed.load.executionTestData.valid).toEqual([{ name: "ok", value: "1" }]);
    expect(mixed.ok && mixed.load.executionTestData.skipped).toBe(3);
  });

  it("a file with the section is read by a loader that ignores it: the JSON schema accepts the extra fields (a version that does not know them)", () => {
    const withData = JSON.parse(buildJsonExport(input("approved_test_cases", [{ name: "a", value: "b" }])));
    // What an older reader checks: the header, the request title and the test cases. None of them is touched.
    expect(Object.keys(withData)).toEqual(expect.arrayContaining(["header", "request", "testCases"]));
    expect(withData.header.contractVersion).toBe(JSON.parse(buildJsonExport(input("approved_test_cases"))).header.contractVersion);
  });

  it("an older Markdown reader meets only a `## ` heading after the cases: the section ends the case block and adds nothing to it", () => {
    const parsed = parseMarkdownCases(buildMarkdownExport(input("approved_test_cases", [{ name: "pasos", value: "1" }, { name: "usuario", value: "x" }])));
    expect(parsed.blocks).toBe(1);
    expect(parsed.entries).toHaveLength(1);
    const [entry] = parsed.entries;
    // `- pasos: 1` after the heading is NOT a line of the last case.
    expect(entry!.testCase.steps).not.toContain("1");
    expect(parsed.testData).toEqual([{ name: "pasos", value: "1" }, { name: "usuario", value: "x" }]);
  });

  it("the section can come before the cases, and a heading after it ends it", () => {
    const base = makeSavedMarkdown("approved_test_cases", { decisions: { "TC-001": "approved" } });
    const at = base.indexOf("## Casos de prueba");
    const text = `${base.slice(0, at)}## ${EXECUTION_TEST_DATA_HEADING}\n\n- uno: 1\n\n${base.slice(at)}\n## Otra sección\n\n- dos: 2\n`;
    const parsed = parseMarkdownCases(text);
    expect(parsed.testData).toEqual([{ name: "uno", value: "1" }]);
    expect(parsed.entries.length).toBeGreaterThan(0);
  });
});

describe("the Markdown section with a hostile file (X-86, linear time)", () => {
  const withSection = (lines: string[]) => `${makeSavedMarkdown("approved_test_cases", { decisions: { "TC-001": "approved" } })}\n## ${EXECUTION_TEST_DATA_HEADING}\n\n${lines.join("\n")}\n`;

  it("reads hostile values: colons, backticks, backslashes, specials and accents come back as written", () => {
    const hostile = ["a: b: c", "`x`", "\\", "\\\\", "*_|~", "ñ: á", ": ", "<script>alert(1)</script>", "[l](u)", "end\\"];
    const text = withSection(hostile.map((value, index) => `- n${index}: ${escapeMarkdownValue(value)}`));
    const result = parseSavedCases(text, "x.md");
    expect(result.ok && result.load.executionTestData.valid.map((entry) => entry.value)).toEqual(hostile);
  });

  it("counts a huge section without reading past the limit, in well under a second", () => {
    const lines = Array.from({ length: 150_000 }, (_, index) => `- n${index}: ${"v".repeat(5)}`);
    const startedAt = performance.now();
    const parsed = parseMarkdownCases(withSection(lines));
    expect(performance.now() - startedAt).toBeLessThan(1000);
    expect(parsed.testData).toHaveLength(MAX_MARKDOWN_TEST_DATA_LINES);
    expect(parsed.testDataOverflow).toBe(150_000 - MAX_MARKDOWN_TEST_DATA_LINES);
    const result = parseSavedCases(withSection(lines.slice(0, 500)), "x.md");
    expect(result.ok && result.load.executionTestData.valid).toHaveLength(30);
    expect(result.ok && result.load.executionTestData.skipped).toBe(470);
  });

  it("counts a very long line, lines that are not entries and entries with no value, never failing the file", () => {
    const text = withSection([`- largo: ${"x".repeat(30_000)}`, "texto suelto", "> cita", "- sin_valor:", "- sin_dos_puntos", "- ok: bien", "- Mal Nombre: x"]);
    const result = parseSavedCases(text, "x.md");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.load.executionTestData.valid).toEqual([{ name: "ok", value: "bien" }]);
    expect(result.load.executionTestData.skipped).toBe(4);
    expect(result.load.cases).toHaveLength(1);
  });

  it("keeps the case limits: 200 blocks and the case reading are not affected by a section", () => {
    const many = Array.from({ length: 250 }, (_, index) => `### TC-${String(index + 1).padStart(3, "0")}: caso\n\n- Pasos:\n  1. a\n- Resultado esperado: b\n`).join("\n");
    const parsed = parseMarkdownCases(`# Revisión de historia: x\n\n## Casos de prueba\n\n${many}\n## ${EXECUTION_TEST_DATA_HEADING}\n\n- a: 1\n`);
    expect(parsed.blocks).toBe(250);
    expect(parsed.entries).toHaveLength(200);
    expect(parsed.testData).toEqual([{ name: "a", value: "1" }]);
  });
});
