import { act, fireEvent, screen, within } from "@testing-library/react";
import { axe } from "vitest-axe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RESPONSE_FIXTURES } from "../../../fixtures";
import { captureDownloads, type DownloadCapture } from "../../../test/downloads";
import { makeTestCase } from "../../../test/builders";
import { renderApp, submitExample, tabTo, type AppHarness } from "../../../test/renderApp";
import { RUN_CONFIG_OPEN, makeFinishedSnapshot, scriptedRunService } from "../../../test/runService";
import { makeSavedExport, makeSavedMarkdown } from "../../../test/savedExport";
import { sequenceService } from "../../../test/services";
import { buildJsonExport, buildMarkdownExport, createReviewState, setDecision } from "../index";
import { makeCompleted, makeRequest } from "../../../test/builders";

const AXE_OPTIONS = { rules: { "color-contrast": { enabled: false } } };
const SENTINEL = "Zq7-SENTINEL-value";

let capture: DownloadCapture;
let logged: string[];
beforeEach(() => {
  capture = captureDownloads();
  logged = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(" ")));
  }
});
afterEach(() => {
  vi.restoreAllMocks();
});

const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 12; turn += 1) {
      await Promise.resolve();
    }
  });

/** The animations of the shell need real time to finish a screen change: wait for the thing itself, not for the fake clock. */
const WAIT = { timeout: 4000 };

async function toResult(harness: AppHarness): Promise<void> {
  await submitExample(harness);
  await harness.advance(3000);
  await screen.findByTestId("tab-test-cases", {}, WAIT);
}

async function openCases(harness: AppHarness): Promise<void> {
  await harness.user.click(screen.getByTestId("tab-test-cases"));
  await screen.findByTestId("test-data-panel", {}, WAIT);
}

async function approve(harness: AppHarness, count: number): Promise<void> {
  for (let index = 1; index <= count; index += 1) {
    await harness.user.click(await screen.findByTestId(`test-case-tc-${String(index).padStart(3, "0")}-approve`, {}, WAIT));
  }
}

/** A full review (its cases come with the result) whose cases carry `Order amount: 49.99` lines and `No coupon` ones. */
async function reviewWithCases(runService = scriptedRunService({ config: RUN_CONFIG_OPEN })) {
  const { service, calls } = sequenceService(RESPONSE_FIXTURES.completedRich);
  const harness = renderApp({ service, runService });
  await toResult(harness);
  await openCases(harness);
  return { harness, calls, runService };
}

const rowValues = (prefix: string) =>
  [1, 2, 3, 4].flatMap((index) => {
    const name = screen.queryByTestId(`${prefix}-${index}-name`) as HTMLInputElement | null;
    const value = screen.queryByTestId(`${prefix}-${index}-value`) as HTMLInputElement | null;
    return name === null || value === null ? [] : [[name.value, value.value]];
  });

async function openRunDialog(harness: AppHarness, approved = 2) {
  await approve(harness, approved);
  await harness.user.click(screen.getByTestId("run-on-web"));
  await screen.findByTestId("run-dialog", {}, WAIT);
  await settle();
}

