import { describe, expect, it } from "vitest";
import { DecideNextActionRequestSchema, TestCaseSchema, type TestCase } from "@contract";
import { MAX_MARKDOWN_BLOCKS, parseMarkdownCases } from "./savedCasesMarkdown";
import { MAX_SAVED_FILE_BYTES, SAVED_CASES_MESSAGE, describeUnreadable, describeWithoutStatus, detectSavedFormat, parseSavedCases } from "./savedCases";
import { escapeMarkdown } from "./export";
import { makeTestCase } from "../../../test/builders";
import { makeSavedMarkdown } from "../../../test/savedExport";

/** The same shape as a real export of the tool, with synthetic content (not read from any file of the machine). */
const SAMPLE = `# Revisión de historia: Agregar un producto al carrito

> Esta revisión es una propuesta generada por IA.

- Revisor: (no indicado)
- Fecha: 2026-12-18
- Modelo: sample-model
- Versión del contrato: 0\\.5\\.0

## Resumen

- Valoración: Necesita ajustes

## Hallazgos

### F-001: Falta el mínimo

- Estado de la revisión: **Aprobado**
- Fuente: AC\\-1

## Casos de prueba

### TC-001: Mostrar la opción de agregar un producto disponible

- Estado de la revisión: **Aprobado**
- Comentario: (sin comentario)
- Fuentes: AC-1
- Técnica: Basada en criterios de aceptación. Comprueba la visualización indicada.
- Tipo: Positivo
- Prioridad: Alta
- Precondiciones:
  - Hay un usuario ficticio autenticado.
  - El producto de prueba está disponible.
- Datos de prueba:
  - Producto: Auriculares XYZ; precio simulado: 100 unidades monetarias.
- Pasos:
  1. Abrir la página de detalle del producto.
  2. Observar la información y las opciones del producto.
- Resultado esperado: Se muestra el botón «Agregar al carrito».

### TC-002: Confirmar un agregado exitoso

- Estado de la revisión: **Pendiente**
- Comentario: (sin comentario)
- Fuentes: AC-2
- Técnica: Partición de equivalencia. Comprueba la confirmación.
- Tipo: Positivo
- Prioridad: Alta
- Precondiciones:
  - (ninguno)
- Datos de prueba:
  - (ninguno)
- Pasos:
  1. Abrir la página de detalle del producto.
- Resultado esperado: **desconocido**
- Información faltante:
  - No se especifica el texto del mensaje.

### TC-003: Sin línea de estado

- Fuentes: AC-3, Contexto
- Tipo: Negativo
- Prioridad: Baja
- Pasos:
  1. Consultar el carrito.
- Resultado esperado: El carrito está vacío.

## Brechas de cobertura

- Falta (criterio): 1: AC\\-9
`;

const EXECUTION_FIELDS = ["id", "title", "preconditions", "testData", "steps", "expectedResult"] as const;
const pick = (testCase: TestCase) => Object.fromEntries(EXECUTION_FIELDS.map((key) => [key, testCase[key]]));
/** The exporter collapses line breaks and runs of spaces inside a field into one space: that is what must come back. */
const flat = (value: string) => value.replace(/\s+/g, " ").trim();
const flatten = (testCase: TestCase) => ({
  ...testCase,
  title: flat(testCase.title),
  preconditions: testCase.preconditions.map(flat),
  testData: testCase.testData.map(flat),
  steps: testCase.steps.map(flat),
  expectedResult: testCase.expectedResult === null ? null : flat(testCase.expectedResult),
});

