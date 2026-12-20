import { act, screen, within } from "@testing-library/react";
import { axe } from "vitest-axe";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReviewService } from "../index";
import { captureDownloads } from "../../../test/downloads";
import { makeSavedExport, makeSavedMarkdown, withHeader } from "../../../test/savedExport";
import { makeTestCase } from "../../../test/builders";
import { RUN_CONFIG_OPEN, RUN_ID, makeFinishedSnapshot, makeRunSnapshot, scriptedRunService, type ScriptedRunService } from "../../../test/runService";
import { renderApp, tabTo, type AppHarness } from "../../../test/renderApp";
import { SAVED_CASES_MESSAGE, MAX_SAVED_FILE_BYTES } from "../index";

const AXE_OPTIONS = { rules: { "color-contrast": { enabled: false } } };
const SENTINEL = "Zq7-SENTINEL-value";
// Two approved (TC-001, TC-003), one rejected: the file keeps all three, the screen loads two.
const MIXED = { "TC-001": "approved", "TC-002": "rejected", "TC-003": "approved" } as const;

afterEach(() => {
  vi.restoreAllMocks();
});

/** A `ReviewService` that fails the test if anything calls it: the saved-cases path must never need the model. */
function untouchedReviewService() {
  const review = vi.fn();
  const improve = vi.fn();
  const verify = vi.fn();
  return { service: { review, improve, verify } as unknown as ReviewService, review, improve, verify };
}

const jsonFile = (text: string, name = "casos.json") => new File([text], name, { type: "application/json" });

async function settle(): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < 12; turn += 1) {
      await Promise.resolve();
    }
  });
}

async function tick(harness: AppHarness, ms: number): Promise<void> {
  await harness.advance(ms);
  await settle();
}

async function upload(harness: AppHarness, file: File): Promise<void> {
  await harness.user.upload(screen.getByTestId("saved-cases-file"), file);
  await settle();
}

/** The run service of these tests: the run is going on for two polls and then it is over. */
const endingRunService = (): ScriptedRunService =>
  scriptedRunService({
    config: RUN_CONFIG_OPEN,
    getRun: (call) => ({ ok: true, run: call < 3 ? makeRunSnapshot() : makeFinishedSnapshot() }),
  });

async function loadAndOpenDialog(harness: AppHarness): Promise<void> {
  await upload(harness, jsonFile(makeSavedExport("full", { decisions: MIXED })));
  await harness.user.click(screen.getByTestId("saved-run"));
  await settle();
}

describe("Ejecutar casos guardados: the entry (X-33)", () => {
  it("is offered on the entry screen next to the examples and the import, with a labelled field that takes JSON and Markdown (X-58)", () => {
    renderApp();
    const entry = screen.getByTestId("saved-cases-entry");
    expect(within(entry).getByRole("heading", { name: "Ejecutar casos guardados" })).toBeInTheDocument();
    const field = screen.getByTestId("saved-cases-file");
    expect(field).toHaveAccessibleName("Archivo JSON o Markdown de casos exportados por el Agente QA");
    expect(field).toHaveAttribute("accept", ".json,.md,.markdown,text/markdown,application/json");
  });

  it("loads the approved cases without any review, improvement, verification or model call (AC-X15, X-35)", async () => {
    const { service, review, improve, verify } = untouchedReviewService();
    const harness = renderApp({ service, runService: endingRunService() });
    await upload(harness, jsonFile(makeSavedExport("full", { decisions: MIXED })));

    expect(screen.getByTestId("screen-saved-cases")).toBeInTheDocument();
    expect(screen.getByTestId("saved-heading")).toHaveFocus();
    expect(screen.queryByTestId("screen-input")).not.toBeInTheDocument();
    expect(screen.getByTestId("saved-title")).toHaveTextContent("Checkout discounts");
    expect(screen.getByTestId("saved-model-source")).toHaveTextContent("test-model");
    expect(screen.getByTestId("saved-counts")).toHaveTextContent("2 aprobados cargados, 1 ignorado (pendientes o rechazados)");
    const rows = screen.getAllByTestId(/^saved-case-tc-\d+$/);
    // Each row shows the id, the title and how many steps the case has, so the person knows what runs.
    expect(rows.map((row) => row.textContent?.slice(0, 20))).toEqual(["TC-001 · Case TC-001", "TC-003 · Case TC-003"]);
    expect(screen.getByTestId("saved-case-tc-001-steps")).toHaveTextContent("2 pasos");
    expect(screen.getByTestId("live-region")).toHaveTextContent("Se cargaron 2 casos aprobados desde el archivo.");

    // The same dialog of the review, with these cases and only these.
    await harness.user.click(screen.getByTestId("saved-run"));
    await settle();
    expect(screen.getByTestId("run-dialog")).toBeInTheDocument();
    expect(within(screen.getByTestId("run-cases")).getAllByRole("checkbox")).toHaveLength(2);
    expect(screen.queryByTestId("run-case-tc-002")).not.toBeInTheDocument();
    expect(review).not.toHaveBeenCalled();
    expect(improve).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
  });

  it("an export with only approved cases loads the same way and ignores nothing", async () => {
    const harness = renderApp({ runService: endingRunService() });
    await upload(harness, jsonFile(makeSavedExport("approved_test_cases", { decisions: MIXED })));
    expect(screen.getByTestId("saved-counts")).toHaveTextContent("2 aprobados cargados, 0 ignorados");
  });
});

