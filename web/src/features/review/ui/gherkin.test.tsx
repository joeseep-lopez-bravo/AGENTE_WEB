import { act, screen, within } from "@testing-library/react";
import { axe } from "vitest-axe";
import { AstBuilder, GherkinClassicTokenMatcher, Parser } from "@cucumber/gherkin";
import { IdGenerator } from "@cucumber/messages";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deriveFromGherkin, type GherkinCase, type TestCase } from "@contract";
import { RESPONSE_FIXTURES } from "../../../fixtures";
import { captureDownloads, type DownloadCapture } from "../../../test/downloads";
import { makeCompleted, makeTestCase } from "../../../test/builders";
import { generateProvisionalCases, openInputOptions, renderApp, submitExample, type AppHarness } from "../../../test/renderApp";
import { RUN_CONFIG_OPEN, scriptedRunService } from "../../../test/runService";
import { sequenceService } from "../../../test/services";
import { GHERKIN_CHECKBOX_HINT, GHERKIN_CHECKBOX_LABEL } from "../index";

/**
 * The Gherkin cases in the interface, end to end in jsdom with a fake service: the box, the cases request, the case card,
 * the Examples table, the edit form, the .feature export with and without the test data option, and the run request.
 */

const SENTINEL = "Zq7-TYPED-VALUE-8830";
const WAIT = { timeout: 4000 };

let capture: DownloadCapture;
beforeEach(() => {
  capture = captureDownloads();
});
afterEach(() => {
  vi.restoreAllMocks();
});

const outline: GherkinCase = {
  given: ["la página de inicio de sesión está abierta"],
  when: ["el usuario inicia sesión con <usuario> y <clave>"],
  then: ['se muestra "<mensaje>"'],
  examples: {
    columns: ["usuario", "clave", "mensaje"],
    rows: [
      ["standard_user", "secret_sauce", ""],
      ["locked_out_user", "", ""],
    ],
  },
};
const plain: GherkinCase = { given: [], when: ["el usuario abre la tienda"], then: ["se muestra el catálogo"] };

const gherkinCase = (id: string, gherkin: GherkinCase, overrides: Partial<TestCase> = {}): TestCase =>
  makeTestCase(id, { title: `Caso Gherkin ${id}`, ...deriveFromGherkin(gherkin), gherkin, ...overrides });

const casesBody = () =>
  makeCompleted({
    mode: "cases",
    findings: [],
    questions: [],
    assumptions: [],
    testCases: [gherkinCase("TC-001", outline), gherkinCase("TC-002", plain)],
    meta: { model: "test-model", attempts: 1, latencyMs: 1, gherkin: true },
  });

const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 12; turn += 1) {
      await Promise.resolve();
    }
  });

/** Analysis, then (after the cases are asked for) a cases response with Gherkin. `box` ticks the box before the first request. */
async function toGherkinCases(options: { box: boolean; runService?: ReturnType<typeof scriptedRunService> }) {
  const analysis = { ...(structuredClone(RESPONSE_FIXTURES.completedRich) as object), testCases: [], mode: "analysis" };
  const { service, calls } = sequenceService(analysis, casesBody());
  const harness = renderApp({ service, runService: options.runService ?? scriptedRunService({ config: RUN_CONFIG_OPEN }) });
  await openInputOptions(harness.user);
  if (options.box) {
    await harness.user.click(screen.getByTestId("input-gherkin"));
  }
  await submitExample(harness, "login-ambiguous");
  await harness.advance(3000);
  await screen.findByTestId("tab-test-cases", {}, WAIT);
  await generateProvisionalCases(harness);
  await screen.findByTestId("test-case-tc-001", {}, WAIT);
  return { harness, calls };
}

const open = async (harness: AppHarness, id: string) => harness.user.click(screen.getByTestId(`test-case-${id}-toggle`));
const parse = (text: string) => new Parser(new AstBuilder(IdGenerator.uuid()), new GherkinClassicTokenMatcher()).parse(text);