describe("the panel «Datos de prueba de la ejecución» in the Cases tab (X-90, X-91, AC-X58)", () => {
  it("appears with the cases: the request, the editor and the suggestions taken from the cases' lines, with nothing added by itself", async () => {
    await reviewWithCases();
    const panel = screen.getByTestId("test-data-panel");
    expect(within(panel).getByRole("heading", { name: "Datos de prueba de la ejecución" })).toBeInTheDocument();
    expect(screen.getByTestId("test-data-request")).toHaveTextContent("Indique los datos que usarán los casos al ejecutarse: por ejemplo usuario y contraseña.");
    expect(screen.getByTestId("test-data-add")).toBeInTheDocument();
    // `Order amount: 49.99` becomes order_amount = 49.99 (the first value wins; other cases say 50.00 and so on).
    const suggestion = screen.getByTestId("test-data-suggestion-order_amount");
    expect(suggestion).toHaveTextContent("order_amount");
    expect(suggestion).toHaveTextContent("49.99");
    // The other cases need other amounts: each one is offered with its own name (X-94), none is dropped.
    expect(screen.getByTestId("test-data-suggestion-order_amount_tc_002")).toHaveTextContent("50.00");
    // `No coupon` has no colon: only a hint.
    expect(screen.getByTestId("test-data-hints")).toHaveTextContent("No coupon");
    expect(screen.queryByTestId("test-data-suggestion-no_coupon")).not.toBeInTheDocument();
    // Nothing added, and the quiet notice says the run dialog will ask.
    expect(screen.queryByTestId("test-data-1-name")).not.toBeInTheDocument();
    expect(screen.getByTestId("test-data-notice")).toHaveTextContent("El diálogo de ejecución los pedirá.");
  });

  it("is there for provisional cases too, after generating them", async () => {
    const harness = renderApp({ runService: scriptedRunService({ config: RUN_CONFIG_OPEN }) });
    await toResult(harness);
    await harness.user.click(screen.getByTestId("tab-test-cases"));
    await screen.findByTestId("generate-provisional", {}, WAIT);
    expect(screen.queryByTestId("test-data-panel")).not.toBeInTheDocument();
    await harness.user.click(screen.getByTestId("generate-provisional"));
    await harness.user.click(screen.getByTestId("provisional-confirm"));
    await harness.advance(3000);
    await screen.findByTestId("test-data-panel", {}, WAIT);
    expect(screen.getByTestId("test-data-suggestion-order_amount")).toBeInTheDocument();
  });

  it("«Añadir» adds one suggestion to the session list and «Añadir todas» adds the rest; the added ones are no longer offered", async () => {
    const { harness } = await reviewWithCases();
    await harness.user.click(screen.getByTestId("test-data-add-order_amount"));
    expect(rowValues("test-data")).toEqual([["order_amount", "49.99"]]);
    expect(screen.queryByTestId("test-data-suggestion-order_amount")).not.toBeInTheDocument();
    expect(screen.queryByTestId("test-data-notice")).not.toBeInTheDocument();

    // Fill in another by hand, then the list has the two.
    await harness.user.click(screen.getByTestId("test-data-add"));
    await harness.user.type(screen.getByTestId("test-data-2-name"), "usuario");
    await harness.user.type(screen.getByTestId("test-data-2-value"), "ana");
    expect(rowValues("test-data")).toEqual([["order_amount", "49.99"], ["usuario", "ana"]]);
  });

  it("«Añadir todas» fills the editor from every suggestion", async () => {
    const cases = [makeTestCase("TC-001", { testData: ["Usuario válido: standard_user", "Contraseña: secret_sauce", "Hora: 10:30"] })];
    const response = makeCompleted({ testCases: cases });
    const { service } = sequenceService(response);
    const harness = renderApp({ service, runService: scriptedRunService({ config: RUN_CONFIG_OPEN }) });
    await toResult(harness);
    await openCases(harness);
    expect(screen.getByTestId("test-data-add-all")).toBeInTheDocument();
    await harness.user.click(screen.getByTestId("test-data-add-all"));
    expect(rowValues("test-data")).toEqual([["usuario_valido", "standard_user"], ["contrasena", "secret_sauce"], ["hora", "10:30"]]);
    expect(screen.queryByTestId("test-data-suggestions")).not.toBeInTheDocument();
  });

  it("what the panel holds fills the run dialog's rows and the export dialog's editor", async () => {
    const { harness } = await reviewWithCases();
    await harness.user.click(screen.getByTestId("test-data-add-order_amount"));
    await openRunDialog(harness);
    expect(rowValues("run-data")).toEqual([["order_amount", "49.99"]]);
    await harness.user.click(screen.getByTestId("run-cancel"));

    await harness.user.click(screen.getByTestId("open-export"));
    expect(screen.getByTestId("export-include-data")).not.toBeChecked();
    expect(screen.queryByTestId("export-data-1-name")).not.toBeInTheDocument();
    await harness.user.click(screen.getByTestId("export-include-data"));
    expect(rowValues("export-data")).toEqual([["order_amount", "49.99"]]);
  });

  it("never blocks: the run dialog opens and the export works with no data entered, and nothing is added without the person asking", async () => {
    const { harness } = await reviewWithCases();
    await openRunDialog(harness);
    expect(screen.queryByTestId("run-data-1-name")).not.toBeInTheDocument();
    await harness.user.click(screen.getByTestId("run-cancel"));
    await harness.user.click(screen.getByTestId("open-export"));
    await harness.user.click(screen.getByTestId("export-json"));
    expect(capture.downloads).toHaveLength(1);
    expect(await capture.blobs[0]!.text()).not.toContain("executionTestData");
  });
});