describe("parseMarkdownCases: a file shaped like the tool's export (X-58)", () => {
  const parsed = parseMarkdownCases(SAMPLE);

  it("reads one case per `### TC-NNN: title` block of the cases section, and nothing from the other sections", () => {
    expect(parsed.blocks).toBe(3);
    expect(parsed.entries.map((entry) => `${entry.testCase.id}:${entry.decision}`)).toEqual(["TC-001:approved", "TC-003:none"]);
    expect(parsed.title).toBe("Agregar un producto al carrito");
    expect(parsed.model).toBe("sample-model");
  });

  it("reads the labelled lines, the nested bullets and the numbered steps, keeping «» quotes", () => {
    const first = parsed.entries[0]!.testCase;
    expect(first).toMatchObject({
      title: "Mostrar la opción de agregar un producto disponible",
      preconditions: ["Hay un usuario ficticio autenticado.", "El producto de prueba está disponible."],
      testData: ["Producto: Auriculares XYZ; precio simulado: 100 unidades monetarias."],
      steps: ["Abrir la página de detalle del producto.", "Observar la información y las opciones del producto."],
      expectedResult: "Se muestra el botón «Agregar al carrito».",
      sourceRefs: [{ kind: "acceptance_criterion", id: "AC-1" }],
      technique: "acceptance_criteria_based",
      techniqueRationale: "Comprueba la visualización indicada.",
      type: "positive",
      priority: "high",
      reviewStatus: "proposed",
    });
    expect(TestCaseSchema.safeParse(first).success).toBe(true);
  });

  it("gives neutral values to what the block lacks, and a case with no status is read as approved and counted apart (X-59)", () => {
    const bare = parsed.entries[1]!;
    expect(bare.decision).toBe("none");
    expect(bare.testCase).toMatchObject({
      id: "TC-003",
      sourceRefs: [{ kind: "acceptance_criterion", id: "AC-3" }, { kind: "context" }],
      technique: "exploratory",
      techniqueRationale: expect.stringContaining("Markdown"),
      type: "negative",
      priority: "low",
      preconditions: [],
      testData: [],
      missingInformation: [],
    });
  });

  it("ignores pending and rejected blocks without reading them", () => {
    expect(parsed.ignored).toBe(1);
    expect(parsed.unreadable).toBe(0);
  });

  it("an unknown technique, type or priority and a missing source fall back to neutral values that pass the contract", () => {
    const text = [
      "### TC-010: Algo",
      "- Fuentes: ###",
      "- Técnica: Una que no existe. Por qué.",
      "- Tipo: Raro",
      "- Prioridad: Urgentísima",
      "- Pasos:",
      "  1. Hacer algo.",
      "- Resultado esperado: Pasa algo.",
    ].join("\n");
    const [entry] = parseMarkdownCases(text).entries;
    expect(entry!.testCase).toMatchObject({ sourceRefs: [{ kind: "story" }], technique: "exploratory", type: "positive", priority: "medium", expectedResult: "Pasa algo." });
    expect(TestCaseSchema.safeParse(entry!.testCase).success).toBe(true);
  });

  it("an unknown expected result becomes null with its explanation, so the case still passes the contract", () => {
    const text = ["### TC-011: Sin resultado", "- Pasos:", "  1. Hacer algo."].join("\n");
    const [entry] = parseMarkdownCases(text).entries;
    expect(entry!.testCase.expectedResult).toBeNull();
    expect(entry!.testCase.missingInformation).toHaveLength(1);
    expect(TestCaseSchema.safeParse(entry!.testCase).success).toBe(true);
  });

  it("reads provisional cases with what they depend on, and drops the mark when the dependencies are not readable", () => {
    const provisional = ["### TC-012: Depende", "- Provisional: algo", "- Depende de: Q-001, F-002", "- Pasos:", "  1. Hacer algo.", "- Resultado esperado: Algo."].join("\n");
    expect(parseMarkdownCases(provisional).entries[0]!.testCase).toMatchObject({ provisional: true, dependsOn: ["Q-001", "F-002"] });
    const broken = provisional.replace("Q-001, F-002", "nada");
    const [entry] = parseMarkdownCases(broken).entries;
    expect(entry!.testCase.provisional).toBeUndefined();
    expect(TestCaseSchema.safeParse(entry!.testCase).success).toBe(true);
  });
});