const mdFile = (text: string, name = "casos.md") => new File([text], name, { type: "text/markdown" });

describe("a Markdown file of the tool's own export (X-58 to X-61, AC-X34 to AC-X37)", () => {
  const sampleCases = [
    makeTestCase("TC-001", { title: "Precio *final* con `código` | y «comillas»", steps: ["Abrir «Inicio».", "Pulsar `Pagar`."], expectedResult: "Se muestra «Pago aceptado»." }),
    makeTestCase("TC-002", { title: "Este queda pendiente" }),
    makeTestCase("TC-003", { title: "Este se rechaza" }),
  ];
  const decisions = { "TC-001": "approved", "TC-002": "pending", "TC-003": "rejected" } as const;
  const markdown = () => makeSavedMarkdown("full", { testCases: sampleCases, decisions });

  it("loads the approved cases to the same run dialog, with no review, improvement, verification or model call (AC-X37)", async () => {
    const { service, review, improve, verify } = untouchedReviewService();
    const runService = endingRunService();
    const harness = renderApp({ service, runService });
    await upload(harness, mdFile(markdown()));

    expect(screen.getByTestId("screen-saved-cases")).toBeInTheDocument();
    expect(screen.getByTestId("saved-title")).toHaveTextContent("Checkout discounts");
    expect(screen.getByTestId("saved-model-source")).toHaveTextContent("test-model");
    expect(screen.getByTestId("saved-counts")).toHaveTextContent("1 aprobado cargado, 2 ignorados (pendientes o rechazados)");
    expect(screen.queryByTestId("saved-without-status")).not.toBeInTheDocument();
    expect(screen.queryByTestId("saved-unreadable")).not.toBeInTheDocument();
    // The title comes back as the person wrote it, with the exporter's escaping undone.
    expect(screen.getAllByTestId(/^saved-case-tc-\d+-title$/).map((row) => row.textContent)).toEqual(["Precio *final* con `código` | y «comillas»"]);

    await harness.user.click(screen.getByTestId("saved-run"));
    await settle();
    expect(screen.getByTestId("run-dialog")).toBeInTheDocument();
    expect(within(screen.getByTestId("run-cases")).getAllByRole("checkbox")).toHaveLength(1);
    await harness.user.type(screen.getByTestId("run-url"), "https://www.ejemplo.com/");
    await harness.user.click(screen.getByTestId("run-start"));
    await tick(harness, 0);
    // The run starts with the case read from the file, exactly as the contract describes it, and nothing else was called.
    expect(runService.startRequests).toHaveLength(1);
    expect(runService.startRequests[0]!.cases.map((item) => item.id)).toEqual(["TC-001"]);
    expect(runService.startRequests[0]!.cases[0]).toMatchObject({ title: "Precio *final* con `código` | y «comillas»", steps: ["Abrir «Inicio».", "Pulsar `Pagar`."], expectedResult: "Se muestra «Pago aceptado»." });
    expect(review).not.toHaveBeenCalled();
    expect(improve).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
  });

  it("a case with no status is loaded as approved and the summary says how many; a block that cannot be read is counted", async () => {
    const text = [
      "# Revisión de historia: Casos a mano",
      "",
      "## Casos de prueba",
      "",
      "### TC-001: Sin estado",
      "- Pasos:",
      "  1. Abrir la página.",
      "- Resultado esperado: Se ve la página.",
      "",
      "### TC-002: Con estado",
      "- Estado de la revisión: **Aprobado**",
      "- Pasos:",
      "  1. Abrir la página.",
      "- Resultado esperado: Se ve la página.",
      "",
      "### TC-003: Sin pasos",
      "- Resultado esperado: Algo.",
    ].join("\n");
    const harness = renderApp({ runService: endingRunService() });
    await upload(harness, mdFile(text));

    expect(screen.getByTestId("saved-title")).toHaveTextContent("Casos a mano");
    expect(screen.getByTestId("saved-counts")).toHaveTextContent("2 aprobados cargados, 0 ignorados");
    expect(screen.getByTestId("saved-without-status")).toHaveTextContent("1 caso cargado por no tener estado de revisión");
    expect(screen.getByTestId("saved-unreadable")).toHaveTextContent("1 bloque no se pudo leer y se omitió");
    expect(document.body.innerHTML).not.toContain("Sin pasos");
    expect(screen.getAllByTestId(/^saved-case-tc-\d+$/)).toHaveLength(2);
  });

  const CANARY = "CANARY-MD-55";
  it.each([
    ["is empty", () => mdFile(""), SAVED_CASES_MESSAGE.empty],
    ["is not in the export format", () => mdFile(`# ${CANARY}\n\nUn texto cualquiera.`), SAVED_CASES_MESSAGE.not_markdown],
    ["has only unreadable blocks", () => mdFile(`### TC-001: ${CANARY}\n- Pasos:\n  - (ninguno)`), SAVED_CASES_MESSAGE.not_markdown],
    ["has no approved case", () => mdFile(makeSavedMarkdown("full", { decisions: { "TC-001": "rejected" } })), SAVED_CASES_MESSAGE.no_approved(3)],
  ])("a Markdown that %s says so in Spanish, loads nothing and does not echo its content", async (_label, makeFile, message) => {
    const runService = endingRunService();
    const harness = renderApp({ runService });
    await upload(harness, makeFile());

    expect(screen.getByTestId("saved-cases-status")).toHaveTextContent(`Error: ${message}`);
    expect(screen.getByTestId("screen-input")).toBeInTheDocument();
    expect(screen.queryByTestId("screen-saved-cases")).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(CANARY);
    expect(runService.startRequests).toHaveLength(0);
  });

  it("a Markdown over 1 MB is refused before its text is read", async () => {
    const harness = renderApp({ runService: endingRunService() });
    const file = mdFile("### TC-001: x");
    const read = vi.spyOn(file, "text");
    Object.defineProperty(file, "size", { value: MAX_SAVED_FILE_BYTES + 1 });
    await upload(harness, file);
    expect(read).not.toHaveBeenCalled();
    expect(screen.getByTestId("saved-cases-status")).toHaveTextContent(`Error: ${SAVED_CASES_MESSAGE.too_large}`);
  });

  it("a JSON file still works with a .md name, and a Markdown after a bad file clears the error", async () => {
    const harness = renderApp({ runService: endingRunService() });
    await upload(harness, mdFile(makeSavedExport("full", { decisions: MIXED }), "casos.md"));
    expect(screen.getByTestId("saved-counts")).toHaveTextContent("2 aprobados cargados");
    await harness.user.click(screen.getByTestId("saved-back"));
    await upload(harness, jsonFile("no es json"));
    expect(screen.getByTestId("saved-cases-status")).toHaveTextContent("Error:");
    await upload(harness, mdFile(markdown()));
    expect(screen.getByTestId("screen-saved-cases")).toBeInTheDocument();
  });

  it("the entry with its field and a Markdown error, and the loaded screen with its extra lines, have no accessibility violations", async () => {
    const harness = renderApp({ runService: endingRunService() });
    await upload(harness, mdFile("nada útil"));
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
    const withStatusLines = "### TC-001: Sin estado\n- Pasos:\n  1. A.\n- Resultado esperado: B.\n\n### TC-002: Roto\n- Pasos:\n  - (ninguno)";
    await upload(harness, mdFile(withStatusLines));
    expect(screen.getByTestId("saved-without-status")).toBeInTheDocument();
    expect(screen.getByTestId("saved-unreadable")).toBeInTheDocument();
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
    const withoutTestId = [...document.body.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href]")].filter((element) => !element.hasAttribute("data-test-id"));
    expect(withoutTestId).toEqual([]);
  });
});