describe("what is typed in the run dialog stays (X-82, X-83)", () => {
  it("is not erased when the run starts, it is in the next dialog and in the panel, and the values went out only in the start request", async () => {
    const runService = scriptedRunService({ config: RUN_CONFIG_OPEN });
    const { harness } = await reviewWithCases(runService);
    await openRunDialog(harness);
    await harness.user.type(screen.getByTestId("run-url"), "https://www.ejemplo.com/");
    await harness.user.click(screen.getByTestId("run-data-add"));
    await harness.user.type(screen.getByTestId("run-data-1-name"), "clave");
    await harness.user.type(screen.getByTestId("run-data-1-value"), SENTINEL);
    expect(screen.getByTestId("run-data-1-value")).toHaveAttribute("type", "text");
    await harness.user.click(screen.getByTestId("run-start"));
    await settle();
    expect(runService.startRequests[0]!.testData).toEqual([{ name: "clave", value: SENTINEL }]);

    await openCases(harness);
    expect(rowValues("test-data")).toEqual([["clave", SENTINEL]]);
    expect(document.body.textContent).not.toContain(SENTINEL);
  });

  it("«Borrar datos» empties the editor and the session list, and says so for the screen reader", async () => {
    const { harness } = await reviewWithCases();
    await harness.user.click(screen.getByTestId("test-data-add-order_amount"));
    await harness.user.click(screen.getByTestId("test-data-clear"));
    expect(screen.queryByTestId("test-data-1-name")).not.toBeInTheDocument();
    expect(screen.getByTestId("live-region")).toHaveTextContent("Datos de prueba borrados");
    // The suggestion is offered again, and the run dialog opens empty.
    expect(screen.getByTestId("test-data-suggestion-order_amount")).toBeInTheDocument();
    await openRunDialog(harness);
    expect(screen.queryByTestId("run-data-1-name")).not.toBeInTheDocument();
  });

  it("«Nueva revisión» clears them", async () => {
    const { harness } = await reviewWithCases();
    await harness.user.click(screen.getByTestId("test-data-add-order_amount"));
    await harness.user.click(screen.getByTestId("new-review"));
    await harness.user.click(screen.getByTestId("new-review-confirm"));
    await screen.findByTestId("screen-input", {}, WAIT);
    // A new review with cases: the list is empty again.
    await toResult(harness);
    await openCases(harness);
    expect(screen.queryByTestId("test-data-1-name")).not.toBeInTheDocument();
    expect(screen.getByTestId("test-data-suggestion-order_amount")).toBeInTheDocument();
  });

  it("a row with a bad name or a value with control characters says what is wrong, in Spanish, next to the field", async () => {
    const { harness } = await reviewWithCases();
    await harness.user.click(screen.getByTestId("test-data-add"));
    await harness.user.type(screen.getByTestId("test-data-1-name"), "Mal Nombre");
    await harness.user.type(screen.getByTestId("test-data-1-value"), "x");
    expect(screen.getByTestId("test-data-1-name-error")).toHaveTextContent("minúsculas");
    fireEvent.change(screen.getByTestId("test-data-1-name"), { target: { value: "ok" } });
    fireEvent.change(screen.getByTestId("test-data-1-value"), { target: { value: "a\u0001b" } });
    expect(screen.getByTestId("test-data-1-value-error")).toHaveTextContent("caracteres de control");
  });
});