describe("blocks that cannot be read (X-60, X-61)", () => {
  const block = (id: string, extra: string[] = []) => [`### ${id}`, ...extra, "- Pasos:", "  1. Un paso.", "- Resultado esperado: Algo.", ""];

  it("counts a block with no steps, with no title and with a bad id, and keeps reading the next ones", () => {
    const text = [
      "### TC-001: Sin pasos",
      "- Pasos:",
      "  - (ninguno)",
      "### TC-002:",
      "- Pasos:",
      "  1. Un paso.",
      "### TC-3: Id corto",
      "- Pasos:",
      "  1. Un paso.",
      "### TC-004 sin dos puntos",
      "- Pasos:",
      "  1. Un paso.",
      ...block("TC-005: Buen caso"),
    ].join("\n");
    const parsed = parseMarkdownCases(text);
    expect(parsed.blocks).toBe(5);
    expect(parsed.unreadable).toBe(4);
    expect(parsed.entries.map((entry) => entry.testCase.id)).toEqual(["TC-005"]);
  });

  it("counts a repeated id and a block that breaks the contract (a field longer than the limit)", () => {
    const long = "x".repeat(2001);
    const text = [...block("TC-001: Uno"), ...block("TC-001: Uno otra vez"), "### TC-002: Largo", "- Pasos:", `  1. ${long}`].join("\n");
    const parsed = parseMarkdownCases(text);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.unreadable).toBe(2);
  });

  it("a block marked pending is ignored even when it could not be read", () => {
    const parsed = parseMarkdownCases(["### TC-001: Roto", "- Estado de la revisión: **Rechazado**", "- Pasos:", "  - (ninguno)"].join("\n"));
    expect(parsed).toMatchObject({ blocks: 1, ignored: 1, unreadable: 0, entries: [] });
  });

  it("never throws and never returns a case that fails the contract, whatever it is given", () => {
    for (const text of ["", "###", "### TC-", "### TC-001:", "- Pasos:", "\u0000\u0001### TC-001: x", "### TC-001: x\r\n- Pasos:\r\n  1. y\r\n"]) {
      const parsed = parseMarkdownCases(text);
      expect(parsed.entries.every((entry) => TestCaseSchema.safeParse(entry.testCase).success)).toBe(true);
    }
  });
});

describe("round trip with the tool's own Markdown export (AC-X34)", () => {
  const hard = (id: string, overrides: Partial<TestCase> = {}): TestCase =>
    makeTestCase(id, {
      title: "Precio *final* con `descuento` y_guion_bajo | tabla (1) [a] {b} <c> ~d~ &e #f !g",
      preconditions: ["Línea con \\ barra invertida y «comillas» angulares", "- empieza con guion", "1. empieza con número", "+ más y = igual"],
      testData: ["Usuario: ana_perez; clave: **** | otra", "Importe: 100.00 € (IVA incluido)"],
      steps: ["Escribir `{{usuario}}` en el campo", "Pulsar «Pagar» *dos* veces", "Revisar la página\ncon salto de línea y   espacios\tmúltiples"],
      expectedResult: "Se muestra «Pago aceptado» y el total #1 de 100.00 € — acentos: áéíóúñü",
      ...overrides,
    });
  const cases = [
    hard("TC-001"),
    hard("TC-002", { title: "Este queda pendiente" }),
    hard("TC-003", { title: "Este se rechaza" }),
    hard("TC-004", { title: "Segundo aprobado", steps: ["Un único paso con \\*asterisco\\* literal"], expectedResult: "Resultado con `código` y [enlace](x)" }),
    hard("TC-005", { expectedResult: null, missingInformation: ["No se sabe el resultado."] }),
  ];
  const decisions = { "TC-001": "approved", "TC-002": "pending", "TC-003": "rejected", "TC-004": "approved", "TC-005": "approved" } as const;

  it("brings back the approved cases equal to the originals on every field the execution uses, and ignores the others", () => {
    const text = makeSavedMarkdown("full", { testCases: cases, decisions });
    // The special characters really were escaped by the exporter (otherwise the test proves nothing).
    expect(text).toContain(escapeMarkdown(cases[0]!.title));
    expect(text).toContain("\\*final\\*");

    const result = parseSavedCases(text, "revision.md");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.load).toMatchObject({ format: "markdown", scope: null, ignored: 2, unreadable: 0, withoutStatus: 0, sourceModel: "test-model" });
    expect(result.load.cases.map((item) => item.id)).toEqual(["TC-001", "TC-004", "TC-005"]);
    const originals = [cases[0]!, cases[3]!, cases[4]!].map(flatten);
    expect(result.load.cases.map(pick)).toEqual(originals.map(pick));
    expect(result.load.cases.every((item) => TestCaseSchema.safeParse(item).success)).toBe(true);
    // The other fields the file carries are read too.
    expect(result.load.cases[0]).toMatchObject({ technique: "equivalence_partitioning", type: "positive", priority: "medium", sourceRefs: [{ kind: "acceptance_criterion", id: "AC-1" }] });
    expect(result.load.cases[2]).toMatchObject({ expectedResult: null, missingInformation: ["No se sabe el resultado."] });
  });

  it("works for the approved-only scope and for cases the person edited", () => {
    const text = makeSavedMarkdown("approved_test_cases", { testCases: cases, decisions });
    const result = parseSavedCases(text, "casos-aprobados.md");
    expect(result.ok && result.load.cases.map((item) => item.id)).toEqual(["TC-001", "TC-004", "TC-005"]);
  });

  it("what it loads is what the execution asks the agent about: the decision request accepts it", () => {
    const result = parseSavedCases(makeSavedMarkdown("full", { testCases: cases, decisions }), "x.md");
    if (!result.ok) throw new Error(result.message);
    const request = DecideNextActionRequestSchema.safeParse({
      testCase: result.load.cases[0],
      placeholders: [],
      observation: { url: "https://example.com/", title: "Example", snapshot: "URL: https://example.com/" },
      history: [],
      remainingActions: 25,
      progress: { done: [], current: null, next: 1, total: result.load.cases[0]!.steps.length, obstaclesUsed: 0 },
      dataAuthorization: { classification: "synthetic" },
    });
    expect(request.success).toBe(true);
  });

  it("says that every case is pending or rejected when none is approved", () => {
    const text = makeSavedMarkdown("full", { testCases: cases, decisions: { "TC-001": "pending", "TC-002": "rejected", "TC-003": "rejected", "TC-004": "pending", "TC-005": "pending" } });
    expect(parseSavedCases(text, "x.md")).toEqual({ ok: false, code: "no_approved", message: SAVED_CASES_MESSAGE.no_approved(5) });
  });
});