describe("files that cannot be used (X-34, AC-X16)", () => {
  const CANARY = "CANARY-CONTENT-31";
  const noApproved = makeSavedExport("full", { decisions: { "TC-001": "rejected" } });

  it.each([
    ["is not valid JSON", () => jsonFile(`{"canary": "${CANARY}"`), SAVED_CASES_MESSAGE.not_json],
    ["is JSON of another kind", () => jsonFile(JSON.stringify({ canary: CANARY })), SAVED_CASES_MESSAGE.not_export],
    ["comes from a version that is not supported", () => jsonFile(withHeader(makeSavedExport("full"), { contractVersion: CANARY })), SAVED_CASES_MESSAGE.unsupported_version],
    ["has no approved case", () => jsonFile(noApproved), SAVED_CASES_MESSAGE.no_approved(3)],
  ])("a file that %s says so in Spanish, loads nothing and does not echo its content", async (_label, makeFile, message) => {
    const runService = endingRunService();
    const harness = renderApp({ runService });
    await upload(harness, makeFile());

    expect(screen.getByTestId("saved-cases-status")).toHaveTextContent(`Error: ${message}`);
    expect(screen.getByTestId("screen-input")).toBeInTheDocument();
    expect(screen.queryByTestId("screen-saved-cases")).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(CANARY);
    expect(runService.startRequests).toHaveLength(0);
  });

  it("a file over 1 MB is refused before its text is read", async () => {
    const harness = renderApp({ runService: endingRunService() });
    const file = jsonFile("{}");
    const read = vi.spyOn(file, "text");
    Object.defineProperty(file, "size", { value: MAX_SAVED_FILE_BYTES + 1 });
    await upload(harness, file);

    expect(read).not.toHaveBeenCalled();
    expect(screen.getByTestId("saved-cases-status")).toHaveTextContent(`Error: ${SAVED_CASES_MESSAGE.too_large}`);
    expect(screen.queryByTestId("screen-saved-cases")).not.toBeInTheDocument();
  });

  it("a good file after a bad one clears the error", async () => {
    const harness = renderApp({ runService: endingRunService() });
    await upload(harness, jsonFile("no es json"));
    expect(screen.getByTestId("saved-cases-status")).toHaveTextContent("Error:");
    await upload(harness, jsonFile(makeSavedExport("approved_test_cases")));
    expect(screen.getByTestId("screen-saved-cases")).toBeInTheDocument();
  });
});