describe("the export dialog (X-84, X-85, AC-X53, AC-X54, AC-X56)", () => {
  async function exportWithData(harness: AppHarness, format: "json" | "markdown", options: { include: boolean }) {
    await harness.user.click(screen.getByTestId("test-data-add"));
    await harness.user.type(screen.getByTestId("test-data-1-name"), "clave");
    await harness.user.type(screen.getByTestId("test-data-1-value"), `${SENTINEL}: con *marcas* y \`código\``);
    await harness.user.click(screen.getByTestId("open-export"));
    if (options.include) {
      await harness.user.click(screen.getByTestId("export-include-data"));
    }
    await harness.user.click(screen.getByTestId(format === "json" ? "export-json" : "export-markdown"));
    return capture.blobs.at(-1)!.text();
  }

  it("has the checkbox UNCHECKED every time it opens, with the plain-text warning always visible, and shows the editor only when it is on", async () => {
    const { harness } = await reviewWithCases();
    await harness.user.click(screen.getByTestId("test-data-add-order_amount"));
    await harness.user.click(screen.getByTestId("open-export"));
    const box = screen.getByTestId("export-include-data");
    expect(box).toHaveAccessibleName("Incluir los datos de prueba de la ejecución");
    expect(box).not.toBeChecked();
    expect(screen.getByTestId("export-data-warning")).toHaveTextContent("texto plano");
    expect(screen.getByTestId("export-data-warning")).toHaveTextContent("solo si los datos son sintéticos");
    expect(box).toHaveAccessibleDescription(/texto plano/);
    await harness.user.click(box);
    expect(box).toBeChecked();
    expect(screen.getByTestId("export-data-1-name")).toHaveValue("order_amount");
    // Closed and opened again: unchecked again.
    await harness.user.click(screen.getByTestId("export-close"));
    await harness.user.click(screen.getByTestId("open-export"));
    expect(screen.getByTestId("export-include-data")).not.toBeChecked();
    expect(screen.queryByTestId("export-data-1-name")).not.toBeInTheDocument();
  });

  it("without the box the files have no section and no value, even with data in the session; with it, JSON and Markdown carry them", async () => {
    const { harness } = await reviewWithCases();
    const off = await exportWithData(harness, "json", { include: false });
    expect(off).not.toContain(SENTINEL);
    expect(off).not.toContain("executionTestData");
    await harness.user.click(screen.getByTestId("export-markdown"));
    const offMd = await capture.blobs.at(-1)!.text();
    expect(offMd).not.toContain(SENTINEL);
    expect(offMd).not.toContain("## Datos de prueba de la ejecución");

    await harness.user.click(screen.getByTestId("export-include-data"));
    await harness.user.click(screen.getByTestId("export-json"));
    const json = JSON.parse(await capture.blobs.at(-1)!.text());
    expect(json.executionTestData).toEqual([{ name: "clave", value: `${SENTINEL}: con *marcas* y \`código\`` }]);
    expect(json.executionTestDataNotice).toContain("texto plano");
    await harness.user.click(screen.getByTestId("export-markdown"));
    const md = await capture.blobs.at(-1)!.text();
    expect(md).toContain("## Datos de prueba de la ejecución");
    expect(md).toContain("> Este archivo contiene valores de datos de prueba escritos en texto plano.");
    expect(md).toContain(`- clave: ${SENTINEL}: con \\*marcas\\* y \\\`código\\\``);
  });

  it("refuses to export with an invalid row in the editor and says which, without exporting", async () => {
    const { harness } = await reviewWithCases();
    await harness.user.click(screen.getByTestId("open-export"));
    await harness.user.click(screen.getByTestId("export-include-data"));
    await harness.user.click(screen.getByTestId("export-data-add"));
    await harness.user.type(screen.getByTestId("export-data-1-name"), "Mal Nombre");
    await harness.user.type(screen.getByTestId("export-data-1-value"), "x");
    await harness.user.click(screen.getByTestId("export-json"));
    expect(screen.getByTestId("export-data-1-name-error")).toBeInTheDocument();
    expect(capture.downloads).toEqual([]);
  });

  it("round trip: the exported JSON and Markdown, loaded again, fill the run dialog with the same names and values (AC-X54, AC-X55)", async () => {
    for (const format of ["json", "markdown"] as const) {
      const { harness } = await reviewWithCases();
      // Approve two cases so the file (the approved-only scope is the default) has something to load.
      await approve(harness, 2);
      const text = await exportWithData(harness, format, { include: true });
      expect(text).toContain(SENTINEL);
      harness.unmount();

      const next = renderApp({ runService: scriptedRunService({ config: RUN_CONFIG_OPEN }) });
      await next.user.upload(screen.getByTestId("saved-cases-file"), new File([text], format === "json" ? "casos.json" : "casos.md"));
      await screen.findByTestId("screen-saved-cases", {}, WAIT);
      await settle();
      expect(screen.getByTestId("saved-test-data")).toHaveTextContent("Datos de prueba cargados: clave");
      await next.user.click(screen.getByTestId("saved-run"));
      await settle();
      expect(rowValues("run-data")).toEqual([["clave", `${SENTINEL}: con *marcas* y \`código\``]]);
      next.unmount();
    }
  });
});