describe("which reader a file gets (X-58)", () => {
  it.each([
    ["a file that starts with { is JSON, whatever its name", '  {"a":1}', "casos.md", "json"],
    ["an array is JSON", "[1]", "casos.markdown", "json"],
    [".md is Markdown", "# Hola", "casos.md", "markdown"],
    [".markdown is Markdown", "# Hola", "CASOS.MARKDOWN", "markdown"],
    [".json is JSON", "### TC-001: x", "casos.json", "json"],
    ["no name and a case heading is Markdown", "# t\n\n### TC-001: x", undefined, "markdown"],
    ["no name and anything else is JSON", "esto no es json {", undefined, "json"],
  ])("%s", (_label, text, name, expected) => {
    expect(detectSavedFormat(text, name)).toBe(expected);
  });
});

describe("files that cannot be used (X-60, AC-X34)", () => {
  const CANARY = "CANARY-CONTENT-77";

  it.each([
    ["an empty file", "", "a.md", "empty", SAVED_CASES_MESSAGE.empty],
    ["only blanks", " \n\t ", "a.md", "empty", SAVED_CASES_MESSAGE.empty],
    ["a Markdown with no case block", `# ${CANARY}\n\nTexto cualquiera.\n- Pasos:\n  1. algo`, "a.md", "not_markdown", SAVED_CASES_MESSAGE.not_markdown],
    ["a Markdown whose blocks are all unreadable", `### TC-001: ${CANARY}\n- Pasos:\n  - (ninguno)`, "a.md", "not_markdown", SAVED_CASES_MESSAGE.not_markdown],
    ["garbage with a .md name", `\u0001\u0002 ${CANARY} \ufffd`, "a.md", "not_markdown", SAVED_CASES_MESSAGE.not_markdown],
    ["broken JSON that starts with {", `{"x": "${CANARY}"`, "a.md", "not_json", SAVED_CASES_MESSAGE.not_json],
  ])("%s says so in Spanish and does not echo the content", (_label, text, name, code, message) => {
    const result = parseSavedCases(text, name);
    expect(result).toEqual({ ok: false, code, message });
    if (!result.ok) expect(result.message).not.toContain(CANARY);
  });

  it("names the headings that are expected, and the size limit mentions both formats", () => {
    expect(SAVED_CASES_MESSAGE.not_markdown).toContain("### TC-001: título");
    expect(SAVED_CASES_MESSAGE.not_markdown).toContain("Pasos");
    expect(SAVED_CASES_MESSAGE.not_markdown).toContain("Resultado esperado");
    expect(SAVED_CASES_MESSAGE.too_large).toContain("1 MB");
    expect(SAVED_CASES_MESSAGE.too_large).toContain("Markdown");
    expect(MAX_SAVED_FILE_BYTES).toBe(1_048_576);
  });

  it("counts, without echoing anything, what was loaded without a status and what could not be read", () => {
    const text = ["# Revisión de historia: T", "### TC-001: Uno", "- Pasos:", "  1. A.", "### TC-002: Dos", "- Estado de la revisión: **Aprobado**", "- Pasos:", "  1. B.", "### TC-003: Roto", "- Pasos:", "  - (ninguno)"].join("\n");
    const result = parseSavedCases(text, "a.md");
    expect(result.ok && result.load).toMatchObject({ withoutStatus: 1, unreadable: 1, ignored: 0 });
    expect(result.ok && result.load.cases.map((item) => item.id)).toEqual(["TC-001", "TC-002"]);
    expect(describeWithoutStatus(1)).toBe("1 caso cargado por no tener estado de revisión (se tratan como aprobados porque usted eligió subir el archivo)");
    expect(describeWithoutStatus(2)).toContain("2 casos cargados por no tener estado");
    expect(describeUnreadable(1)).toBe("1 bloque no se pudo leer y se omitió");
    expect(describeUnreadable(3)).toBe("3 bloques no se pudieron leer y se omitieron");
  });

  it("falls back to a neutral title when the file has none", () => {
    const result = parseSavedCases("### TC-001: Uno\n- Pasos:\n  1. A.", "a.md");
    expect(result.ok && result.load.title).toContain("Markdown");
    expect(result.ok && result.load.sourceModel).toBeNull();
  });
});