describe("editing a loaded case before running it (X-62 to X-65, AC-X38 to AC-X41)", () => {
  const editor = (id: string, field: string) => screen.getByTestId(`test-case-${id}-edit-${field}`);

  async function replaceText(harness: AppHarness, testId: string, text: string) {
    const field = screen.getByTestId(testId);
    await harness.user.clear(field);
    if (text !== "") await harness.user.type(field, text);
  }

  async function openEditor(harness: AppHarness, id = "tc-001") {
    await harness.user.click(screen.getByTestId(`saved-case-${id}-edit`));
  }

  async function startRun(harness: AppHarness) {
    await harness.user.click(screen.getByTestId("saved-run"));
    await settle();
    await harness.user.type(screen.getByTestId("run-url"), "https://www.ejemplo.com/");
    await harness.user.click(screen.getByTestId("run-start"));
    await tick(harness, 0);
  }

  it("says that the changes only live on this screen, and offers an edit action and a preview for every case", async () => {
    const harness = renderApp({ runService: endingRunService() });
    await upload(harness, jsonFile(makeSavedExport("full", { decisions: MIXED })));
    expect(screen.getByTestId("saved-edit-hint")).toHaveTextContent("Los cambios solo viven en esta pantalla: no se guardan en el archivo y se pierden al recargar.");
    expect(screen.getByTestId("saved-case-tc-001-edit")).toHaveAccessibleName("Editar TC-001");
    expect(screen.getByTestId("saved-case-tc-003-edit")).toBeInTheDocument();
    expect(screen.queryByTestId("saved-case-tc-001-edited")).not.toBeInTheDocument();
    expect(screen.queryByTestId("saved-case-tc-001-restore")).not.toBeInTheDocument();

    // A modest preview of what the agent will run.
    await harness.user.click(screen.getByTestId("saved-case-tc-001-detail-toggle"));
    const preview = screen.getByTestId("saved-case-tc-001-detail-panel");
    expect(preview).toHaveTextContent("Add items.");
    expect(preview).toHaveTextContent("15% is deducted.");
  });

  it("the edited version is what the dialog lists and what the run request carries; the other cases run as the file has them (AC-X38)", async () => {
    const { service, review, improve, verify } = untouchedReviewService();
    const runService = endingRunService();
    const harness = renderApp({ service, runService });
    await upload(harness, jsonFile(makeSavedExport("full", { decisions: MIXED })));

    await openEditor(harness);
    await replaceText(harness, "test-case-tc-001-edit-title", "Título editado");
    await replaceText(harness, "test-case-tc-001-edit-steps", "Abrir la tienda\nBuscar auriculares\nPulsar «Buscar»");
    await replaceText(harness, "test-case-tc-001-edit-expected", "Se ve «Auriculares».");
    await harness.user.click(screen.getByTestId("test-case-tc-001-edit-save"));

    expect(screen.queryByTestId("test-case-tc-001-edit")).not.toBeInTheDocument();
    expect(screen.getByTestId("saved-case-tc-001-title")).toHaveTextContent("Título editado");
    expect(screen.getByTestId("saved-case-tc-001-edited")).toHaveTextContent("Editado");
    expect(screen.getByTestId("saved-case-tc-001-steps")).toHaveTextContent("3 pasos");
    expect(screen.queryByTestId("saved-case-tc-003-edited")).not.toBeInTheDocument();
    // Focus goes back to the row's action.
    expect(screen.getByTestId("saved-case-tc-001-edit")).toHaveFocus();

    await harness.user.click(screen.getByTestId("saved-run"));
    await settle();
    expect(screen.getByTestId("run-case-tc-001").closest("label")).toHaveTextContent("Título editado");
    await harness.user.type(screen.getByTestId("run-url"), "https://www.ejemplo.com/");
    await harness.user.click(screen.getByTestId("run-start"));
    await tick(harness, 0);

    const [first, third] = runService.startRequests[0]!.cases;
    expect(first).toMatchObject({
      id: "TC-001",
      title: "Título editado",
      steps: ["Abrir la tienda", "Buscar auriculares", "Pulsar «Buscar»"],
      expectedResult: "Se ve «Auriculares».",
    });
    expect(third).toMatchObject({ id: "TC-003", title: "Case TC-003" });
    expect(review).not.toHaveBeenCalled();
    expect(improve).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
  });

  it("«Restaurar el original» brings back the case as the file has it, and that is what runs (AC-X39)", async () => {
    const runService = endingRunService();
    const harness = renderApp({ runService });
    await upload(harness, jsonFile(makeSavedExport("full", { decisions: MIXED })));
    await openEditor(harness);
    await replaceText(harness, "test-case-tc-001-edit-title", "Otro título");
    await harness.user.click(screen.getByTestId("test-case-tc-001-edit-save"));
    expect(screen.getByTestId("saved-case-tc-001-restore")).toHaveAccessibleName("Restaurar el original de TC-001");

    await harness.user.click(screen.getByTestId("saved-case-tc-001-restore"));
    expect(screen.queryByTestId("saved-case-tc-001-edited")).not.toBeInTheDocument();
    expect(screen.queryByTestId("saved-case-tc-001-restore")).not.toBeInTheDocument();
    expect(screen.getByTestId("saved-case-tc-001-title")).toHaveTextContent("Case TC-001");
    expect(screen.getByTestId("saved-case-tc-001-edit")).toHaveFocus();

    await startRun(harness);
    expect(runService.startRequests[0]!.cases.map((item) => item.title)).toEqual(["Case TC-001", "Case TC-003"]);
  });

  it("starts the editor with the case as it is now, and Cancelar leaves it untouched", async () => {
    const harness = renderApp({ runService: endingRunService() });
    await upload(harness, jsonFile(makeSavedExport("full", { decisions: MIXED })));
    await openEditor(harness);
    expect(editor("tc-001", "title")).toHaveValue("Case TC-001");
    expect(editor("tc-001", "steps")).toHaveValue("Add items.\nPay.");
    await replaceText(harness, "test-case-tc-001-edit-title", "Cambio que se descarta");
    await harness.user.click(screen.getByTestId("test-case-tc-001-edit-cancel"));
    expect(screen.getByTestId("saved-case-tc-001-title")).toHaveTextContent("Case TC-001");
    expect(screen.queryByTestId("saved-case-tc-001-edited")).not.toBeInTheDocument();
    expect(screen.getByTestId("saved-case-tc-001-edit")).toHaveFocus();
  });

  it.each([
    ["an empty title", "test-case-tc-001-edit-title", "", "Falta el título del caso."],
    ["no steps", "test-case-tc-001-edit-steps", "", "Agregue al menos un paso"],
    ["a step that is too long", "test-case-tc-001-edit-steps", "x".repeat(2001), "demasiado largo (máximo 2000 caracteres)"],
    ["an unknown expected result with nothing said about it", "test-case-tc-001-edit-expected", "", "indique en «Información faltante»"],
  ])("%s shows a message in Spanish, keeps the editor open and saves nothing (AC-X40)", async (_label, field, text, message) => {
    const runService = endingRunService();
    const harness = renderApp({ runService });
    await upload(harness, jsonFile(makeSavedExport("full", { decisions: MIXED })));
    await openEditor(harness);
    // A long text is pasted, not typed key by key.
    if (text.length > 100) {
      await harness.user.click(screen.getByTestId(field));
      await harness.user.clear(screen.getByTestId(field));
      await harness.user.paste(text);
    } else {
      await replaceText(harness, field, text);
    }
    await harness.user.click(screen.getByTestId("test-case-tc-001-edit-save"));

    const alert = screen.getByTestId("test-case-tc-001-edit-error");
    expect(alert).toHaveAttribute("role", "alert");
    expect(alert).toHaveTextContent(message);
    expect(screen.getByTestId("test-case-tc-001-edit")).toBeInTheDocument();
    expect(screen.queryByTestId("saved-case-tc-001-edited")).not.toBeInTheDocument();
    expect(screen.queryByTestId("saved-case-tc-001-title")).toHaveTextContent("Case TC-001");

    // Cancelling and running sends the case as the file has it.
    await harness.user.click(screen.getByTestId("test-case-tc-001-edit-cancel"));
    await startRun(harness);
    expect(runService.startRequests[0]!.cases[0]).toMatchObject({ title: "Case TC-001", steps: ["Add items.", "Pay."] });
  });

  it("the id has no field to change: the editor offers title, priority, type and the lists only", async () => {
    const harness = renderApp({ runService: endingRunService() });
    await upload(harness, jsonFile(makeSavedExport("full", { decisions: MIXED })));
    await openEditor(harness);
    const group = screen.getByRole("group", { name: "Edición de TC-001" });
    expect(within(group).queryByLabelText(/^(id|identificador)/i)).not.toBeInTheDocument();
    expect(within(group).getByLabelText("Título")).toBeInTheDocument();
    expect(within(group).getByLabelText(/Pasos/)).toBeInTheDocument();
  });

  it("marks the edited case in the report (JSON and text) and in the exported script (AC-X41)", async () => {
    const capture = captureDownloads();
    const harness = renderApp({ runService: endingRunService() });
    await upload(harness, jsonFile(makeSavedExport("full", { decisions: MIXED })));
    await openEditor(harness);
    await replaceText(harness, "test-case-tc-001-edit-title", "Título editado");
    await harness.user.click(screen.getByTestId("test-case-tc-001-edit-save"));
    await startRun(harness);
    await tick(harness, 1000);
    await tick(harness, 1000);
    expect(screen.getByTestId("execution-status")).toHaveTextContent("Terminada");

    await harness.user.click(screen.getByTestId("execution-export-spec"));
    await harness.user.click(screen.getByTestId("execution-export-json"));
    await harness.user.click(screen.getByTestId("execution-export-txt"));
    const [spec, json, text] = await Promise.all(capture.blobs.map((blob) => blob.text()));
    expect(JSON.parse(json!).cases[0]).toMatchObject({ caseId: "TC-001", edited: true });
    expect(text).toContain("Editado por la persona antes de ejecutar: sí");
    expect(spec).toContain("(editado antes de ejecutar)");
  });

  it("a run of the review (the creator tab) is not marked as edited by this", async () => {
    const capture = captureDownloads();
    const harness = renderApp({ runService: endingRunService() });
    await upload(harness, jsonFile(makeSavedExport("full", { decisions: MIXED })));
    await startRun(harness);
    await tick(harness, 1000);
    await tick(harness, 1000);
    await harness.user.click(screen.getByTestId("execution-export-json"));
    const [json] = await Promise.all(capture.blobs.map((blob) => blob.text()));
    expect(JSON.parse(json!).cases[0].edited).toBe(false);
  });

  it("is operated with the keyboard: Tab to Editar, Enter opens the editor, Cancelar by keyboard returns focus to the row's action", async () => {
    const harness = renderApp({ runService: endingRunService() });
    const { user } = harness;
    await upload(harness, jsonFile(makeSavedExport("full", { decisions: MIXED })));
    const opener = await tabTo(user, "saved-case-tc-001-edit");
    expect(opener).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("test-case-tc-001-edit")).toBeInTheDocument();
    const cancel = await tabTo(user, "test-case-tc-001-edit-cancel");
    expect(cancel).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.queryByTestId("test-case-tc-001-edit")).not.toBeInTheDocument();
    expect(screen.getByTestId("saved-case-tc-001-edit")).toHaveFocus();
  });

  it("has no accessibility violations with the editor open, with an error, and with the Editado marker", async () => {
    const harness = renderApp({ runService: endingRunService() });
    await upload(harness, jsonFile(makeSavedExport("full", { decisions: MIXED })));
    await openEditor(harness);
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
    await replaceText(harness, "test-case-tc-001-edit-steps", "");
    await harness.user.click(screen.getByTestId("test-case-tc-001-edit-save"));
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
    await replaceText(harness, "test-case-tc-001-edit-steps", "Un paso nuevo");
    await harness.user.click(screen.getByTestId("test-case-tc-001-edit-save"));
    expect(screen.getByTestId("saved-case-tc-001-edited")).toBeInTheDocument();
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
    await harness.user.click(screen.getByTestId("saved-case-tc-001-detail-toggle"));
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
    const withoutTestId = [...document.body.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href]")].filter((element) => !element.hasAttribute("data-test-id"));
    expect(withoutTestId).toEqual([]);
  });

  it("test data values typed in the run dialog still never reach the page, even with edited cases", async () => {
    const harness = renderApp({ runService: endingRunService() });
    await upload(harness, jsonFile(makeSavedExport("full", { decisions: MIXED })));
    await openEditor(harness);
    await replaceText(harness, "test-case-tc-001-edit-title", "Con datos");
    await harness.user.click(screen.getByTestId("test-case-tc-001-edit-save"));
    await harness.user.click(screen.getByTestId("saved-run"));
    await settle();
    await harness.user.type(screen.getByTestId("run-url"), "https://www.ejemplo.com/");
    await harness.user.click(screen.getByTestId("run-data-add"));
    await harness.user.type(screen.getByTestId("run-data-1-name"), "username");
    await harness.user.type(screen.getByTestId("run-data-1-value"), SENTINEL);
    await harness.user.click(screen.getByTestId("run-start"));
    await tick(harness, 0);
    // Revised rule (X-82): the value stays in the editor of the panel (an input), never in the text of the page.
    expect(document.body.textContent).not.toContain(SENTINEL);
  });
});