describe("importing a file with the test data (X-86, X-92, AC-X55, AC-X59)", () => {
  const dataJson = (list: unknown) => {
    const base = JSON.parse(makeSavedExport("approved_test_cases", { decisions: { "TC-001": "approved" } }));
    return JSON.stringify({ ...base, executionTestData: list });
  };
  const upload = async (harness: AppHarness, text: string, name: string) => {
    await harness.user.upload(screen.getByTestId("saved-cases-file"), new File([text], name));
    await screen.findByTestId("screen-saved-cases", {}, WAIT);
    await settle();
  };

  it("fills the run dialog's rows, lists only the names in the summary and counts the skipped entries without echoing them", async () => {
    const harness = renderApp({ runService: scriptedRunService({ config: RUN_CONFIG_OPEN }) });
    await upload(harness, dataJson([{ name: "username", value: "standard_user" }, { name: "password", value: SENTINEL }, { name: "Mal Nombre", value: "oculto-1" }, { name: "username", value: "oculto-2" }]), "casos.json");
    expect(screen.getByTestId("saved-test-data")).toHaveTextContent("Datos de prueba cargados: username, password");
    expect(screen.getByTestId("saved-test-data")).not.toHaveTextContent(SENTINEL);
    expect(screen.getByTestId("saved-test-data-skipped")).toHaveTextContent("Se omitieron 2 datos de prueba del archivo: 1 con un nombre no válido, 1 repetido.");
    for (const secret of [SENTINEL, "standard_user", "oculto-1", "oculto-2"]) {
      expect(screen.getByTestId("saved-summary").textContent).not.toContain(secret);
    }
    await harness.user.click(screen.getByTestId("saved-run"));
    await settle();
    expect(rowValues("run-data")).toEqual([["username", "standard_user"], ["password", SENTINEL]]);
  });

  it("reads the Markdown section the same way", async () => {
    const harness = renderApp({ runService: scriptedRunService({ config: RUN_CONFIG_OPEN }) });
    const response = makeCompleted();
    let review = createReviewState(response);
    review = setDecision(review, "testCase", "TC-001", "approved");
    const markdown = buildMarkdownExport({ request: makeRequest(), response, review, reviewerName: "", exportedAt: new Date(2026, 11, 17), scope: "approved_test_cases", executionTestData: [{ name: "clave", value: `a: ${SENTINEL}` }] });
    await upload(harness, markdown, "casos.md");
    expect(screen.getByTestId("saved-test-data")).toHaveTextContent("Datos de prueba cargados: clave");
    await harness.user.click(screen.getByTestId("saved-run"));
    await settle();
    expect(rowValues("run-data")).toEqual([["clave", `a: ${SENTINEL}`]]);
    expect(buildJsonExport({ request: makeRequest(), response, review, reviewerName: "", exportedAt: new Date(2026, 11, 17), scope: "approved_test_cases" })).not.toContain(SENTINEL);
  });

  it("a file without the section loads as before: no data line, no skipped line, no rows", async () => {
    const harness = renderApp({ runService: scriptedRunService({ config: RUN_CONFIG_OPEN }) });
    await upload(harness, makeSavedMarkdown("approved_test_cases", { decisions: { "TC-001": "approved" } }), "casos.md");
    expect(screen.queryByTestId("saved-test-data")).not.toBeInTheDocument();
    expect(screen.queryByTestId("saved-test-data-skipped")).not.toBeInTheDocument();
    await harness.user.click(screen.getByTestId("saved-run"));
    await settle();
    expect(screen.queryByTestId("run-data-1-name")).not.toBeInTheDocument();
  });

  it("shows the same panel on the saved-cases screen, with suggestions from the case versions the person edited, and what is added fills the run dialog (AC-X59)", async () => {
    const harness = renderApp({ runService: scriptedRunService({ config: RUN_CONFIG_OPEN }) });
    const cases = [makeTestCase("TC-001", { testData: ["Usuario válido: standard_user"] }), makeTestCase("TC-002", { testData: ["Contraseña: secret_sauce"] })];
    await upload(harness, makeSavedMarkdown("approved_test_cases", { testCases: cases, decisions: { "TC-001": "approved", "TC-002": "approved" } }), "casos.md");
    expect(screen.getByTestId("test-data-panel")).toBeInTheDocument();
    expect(screen.getByTestId("test-data-notice")).toBeInTheDocument();
    expect(screen.getByTestId("test-data-suggestion-usuario_valido")).toHaveTextContent("standard_user");
    expect(screen.queryByTestId("test-data-1-name")).not.toBeInTheDocument();
    await harness.user.click(screen.getByTestId("test-data-add-all"));
    expect(rowValues("test-data")).toEqual([["usuario_valido", "standard_user"], ["contrasena", "secret_sauce"]]);
    await harness.user.click(screen.getByTestId("saved-run"));
    await settle();
    expect(rowValues("run-data")).toEqual([["usuario_valido", "standard_user"], ["contrasena", "secret_sauce"]]);
  });
});