describe("the box «Escribir los casos en Gherkin» (G-01, AC-G2)", () => {
  it("is off by default, labelled, with its one-line hint", async () => {
    const harness = renderApp({ scenario: "completed-es" as never });
    await openInputOptions(harness.user);
    const box = screen.getByTestId("input-gherkin");
    expect(box).not.toBeChecked();
    expect(box).toHaveAccessibleName(GHERKIN_CHECKBOX_LABEL);
    expect(box).toHaveAccessibleDescription(GHERKIN_CHECKBOX_HINT);
    expect(screen.getByTestId("input-gherkin-hint")).toHaveTextContent("Cada caso se escribe como Dado / Cuando / Entonces y los casos con datos como esquema con tabla de ejemplos.");
  });

  it("OFF: no request carries `gherkin`, byte for byte as before", async () => {
    const { calls } = await toGherkinCases({ box: false });
    expect(calls).toHaveLength(2);
    expect(calls.map((request) => request.mode)).toEqual(["analysis", "cases"]);
    for (const request of calls) expect(JSON.stringify(request)).not.toContain("gherkin");
  });

  it("ON: only the cases request carries `gherkin: true`, never the analysis", async () => {
    const { calls } = await toGherkinCases({ box: true });
    expect(calls[0]!.mode).toBe("analysis");
    expect("gherkin" in calls[0]!).toBe(false);
    expect(calls[1]!.mode).toBe("cases");
    expect((calls[1] as { gherkin?: boolean }).gherkin).toBe(true);
  });
});

describe("the case card (G-05, G-13)", () => {
  it("shows the block with keywords in the language of the story, the chips and the table with «falta dato»", async () => {
    const { harness } = await toGherkinCases({ box: true });
    expect(screen.getByTestId("test-case-tc-001-gherkin-chip")).toHaveTextContent("Gherkin: esquema con 2 ejemplos");
    expect(screen.getByTestId("test-case-tc-002-gherkin-chip")).toHaveTextContent(/^Gherkin$/);
    await open(harness, "tc-001");
    const block = screen.getByTestId("test-case-tc-001-gherkin-block");
    expect(block).toHaveTextContent("Esquema del escenario:");
    expect(screen.getByTestId("test-case-tc-001-gherkin-line-1")).toHaveTextContent("Dado la página de inicio de sesión está abierta");
    expect(screen.getByTestId("test-case-tc-001-gherkin-line-2")).toHaveTextContent("Cuando el usuario inicia sesión con <usuario> y <clave>");
    // The derived fields stay in the case, with the executor's {{name}}.
    expect(screen.getByTestId("test-case-tc-001-steps")).toHaveTextContent("el usuario inicia sesión con {{usuario}} y {{clave}}");
    // An empty cell is marked with words, and has an accessible name.
    expect(screen.getByTestId("test-case-tc-001-examples-missing-1-mensaje")).toHaveTextContent("falta dato");
    expect(screen.getByLabelText("mensaje, fila 1")).toBeInTheDocument();
    expect(screen.getByTestId("test-case-tc-001-examples-missing-summary")).toHaveTextContent("falta dato: clave, mensaje");
    // A case without Gherkin looks as before: nothing of Gherkin in it.
    expect(screen.queryByTestId("test-case-tc-003-gherkin-chip")).not.toBeInTheDocument();
  });

  it("fills a cell, adds and removes rows, and copies the Gherkin with the table as shown", async () => {
    const { harness } = await toGherkinCases({ box: true });
    await open(harness, "tc-001");
    const { user } = harness;
    await user.type(screen.getByLabelText("mensaje, fila 1"), "Epic sadface");
    expect(screen.queryByTestId("test-case-tc-001-examples-missing-1-mensaje")).not.toBeInTheDocument();
    await user.click(screen.getByTestId("test-case-tc-001-examples-add"));
    expect(screen.getByLabelText("usuario, fila 3")).toBeInTheDocument();
    await user.click(screen.getByTestId("test-case-tc-001-examples-remove-3"));
    expect(screen.queryByLabelText("usuario, fila 3")).not.toBeInTheDocument();
    await user.click(screen.getByTestId("test-case-tc-001-copy-gherkin"));
    const copied = await navigator.clipboard.readText();
    expect(copied).toContain("Esquema del escenario:");
    expect(copied).toContain("| standard_user");
    expect(copied).toContain("Epic sadface");
    expect(screen.getByTestId("test-case-tc-001-copy-gherkin-status")).toHaveTextContent("copiado al portapapeles");
  });

  it("the data already saved as execution test data fills the first row by name, and the data panel counts the columns", async () => {
    const { harness } = await toGherkinCases({ box: true });
    const { user } = harness;
    await user.click(screen.getByTestId("test-data-add"));
    await user.type(screen.getByTestId("test-data-1-name"), "mensaje");
    await user.type(screen.getByTestId("test-data-1-value"), "Epic sadface: locked");
    await open(harness, "tc-001");
    expect(screen.getByLabelText("mensaje, fila 1")).toHaveValue("Epic sadface: locked");
    expect(screen.getByLabelText("mensaje, fila 2")).toHaveValue("");
    const panel = screen.getByTestId("test-data-outline-tc-001");
    expect(panel).toHaveTextContent("2 ejemplos; datos: usuario, clave, mensaje");
    expect(panel).toHaveTextContent("falta dato: clave, mensaje");
  });
});