describe("the run from a file (X-21, X-36, X-37, AC-X17)", () => {
  it("shows the Ejecución view on its own, says where the cases came from, keeps the data visible and never leaks it", async () => {
    const capture = captureDownloads();
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(" ")));
    }
    const runService = endingRunService();
    const harness = renderApp({ runService });
    const { user } = harness;
    await loadAndOpenDialog(harness);

    await user.type(screen.getByTestId("run-url"), "https://www.ejemplo.com/");
    await user.click(screen.getByTestId("run-data-add"));
    await user.type(screen.getByTestId("run-data-1-name"), "username");
    // Visible while typing: not masked.
    await user.type(screen.getByTestId("run-data-1-value"), SENTINEL);
    expect(screen.getByTestId("run-data-1-value")).toHaveValue(SENTINEL);
    expect(screen.getByTestId("run-data-1-value")).toHaveAttribute("type", "text");
    await user.click(screen.getByTestId("run-start"));
    await tick(harness, 0);

    // The request carries the approved cases, the synthetic declaration and the data, and nothing about the origin.
    const request = runService.startRequests[0]!;
    expect(request.cases.map((item) => item.id)).toEqual(["TC-001", "TC-003"]);
    expect(request.dataAuthorization).toEqual({ classification: "synthetic" });
    expect(request.testData).toEqual([{ name: "username", value: SENTINEL }]);
    expect(Object.keys(request)).not.toContain("source");

    // A standalone screen: no creator tabs and no review behind it, with the run's own view.
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(screen.getByTestId("saved-execution")).toBeInTheDocument();
    expect(screen.getByTestId("execution-source")).toHaveTextContent("Casos cargados desde archivo");
    expect(screen.getByTestId("execution-notice")).toHaveTextContent("pendiente de revisión humana");
    expect(screen.getByTestId("saved-execution-heading")).toHaveFocus();
    expect(document.body.textContent).not.toContain(SENTINEL);

    await tick(harness, 1000);
    await tick(harness, 1000);
    expect(screen.getByTestId("execution-status")).toHaveTextContent("Terminada");
    await user.click(screen.getByTestId("execution-export-spec"));
    await user.click(screen.getByTestId("execution-export-json"));
    await user.click(screen.getByTestId("execution-export-txt"));
    const [spec, json, text] = await Promise.all(capture.blobs.map((blob) => blob.text()));
    expect(JSON.parse(json!)).toMatchObject({ run: { source: "file", sourceLabel: "Casos cargados desde archivo" } });
    expect(text).toContain("Origen de los casos: Casos cargados desde archivo");
    expect(spec).toContain("@playwright/test");

    for (const [label, content] of [["spec", spec], ["JSON", json], ["text", text], ["page", document.body.textContent ?? ""], ["console", logged.join("\n")]] as const) {
      expect(content, label).not.toContain(SENTINEL);
    }
  });

  it("Volver returns to the entry screen with the form as it was; with a run going it asks first and stops the run", async () => {
    const runService = scriptedRunService({ config: RUN_CONFIG_OPEN, getRun: () => ({ ok: true, run: makeRunSnapshot() }) });
    const harness = renderApp({ runService });
    const { user } = harness;
    await user.type(screen.getByTestId("input-title"), "Mi título");
    await upload(harness, jsonFile(makeSavedExport("approved_test_cases")));
    await user.click(screen.getByTestId("saved-back"));
    expect(screen.getByTestId("screen-input")).toBeInTheDocument();
    expect(screen.getByTestId("input-title")).toHaveValue("Mi título");
    expect(screen.getByTestId("input-heading")).toHaveFocus();

    await upload(harness, jsonFile(makeSavedExport("approved_test_cases")));
    await user.click(screen.getByTestId("saved-run"));
    await settle();
    await user.type(screen.getByTestId("run-url"), "https://www.ejemplo.com/");
    await user.click(screen.getByTestId("run-start"));
    await tick(harness, 0);
    expect(screen.getByTestId("saved-run")).toHaveAttribute("aria-disabled", "true");

    await user.click(screen.getByTestId("saved-back"));
    expect(screen.getByTestId("saved-leave-dialog")).toBeInTheDocument();
    await user.click(screen.getByTestId("saved-leave-cancel"));
    expect(screen.getByTestId("screen-saved-cases")).toBeInTheDocument();
    expect(runService.cancelCalls).toHaveLength(0);

    await user.click(screen.getByTestId("saved-back"));
    await user.click(screen.getByTestId("saved-leave-confirm"));
    expect(screen.getByTestId("screen-input")).toBeInTheDocument();
    expect(runService.cancelCalls).toEqual([RUN_ID]);
    // The run was forgotten: a review that starts later does not inherit an Ejecución view.
    expect(screen.queryByTestId("view-execution")).not.toBeInTheDocument();
  });
});

describe("accessibility of the saved cases", () => {
  it("the entry with its file field and an error, the loaded screen and the run view have no violations", async () => {
    const harness = renderApp({ runService: endingRunService() });
    await upload(harness, jsonFile("no es json"));
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();

    await upload(harness, jsonFile(makeSavedExport("full", { decisions: MIXED })));
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();

    await harness.user.click(screen.getByTestId("saved-run"));
    await settle();
    await harness.user.type(screen.getByTestId("run-url"), "https://www.ejemplo.com/");
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
    await harness.user.click(screen.getByTestId("run-start"));
    await tick(harness, 0);
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
    const withoutTestId = [...document.body.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href]")].filter(
      (element) => !element.hasAttribute("data-test-id"),
    );
    expect(withoutTestId).toEqual([]);
  });

  it("the run dialog opens with the keyboard and Escape returns focus to the action", async () => {
    const harness = renderApp({ runService: endingRunService() });
    const { user } = harness;
    await upload(harness, jsonFile(makeSavedExport("approved_test_cases")));
    const opener = await tabTo(user, "saved-run");
    await user.keyboard("{Enter}");
    await settle();
    expect(screen.getByTestId("run-url")).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("run-dialog")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });
});