describe("an untrusted file of up to 1 MB is read in linear time", () => {
  const time = <T>(work: () => T): { value: T; ms: number } => {
    const start = performance.now();
    const value = work();
    return { value, ms: performance.now() - start };
  };
  const LIMIT_MS = 1500;

  it("a single line of almost 1 MB, with and without characters that look like escapes", () => {
    for (const filler of ["a", "\\*", "\\\\\\", "*_*_", " ".repeat(1)]) {
      const text = `### TC-001: ${filler.repeat(Math.floor(1_000_000 / filler.length))}\n- Pasos:\n  1. Un paso.`;
      const { value, ms } = time(() => parseSavedCases(text, "a.md"));
      expect(ms).toBeLessThan(LIMIT_MS);
      expect(value.ok).toBe(false);
    }
  });

  it("more than 200 blocks: the first 200 are read and the rest are counted as unreadable", () => {
    const block = (index: number) => `### TC-${String(index).padStart(3, "0")}: Caso ${index}\n- Pasos:\n  1. Un paso.\n- Resultado esperado: Algo.\n`;
    const text = Array.from({ length: 1200 }, (_, index) => block(index + 1)).join("\n");
    const { value, ms } = time(() => parseMarkdownCases(text));
    expect(ms).toBeLessThan(LIMIT_MS);
    expect(value.blocks).toBe(1200);
    expect(value.entries).toHaveLength(MAX_MARKDOWN_BLOCKS);
    expect(value.unreadable).toBe(1200 - MAX_MARKDOWN_BLOCKS);
  });

  it("very deep nested bullets and a huge number of items in one list", () => {
    const deep = Array.from({ length: 5000 }, (_, depth) => `${" ".repeat(2 + (depth % 400))}- nivel ${depth}`).join("\n");
    const text = `### TC-001: Profundo\n- Datos de prueba:\n${deep}\n- Pasos:\n  1. Un paso.\n- Resultado esperado: Algo.`;
    const { value, ms } = time(() => parseMarkdownCases(text));
    expect(ms).toBeLessThan(LIMIT_MS);
    // More than 100 items in a list is not one of our cases.
    expect(value.entries).toHaveLength(0);
    expect(value.unreadable).toBe(1);
  });

  it("a megabyte of blank lines and of heading-like noise", () => {
    for (const text of ["\n".repeat(1_000_000), "###\n".repeat(250_000), "- - - - - -\n".repeat(80_000), "#".repeat(1_000_000)]) {
      const { ms } = time(() => parseSavedCases(text, "a.md"));
      expect(ms).toBeLessThan(LIMIT_MS);
    }
  });
});