describe("nothing leaves the page (X-93, X-89, AC-X56, AC-X60)", () => {
  it("the sentinel is in no request to the model, no console line and no announcement while data are added, edited and exported", async () => {
    const { harness, calls } = await reviewWithCases();
    await harness.user.click(screen.getByTestId("test-data-add"));
    await harness.user.type(screen.getByTestId("test-data-1-name"), "clave");
    await harness.user.type(screen.getByTestId("test-data-1-value"), SENTINEL);
    await harness.user.click(screen.getByTestId("test-data-add-order_amount"));
    await harness.user.click(screen.getByTestId("open-export"));
    await harness.user.click(screen.getByTestId("export-markdown"));
    await harness.user.click(screen.getByTestId("export-close"));
    await harness.user.click(screen.getByTestId("test-data-clear"));
    expect(JSON.stringify(calls)).not.toContain(SENTINEL);
    expect(logged.join("\n")).not.toContain(SENTINEL);
    expect(screen.getByTestId("live-region").textContent).not.toContain(SENTINEL);
    expect(document.body.textContent).not.toContain(SENTINEL);
  });

  it("the execution reports (JSON, text) and the HTML report never carry the values", async () => {
    const runService = scriptedRunService({ config: RUN_CONFIG_OPEN, getRun: () => ({ ok: true, run: makeFinishedSnapshot() }) });
    const { harness } = await reviewWithCases(runService);
    await openRunDialog(harness);
    await harness.user.type(screen.getByTestId("run-url"), "https://www.ejemplo.com/");
    await harness.user.click(screen.getByTestId("run-data-add"));
    await harness.user.type(screen.getByTestId("run-data-1-name"), "clave");
    await harness.user.type(screen.getByTestId("run-data-1-value"), SENTINEL);
    await harness.user.click(screen.getByTestId("run-start"));
    await settle();
    await act(async () => {
      harness.clock.advance(1000);
      await Promise.resolve();
    });
    await settle();
    await harness.user.click(screen.getByTestId("execution-export-json"));
    await harness.user.click(screen.getByTestId("execution-export-txt"));
    await harness.user.click(screen.getByTestId("execution-export-html"));
    await harness.user.click(screen.getByTestId("html-report-generate"));
    await settle();
    const texts = await Promise.all(capture.blobs.map((blob) => blob.text()));
    expect(texts.length).toBeGreaterThanOrEqual(3);
    for (const text of texts) {
      expect(text).not.toContain(SENTINEL);
    }
    expect(logged.join("\n")).not.toContain(SENTINEL);
  });
});

describe("keyboard and accessibility of the editor", () => {
  it("the panel's editor is reachable with Tab, works with the keyboard and has no accessibility violations", async () => {
    const { harness } = await reviewWithCases();
    await harness.user.click(screen.getByTestId("test-data-add"));
    await tabTo(harness.user, "test-data-1-name");
    await harness.user.keyboard("usuario");
    await tabTo(harness.user, "test-data-1-value");
    await harness.user.keyboard("ana");
    expect(rowValues("test-data")).toEqual([["usuario", "ana"]]);
    await tabTo(harness.user, "test-data-1-remove");
    await harness.user.keyboard("{Enter}");
    expect(screen.queryByTestId("test-data-1-name")).not.toBeInTheDocument();
    expect(await axe(screen.getByTestId("test-data-panel"), AXE_OPTIONS)).toHaveNoViolations();
  });

  it("the editor inside the run dialog and the export dialog has no violations, and every control has a data-test-id", async () => {
    const { harness } = await reviewWithCases();
    await harness.user.click(screen.getByTestId("test-data-add-order_amount"));
    await openRunDialog(harness);
    const run = screen.getByTestId("run-dialog");
    expect(await axe(run, AXE_OPTIONS)).toHaveNoViolations();
    expect([...run.querySelectorAll("button, input")].filter((element) => !element.hasAttribute("data-test-id"))).toEqual([]);
    await harness.user.click(screen.getByTestId("run-cancel"));
    await harness.user.click(screen.getByTestId("open-export"));
    await harness.user.click(screen.getByTestId("export-include-data"));
    const dialog = screen.getByTestId("export-dialog");
    expect(await axe(dialog, AXE_OPTIONS)).toHaveNoViolations();
    expect([...dialog.querySelectorAll("button, input")].filter((element) => !element.hasAttribute("data-test-id"))).toEqual([]);
  });
});

/** A full review whose cases are exactly `testCases`. */
async function reviewWith(testCases: ReturnType<typeof makeTestCase>[], runService = scriptedRunService({ config: RUN_CONFIG_OPEN })) {
  const { service, calls } = sequenceService(makeCompleted({ testCases }));
  const harness = renderApp({ service, runService });
  await toResult(harness);
  await openCases(harness);
  return { harness, calls, runService };
}