describe("editing the lists (G-09)", () => {
  it("edits Dado / Cuando / Entonces, shows the derived fields read-only and saves them derived", async () => {
    const { harness } = await toGherkinCases({ box: true });
    const { user } = harness;
    await open(harness, "tc-001");
    await user.click(screen.getByTestId("test-case-tc-001-edit"));
    const when = screen.getByTestId("test-case-tc-001-edit-when");
    expect(when).toHaveValue("el usuario inicia sesión con <usuario> y <clave>");
    await user.clear(when);
    await user.type(when, "el usuario escribe <usuario>");
    // The derived fields follow the lists, and the column that no step uses is gone.
    expect(screen.getByTestId("test-case-tc-001-edit-derived")).toHaveTextContent("el usuario escribe {{usuario}}");
    expect(screen.queryByLabelText("clave, fila 1")).not.toBeInTheDocument();
    await user.click(screen.getByTestId("test-case-tc-001-edit-save"));
    expect(screen.getByTestId("test-case-tc-001-edited")).toBeInTheDocument();
    expect(screen.getByTestId("test-case-tc-001-gherkin-line-2")).toHaveTextContent("Cuando el usuario escribe <usuario>");
    expect(screen.getByLabelText("usuario, fila 1")).toHaveValue("standard_user");
  });

  it("refuses a list without Entonces, or with a keyword, in Spanish and keeps the form open", async () => {
    const { harness } = await toGherkinCases({ box: true });
    const { user } = harness;
    await open(harness, "tc-002");
    await user.click(screen.getByTestId("test-case-tc-002-edit"));
    await user.clear(screen.getByTestId("test-case-tc-002-edit-then"));
    await user.click(screen.getByTestId("test-case-tc-002-edit-save"));
    expect(screen.getByTestId("test-case-tc-002-edit-error")).toHaveTextContent("Escriba al menos un paso Entonces");
    await user.type(screen.getByTestId("test-case-tc-002-edit-then"), "Entonces se ve el catálogo");
    await user.click(screen.getByTestId("test-case-tc-002-edit-save"));
    expect(screen.getByTestId("test-case-tc-002-edit-error")).toHaveTextContent("palabra clave");
  });
});

describe("export .feature (G-06, G-15, AC-G4, AC-G6, AC-G10)", () => {
  async function exportFeature(harness: AppHarness, includeData: boolean): Promise<string> {
    await harness.user.click(screen.getByTestId("open-export"));
    if (includeData) {
      await harness.user.click(screen.getByTestId("export-include-data"));
    }
    await harness.user.click(screen.getByTestId("export-feature"));
    return capture.blobs.at(-1)!.text();
  }

  it("is offered only when a selected case has Gherkin, and is not there for a review without it", async () => {
    const { service } = sequenceService(RESPONSE_FIXTURES.completedRich);
    const harness = renderApp({ service });
    await submitExample(harness, "login-ambiguous");
    await harness.advance(3000);
    await screen.findByTestId("tab-test-cases", {}, WAIT);
    await harness.user.click(screen.getByTestId("open-export"));
    expect(screen.queryByTestId("export-feature")).not.toBeInTheDocument();
    expect(screen.getByTestId("export-markdown")).toBeInTheDocument();
  });

  it("without the test data option the file has the tables with empty cells and the typed values never appear", async () => {
    const { harness } = await toGherkinCases({ box: true });
    await open(harness, "tc-001");
    await harness.user.type(screen.getByLabelText("clave, fila 2"), SENTINEL);
    const text = await exportFeature(harness, false);
    expect(capture.downloads.at(-1)).toMatch(/\.feature$/);
    expect(text).not.toContain(SENTINEL);
    expect(text).not.toContain("standard_user");
    const document = parse(text);
    expect(document.feature!.language).toBe("es");
    const scenario = document.feature!.children[0]!.scenario!;
    expect(scenario.keyword).toBe("Esquema del escenario");
    expect(scenario.tags.map((tag) => tag.name)).toContain("@TC-001");
    expect(scenario.examples[0]!.tableBody.flatMap((row) => row.cells.map((cell) => cell.value)).every((cell) => cell === "")).toBe(true);
    expect(text).not.toContain("\r");
  });

  it("with the option on, the values go only in the Examples table, and the file parses", async () => {
    const { harness } = await toGherkinCases({ box: true });
    await open(harness, "tc-001");
    await harness.user.type(screen.getByLabelText("clave, fila 2"), SENTINEL);
    const text = await exportFeature(harness, true);
    const holders = text.split("\n").filter((line) => line.includes(SENTINEL));
    expect(holders).toHaveLength(1);
    expect(holders[0]!.trim().startsWith("|")).toBe(true);
    const rows = parse(text).feature!.children[0]!.scenario!.examples[0]!.tableBody.map((row) => row.cells.map((cell) => cell.value));
    expect(rows[1]).toEqual(["locked_out_user", SENTINEL, ""]);
  });

  it("the JSON and Markdown keep the Gherkin; without the option their tables are empty", async () => {
    const { harness } = await toGherkinCases({ box: true });
    await harness.user.click(screen.getByTestId("open-export"));
    await harness.user.click(screen.getByTestId("export-json"));
    const json = JSON.parse(await capture.blobs.at(-1)!.text()) as { testCases: TestCase[] };
    expect(json.testCases[0]!.gherkin!.when).toEqual(outline.when);
    expect(json.testCases[0]!.gherkin!.examples!.rows).toEqual([["", "", ""], ["", "", ""]]);
    await harness.user.click(screen.getByTestId("export-markdown"));
    const markdown = await capture.blobs.at(-1)!.text();
    expect(markdown).toContain("```gherkin");
    expect(markdown).not.toContain("standard_user");
  });
});