describe("distinct names, coverage per case and «Añadir las que faltan» (X-94, X-95, AC-X61)", () => {
  const cases = () => [
    makeTestCase("TC-001", { testData: ["Usuario: standard_user", "Contraseña: secret_sauce"] }),
    makeTestCase("TC-003", { testData: ["Usuario: standard_user", "Contraseña: invalid_password"] }),
    makeTestCase("TC-004", { testData: [] }),
  ];

  it("offers both passwords, as `contrasena` and `contrasena_tc_003`, with a coverage line per case that says what is missing", async () => {
    await reviewWith(cases());
    expect(screen.getByTestId("test-data-suggestion-contrasena")).toHaveTextContent("secret_sauce");
    expect(screen.getByTestId("test-data-suggestion-contrasena_tc_003")).toHaveTextContent("invalid_password");
    expect(screen.getByTestId("test-data-suggestion-usuario")).toHaveTextContent("TC-001, TC-003");
    expect(screen.getByTestId("test-data-coverage-tc-001")).toHaveTextContent("TC-001: 0 de 2 datos cubiertos; falta: Usuario: standard_user | Contraseña: secret_sauce");
    expect(screen.getByTestId("test-data-coverage-tc-003")).toHaveTextContent("0 de 2 datos cubiertos; falta:");
    expect(screen.getByTestId("test-data-coverage-none")).toHaveTextContent("1 caso no necesita datos de prueba.");
    expect(screen.queryByTestId("test-data-coverage-tc-004")).not.toBeInTheDocument();
  });

  it("each case shows as covered once its entry exists, and «Añadir las que faltan» adds what is missing of all cases at once", async () => {
    const { harness } = await reviewWith(cases());
    await harness.user.click(screen.getByTestId("test-data-add-usuario"));
    await harness.user.click(screen.getByTestId("test-data-add-contrasena"));
    expect(screen.getByTestId("test-data-coverage-tc-001")).toHaveTextContent("2 de 2 datos cubiertos.");
    expect(screen.getByTestId("test-data-coverage-tc-003")).toHaveTextContent("1 de 2 datos cubiertos; falta: Contraseña: invalid_password");

    await harness.user.click(screen.getByTestId("test-data-add-missing"));
    expect(rowValues("test-data")).toEqual([["usuario", "standard_user"], ["contrasena", "secret_sauce"], ["contrasena_tc_003", "invalid_password"]]);
    expect(screen.getByTestId("test-data-coverage-tc-003")).toHaveTextContent("2 de 2 datos cubiertos.");
    expect(screen.queryByTestId("test-data-add-missing")).not.toBeInTheDocument();
    expect(screen.queryByTestId("test-data-notice")).not.toBeInTheDocument();
  });

  it("«Añadir todas» keeps working, and the editor, the run dialog and the export dialog reflect the same list", async () => {
    const { harness } = await reviewWith(cases());
    await harness.user.click(screen.getByTestId("test-data-add-all"));
    const expected = [["usuario", "standard_user"], ["contrasena", "secret_sauce"], ["contrasena_tc_003", "invalid_password"]];
    expect(rowValues("test-data")).toEqual(expected);
    await openRunDialog(harness, 1);
    expect(rowValues("run-data")).toEqual(expected);
    await harness.user.click(screen.getByTestId("run-cancel"));
    await harness.user.click(screen.getByTestId("open-export"));
    await harness.user.click(screen.getByTestId("export-include-data"));
    expect(rowValues("export-data")).toEqual(expected);
  });

  it("removing an entry makes the line missing again", async () => {
    const { harness } = await reviewWith(cases());
    await harness.user.click(screen.getByTestId("test-data-add-all"));
    await harness.user.click(screen.getByTestId("test-data-3-remove"));
    expect(screen.getByTestId("test-data-coverage-tc-003")).toHaveTextContent("1 de 2 datos cubiertos; falta: Contraseña: invalid_password");
    expect(screen.getByTestId("test-data-suggestion-contrasena_tc_003")).toBeInTheDocument();
  });

  it("the action works with the keyboard and the panel has no accessibility violations", async () => {
    const { harness } = await reviewWith(cases());
    await tabTo(harness.user, "test-data-add-missing");
    await harness.user.keyboard("{Enter}");
    expect(rowValues("test-data")).toHaveLength(3);
    expect(await axe(screen.getByTestId("test-data-panel"), AXE_OPTIONS)).toHaveNoViolations();
  });
});