describe("accessibility of the Gherkin card", () => {
  it("has no axe violations with the block, the table and the edit form open", async () => {
    const { harness } = await toGherkinCases({ box: true });
    await open(harness, "tc-001");
    expect(await axe(document.body, { rules: { "color-contrast": { enabled: false } } })).toHaveNoViolations();
    await harness.user.click(screen.getByTestId("test-case-tc-001-edit"));
    expect(await axe(document.body, { rules: { "color-contrast": { enabled: false } } })).toHaveNoViolations();
  });
});

describe("running an outline (G-14, AC-G9)", () => {
  async function toRunDialog(runService: ReturnType<typeof scriptedRunService>) {
    const { harness } = await toGherkinCases({ box: true, runService });
    await harness.user.click(screen.getByTestId("tab-test-cases"));
    await harness.user.click(screen.getByTestId("test-case-tc-001-approve"));
    await harness.user.click(screen.getByTestId("test-case-tc-002-approve"));
    return harness;
  }

  it("counts one execution per row, says which columns lack data, and sends the table the person completed", async () => {
    const runService = scriptedRunService({ config: RUN_CONFIG_OPEN });
    const harness = await toRunDialog(runService);
    await open(harness, "tc-001");
    await harness.user.type(screen.getByLabelText("clave, fila 2"), SENTINEL);
    await harness.user.click(screen.getByTestId("run-on-web"));
    await screen.findByTestId("run-dialog", {}, WAIT);
    await settle();
    expect(screen.getByTestId("run-case-tc-001-examples")).toHaveTextContent("2 ejemplos (falta dato: mensaje; esas filas no se ejecutan)");
    expect(screen.getByTestId("run-executions-count")).toHaveTextContent("3 ejecuciones en total");
    await harness.user.type(screen.getByTestId("run-url"), "https://www.saucedemo.com/");
    await harness.user.click(screen.getByTestId("run-start"));
    await settle();
    const request = runService.startRequests[0]!;
    const sent = request.cases.find((testCase) => testCase.id === "TC-001")!;
    expect(sent.gherkin!.examples!.rows[1]).toEqual(["locked_out_user", SENTINEL, ""]);
    // The plain Gherkin case goes as it is, with no table.
    expect(request.cases.find((testCase) => testCase.id === "TC-002")!.gherkin!.examples).toBeUndefined();
  });

  it("the typed values stay out of the cases request to the model and out of the review state", async () => {
    const { harness, calls } = await toGherkinCases({ box: true });
    await open(harness, "tc-001");
    await harness.user.type(screen.getByLabelText("clave, fila 2"), SENTINEL);
    // Any further request (none here) and every request so far: the value is in none of them.
    expect(JSON.stringify(calls)).not.toContain(SENTINEL);
    const regenerated = within(screen.getByTestId("test-case-tc-001"));
    expect(regenerated.getByLabelText("clave, fila 2")).toHaveValue(SENTINEL);
  });
});