describe("30 entries and what does not fit (X-96, AC-X62)", () => {
  const many = (count: number) => [makeTestCase("TC-001", { testData: Array.from({ length: count }, (_, index) => `Dato ${index + 1}: valor${index + 1}`) })];

  it("adds up to 30, says how many could not be added, announces it, and the 30 reach the start request", async () => {
    const config = { ...RUN_CONFIG_OPEN, limits: { ...RUN_CONFIG_OPEN.limits, maxTestData: 30 } };
    const runService = scriptedRunService({ config });
    const { harness } = await reviewWith(many(35), runService);
    await harness.user.click(screen.getByTestId("test-data-add-all"));
    expect(screen.getByTestId("test-data-30-name")).toHaveValue("dato_30");
    expect(screen.queryByTestId("test-data-31-name")).not.toBeInTheDocument();
    expect(screen.getByTestId("test-data-limit-message")).toHaveTextContent("No cupieron 5 datos: el máximo son 30 datos de prueba.");
    expect(screen.getByTestId("live-region")).toHaveTextContent("No cupieron 5 datos");
    expect(screen.getByTestId("test-data-limit")).toHaveTextContent("como máximo 30");
    expect(screen.getByTestId("test-data-coverage-tc-001")).toHaveTextContent("30 de 35 datos cubiertos");

    await openRunDialog(harness, 1);
    await harness.user.type(screen.getByTestId("run-url"), "https://www.ejemplo.com/");
    await harness.user.click(screen.getByTestId("run-start"));
    await settle();
    expect(runService.startRequests[0]!.testData).toHaveLength(30);
    expect(runService.startRequests[0]!.testData[29]).toEqual({ name: "dato_30", value: "valor30" });
  });

  it("accepts more than 10 entries now: the editor takes the 11th", async () => {
    const { harness } = await reviewWith(many(12));
    await harness.user.click(screen.getByTestId("test-data-add-all"));
    expect(screen.getByTestId("test-data-12-name")).toHaveValue("dato_12");
    expect(screen.queryByTestId("test-data-limit-message")).not.toBeInTheDocument();
    expect(screen.queryByTestId("test-data-limit")).not.toBeInTheDocument();
  });
});

describe("guidance lines are hints, values are suggestions (X-97, AC-X63)", () => {
  it("shows the guidance line as a hint with the note, offers the URL, and never counts the hint as missing", async () => {
    await reviewWith([makeTestCase("TC-001", { testData: ["Producto P1: primer producto visible del catálogo; registrar su nombre.", "URL: https://www.saucedemo.com/inventory.html"] })]);
    expect(screen.getByTestId("test-data-hints")).toHaveTextContent("Producto P1: primer producto visible del catálogo; registrar su nombre.");
    expect(screen.getByTestId("test-data-hints-note")).toHaveTextContent("El agente la resolverá mirando la página.");
    expect(screen.queryByTestId("test-data-suggestion-producto_p1")).not.toBeInTheDocument();
    expect(screen.getByTestId("test-data-suggestion-url")).toHaveTextContent("https://www.saucedemo.com/inventory.html");
    expect(screen.getByTestId("test-data-coverage-tc-001")).toHaveTextContent("0 de 1 dato cubierto; falta: URL: https://www.saucedemo.com/inventory.html");
  });

  it("a case with only guidance needs nothing, and the person can still type the line by hand", async () => {
    const { harness } = await reviewWith([makeTestCase("TC-001", { testData: ["Producto: algo largo; para resolver mirando."] })]);
    expect(screen.queryByTestId("test-data-coverage")).not.toBeInTheDocument();
    expect(screen.queryByTestId("test-data-add-all")).not.toBeInTheDocument();
    await harness.user.click(screen.getByTestId("test-data-add"));
    await harness.user.type(screen.getByTestId("test-data-1-name"), "producto");
    await harness.user.type(screen.getByTestId("test-data-1-value"), "Sauce Labs Backpack");
    expect(rowValues("test-data")).toEqual([["producto", "Sauce Labs Backpack"]]);
  });

  it("the saved-cases screen shows the same coverage and distinct names for the case versions it reads", async () => {
    const harness = renderApp({ runService: scriptedRunService({ config: RUN_CONFIG_OPEN }) });
    const saved = [makeTestCase("TC-001", { testData: ["Contraseña: secret_sauce"] }), makeTestCase("TC-003", { testData: ["Contraseña: invalid_password"] })];
    await harness.user.upload(screen.getByTestId("saved-cases-file"), new File([makeSavedMarkdown("approved_test_cases", { testCases: saved, decisions: { "TC-001": "approved", "TC-003": "approved" } })], "casos.md"));
    await screen.findByTestId("screen-saved-cases", {}, WAIT);
    expect(screen.getByTestId("test-data-suggestion-contrasena")).toBeInTheDocument();
    expect(screen.getByTestId("test-data-suggestion-contrasena_tc_003")).toBeInTheDocument();
    await harness.user.click(screen.getByTestId("test-data-add-missing"));
    expect(screen.getByTestId("test-data-coverage-tc-003")).toHaveTextContent("1 de 1 dato cubierto.");
  });
});
