import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "vitest-axe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createExamplesStore, createGherkinChoice, createModelChoice, createRunController, createSessionController, createTestDataStore } from "../index";
import { SessionApiContext, type SessionApi } from "./index";
import { RunDialog } from "./RunDialog";
import { captureDownloads } from "../../../test/downloads";
import { createFakeClock } from "../../../test/fakeClock";
import { makeTestCase } from "../../../test/builders";
import { RUN_CONFIG, RUN_CONFIG_OPEN, RUN_ID, makeFinishedSnapshot, makeRunSnapshot, scriptedRunService } from "../../../test/runService";
import { approveCases, openTab, renderApp, runToCases, tabTo, type AppHarness } from "../../../test/renderApp";

const AXE_OPTIONS = { rules: { "color-contrast": { enabled: false } } };
const SENTINEL = "Zq7-SENTINEL-value";
const INTERACTIVE = 'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])';

afterEach(() => {
  vi.restoreAllMocks();
});

/** Lets the polling promises settle after the fake clock moved. */
async function tick(harness: AppHarness, ms: number): Promise<void> {
  await harness.advance(ms);
  await act(async () => {
    for (let turn = 0; turn < 12; turn += 1) {
      await Promise.resolve();
    }
  });
}

/** One second at a time, as the real clock would: each poll is scheduled after the previous answer arrived. */
async function seconds(harness: AppHarness, count: number): Promise<void> {
  for (let second = 0; second < count; second += 1) {
    await tick(harness, 1000);
  }
}

async function openRunDialog(harness: AppHarness, approved = 4): Promise<void> {
  await approveCases(harness.user, approved);
  await openTab(harness.user, "test-cases");
  await harness.user.click(screen.getByTestId("run-on-web"));
  await act(async () => {
    await Promise.resolve();
  });
}

/** Leaves only the first `keep` cases selected, so the simulated run is short. */
async function keepFirstCases(harness: AppHarness, keep: number): Promise<void> {
  const boxes = within(screen.getByTestId("run-cases")).getAllByRole("checkbox");
  for (const box of boxes.slice(keep)) {
    await harness.user.click(box);
  }
}

async function startSimulatedRun(harness: AppHarness, keep = 5): Promise<void> {
  await runToCases(harness);
  await openRunDialog(harness, keep);
  await keepFirstCases(harness, keep);
  // The simulation answers like a server in open mode: the person types the site.
  await harness.user.type(screen.getByTestId("run-url"), "https://www.saucedemo.com/");
  await harness.user.click(screen.getByTestId("run-start"));
  await tick(harness, 0);
}

const statusOf = (caseId: string) => screen.getByTestId(`execution-case-${caseId}-verdict`).textContent;
const missingTestIds = () =>
  [...document.body.querySelectorAll<HTMLElement>(INTERACTIVE)]
    .filter((element) => !element.hasAttribute("data-test-id"))
    .map((element) => element.outerHTML.slice(0, 100));

describe("Ejecutar en la web: the action (X-21)", () => {
  it("is offered on the cases tab only once cases exist, and explains what it does", async () => {
    const harness = renderApp();
    await harness.user.click(screen.getByTestId("input-options-toggle"));
    await harness.user.click(screen.getByTestId("load-example-discount-rules"));
    await harness.user.click(screen.getByTestId("submit-review"));
    await harness.advance(3000);
    await openTab(harness.user, "test-cases");
    expect(screen.queryByTestId("run-on-web")).not.toBeInTheDocument();

    await harness.user.click(screen.getByTestId("generate-provisional"));
    await harness.user.click(screen.getByTestId("provisional-confirm"));
    await harness.advance(3000);
    // Nothing is approved yet: the action stays visible, disabled, and says why (X-31).
    expect(screen.getByTestId("run-on-web")).toHaveAccessibleName("Ejecutar en la web");
    expect(screen.getByTestId("run-on-web")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("run-on-web-hint")).toHaveTextContent("Apruebe al menos un caso de prueba");
    await harness.user.click(screen.getByTestId("run-on-web"));
    expect(screen.queryByTestId("run-dialog")).not.toBeInTheDocument();

    await harness.user.click(screen.getByTestId("test-case-tc-001-approve"));
    expect(screen.getByTestId("run-on-web")).toHaveAttribute("aria-disabled", "false");
    expect(screen.getByTestId("run-on-web-hint")).toHaveTextContent("pendiente de revisión humana");
  });
});

describe("only approved cases are listed (X-31, AC-X13)", () => {
  it("lists the approved ones and leaves out the pending and the rejected", async () => {
    const harness = renderApp({ runService: scriptedRunService({ config: RUN_CONFIG_OPEN }) });
    await runToCases(harness);
    const { user } = harness;
    await openTab(user, "test-cases");
    await user.click(screen.getByTestId("test-case-tc-001-approve"));
    await user.click(screen.getByTestId("test-case-tc-002-reject"));
    await user.click(screen.getByTestId("test-case-tc-004-approve"));
    // TC-003 and the rest stay pending.
    await user.click(screen.getByTestId("run-on-web"));
    await act(async () => {
      await Promise.resolve();
    });

    const boxes = within(screen.getByTestId("run-cases")).getAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    expect(screen.getByTestId("run-case-tc-001")).toBeChecked();
    expect(screen.getByTestId("run-case-tc-004")).toBeChecked();
    expect(screen.queryByTestId("run-case-tc-002")).not.toBeInTheDocument();
    expect(screen.queryByTestId("run-case-tc-003")).not.toBeInTheDocument();
    expect(screen.getByTestId("run-cases-count")).toHaveTextContent("2 de 2 seleccionados");
    expect(screen.getByTestId("run-approved-note")).toHaveTextContent("Solo se pueden ejecutar casos aprobados");
  });
});

describe("the dialog (X-21)", () => {
  it("list mode: opens with the first allowed site, every case selected, the browser visible and the data notices", async () => {
    const harness = renderApp({ runService: scriptedRunService({ config: RUN_CONFIG }) });
    await runToCases(harness);
    await openRunDialog(harness);

    expect(screen.getByTestId("run-dialog")).toBeInTheDocument();
    expect(screen.getByTestId("run-url")).toHaveValue("https://www.saucedemo.com/");
    expect(screen.getByTestId("run-url")).toHaveFocus();
    expect(screen.getByTestId("run-url-hint")).toHaveTextContent("Sitios permitidos: www.saucedemo.com");
    const boxes = within(screen.getByTestId("run-cases")).getAllByRole("checkbox");
    expect(boxes.length).toBeGreaterThan(0);
    expect(boxes.every((box) => (box as HTMLInputElement).checked)).toBe(true);
    expect(screen.getByTestId("run-cases-count")).toHaveTextContent(`${boxes.length} de ${boxes.length} seleccionados (máximo 20`);
    expect(screen.getByTestId("run-headed")).toBeChecked();
    expect(screen.getByTestId("run-browser-hint")).toHaveTextContent("computadora donde corre el servidor");
    expect(screen.getByTestId("run-synthetic-notice")).toHaveTextContent("Solo datos sintéticos");
    expect(screen.getByTestId("run-synthetic-notice")).toHaveTextContent("no van al modelo ni a los informes de la ejecución");
  });

  it("says how the run works and what it can cost, from the server's own limits (X-39, X-44)", async () => {
    const harness = renderApp({ runService: scriptedRunService({ config: RUN_CONFIG_OPEN }) });
    await runToCases(harness);
    await openRunDialog(harness);
    expect(screen.getByTestId("run-agent-note")).toHaveTextContent("El agente decide cómo llegar (menú, buscador, enlaces) a partir de lo que ve en la página.");
    expect(screen.getByTestId("run-agent-note")).toHaveTextContent("hasta 400.000 tokens");
    expect(screen.getByTestId("run-agent-note")).toHaveTextContent("quedan bloqueados");
  });

  it("open mode: explains that any public https site works, suggests nothing, asks for https and accepts any site", async () => {
    const harness = renderApp();
    await runToCases(harness);
    await openRunDialog(harness);
    const { user } = harness;

    expect(screen.getByTestId("run-url")).toHaveValue("");
    expect(screen.getByTestId("run-url-hint")).toHaveTextContent("Puede escribir cualquier sitio público con https. Solo se navega dentro del sitio que escriba.");
    expect(screen.getByTestId("run-url-hint")).not.toHaveTextContent("Sitios permitidos");
    expect(screen.getByTestId("run-responsible-notice")).toHaveTextContent("Ejecute solo en sitios que le pertenecen o que tiene permiso de probar. Algunos sitios bloquean la automatización.");

    await user.type(screen.getByTestId("run-url"), "http://www.amazon.com/");
    await user.click(screen.getByTestId("run-start"));
    expect(screen.getByTestId("run-url-error")).toHaveTextContent("debe empezar por https://");

    await user.clear(screen.getByTestId("run-url"));
    await user.type(screen.getByTestId("run-url"), "https://user:pw@www.amazon.com/");
    await user.click(screen.getByTestId("run-start"));
    expect(screen.getByTestId("run-url-error")).toHaveTextContent("no puede incluir usuario ni contraseña");

    // Any https site passes the browser's check: the server decides about addresses.
    await user.clear(screen.getByTestId("run-url"));
    await user.type(screen.getByTestId("run-url"), "https://www.amazon.com/");
    await keepFirstCases(harness, 1);
    await user.click(screen.getByTestId("run-start"));
    await tick(harness, 0);
    expect(screen.getByTestId("tab-execution")).toBeInTheDocument();
  });

  it("open mode with explicit extras names them; the server's 400 for a refused site is shown in Spanish", async () => {
    const refusal = "El sitio «intranet.example» apunta a una dirección interna o privada, que no está permitida.";
    const service = scriptedRunService({
      config: { ...RUN_CONFIG_OPEN, allowedHosts: ["localhost:3000"] },
      start: { ok: false, kind: "rejected", status: 400, message: refusal },
    });
    const harness = renderApp({ runService: service });
    await runToCases(harness);
    await openRunDialog(harness);
    expect(screen.getByTestId("run-url-hint")).toHaveTextContent("También están permitidos: localhost:3000.");

    await harness.user.type(screen.getByTestId("run-url"), "https://intranet.example/");
    await harness.user.click(screen.getByTestId("run-start"));
    await tick(harness, 0);
    expect(screen.getByTestId("run-dialog")).toBeInTheDocument();
    expect(screen.getByTestId("run-start-error")).toHaveTextContent(refusal);
    expect(service.startRequests[0]!.baseUrl).toBe("https://intranet.example/");
  });

  it("an older server without openMode keeps the list behavior", async () => {
    const { openMode: _openMode, ...oldConfig } = RUN_CONFIG;
    const harness = renderApp({ runService: scriptedRunService({ config: oldConfig }) });
    await runToCases(harness);
    await openRunDialog(harness);
    expect(screen.getByTestId("run-url-hint")).toHaveTextContent("Sitios permitidos: www.saucedemo.com");
  });

  it("does not start with an empty address, no case or a bad name, and says what is wrong (list mode)", async () => {
    const harness = renderApp({ runService: scriptedRunService({ config: RUN_CONFIG }) });
    await runToCases(harness);
    await openRunDialog(harness);
    const { user } = harness;

    await user.clear(screen.getByTestId("run-url"));
    await user.click(screen.getByTestId("run-start"));
    expect(screen.getByTestId("run-url-error")).toHaveTextContent("Escriba la dirección");
    expect(screen.getByTestId("run-url")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByTestId("run-url")).toHaveFocus();

    await user.type(screen.getByTestId("run-url"), "https://evil.example/");
    await user.click(screen.getByTestId("run-start"));
    expect(screen.getByTestId("run-url-error")).toHaveTextContent("no está en la lista de permitidos");

    await user.clear(screen.getByTestId("run-url"));
    await user.type(screen.getByTestId("run-url"), "https://www.saucedemo.com/");
    await user.click(screen.getByTestId("run-data-add"));
    await user.type(screen.getByTestId("run-data-1-name"), "Mala Clave");
    await user.type(screen.getByTestId("run-data-1-value"), "x");
    await user.click(screen.getByTestId("run-start"));
    expect(screen.getByTestId("run-data-1-name-error")).toHaveTextContent("minúsculas");
    expect(screen.getByTestId("run-data-1-name")).toHaveFocus();

    for (const box of within(screen.getByTestId("run-cases")).getAllByRole("checkbox")) {
      if ((box as HTMLInputElement).checked) await user.click(box);
    }
    await user.click(screen.getByTestId("run-start"));
    expect(screen.getByTestId("run-cases-error")).toHaveTextContent("Seleccione al menos un caso");

    expect(screen.queryByTestId("tab-execution")).not.toBeInTheDocument();
  });

  it("shows the values as plain text, allows at most 30 data rows and lets the person remove one (X-37, X-96)", async () => {
    const harness = renderApp();
    await runToCases(harness);
    await openRunDialog(harness);
    const { user } = harness;

    for (let count = 0; count < 32; count += 1) {
      await user.click(screen.getByTestId("run-data-add"));
    }
    expect(screen.queryByTestId("run-data-31-name")).not.toBeInTheDocument();
    // Visible, not masked, and not offered to the browser's password or autofill features.
    const value = screen.getByTestId("run-data-30-value");
    expect(value).toHaveAttribute("type", "text");
    expect(value).toHaveAttribute("autocomplete", "off");
    expect(value).toHaveAttribute("spellcheck", "false");
    await user.type(value, SENTINEL);
    expect(value).toHaveValue(SENTINEL);
    expect(screen.getByTestId("run-data-limit")).toHaveTextContent("como máximo 30");
    expect(screen.getByTestId("run-data-add")).toHaveAttribute("aria-disabled", "true");

    await user.click(screen.getByTestId("run-data-30-remove"));
    expect(screen.queryByTestId("run-data-30-name")).not.toBeInTheDocument();
    expect(screen.queryByTestId("run-data-limit")).not.toBeInTheDocument();
  });

  it("is operated with the keyboard: it opens on the address, traps Tab, and Escape returns focus to the action", async () => {
    const harness = renderApp();
    await runToCases(harness);
    const { user } = harness;
    await approveCases(user, 1);
    await openTab(user, "test-cases");
    const opener = await tabTo(user, "run-on-web");
    await user.keyboard("{Enter}");
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByTestId("run-url")).toHaveFocus();
    // Tab never leaves the dialog: after the last control it comes back to the first.
    const dialog = screen.getByTestId("run-dialog");
    for (let turn = 0; turn < 80 && document.activeElement !== screen.getByTestId("run-start"); turn += 1) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    expect(screen.getByTestId("run-start")).toHaveFocus();
    await user.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);

    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("run-dialog")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it("refuses more than 20 cases with the limit in the message", async () => {
    const clock = createFakeClock(0);
    const service = scriptedRunService();
    const controller = createRunController({ service, clock });
    controller.openConfig();
    const api: SessionApi = {
      controller: createSessionController({ service: { review: vi.fn(), improve: vi.fn(), verify: vi.fn() }, clock }),
      clock,
      modelChoice: createModelChoice(),
      gherkin: createGherkinChoice(),
      exampleTables: createExamplesStore(),
      scenarioStore: null,
      simulated: false,
      runs: { controller, service },
      testData: createTestDataStore(),
    };
    const cases = Array.from({ length: 21 }, (_, index) => makeTestCase(`TC-${String(index + 1).padStart(3, "0")}`));
    render(
      <SessionApiContext.Provider value={api}>
        <RunDialog cases={cases} dataAuthorization={{ classification: "synthetic" }} provisional={false} />
      </SessionApiContext.Provider>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    // Only the first 20 start selected: the 21st is added by the person.
    expect(screen.getByTestId("run-cases-count")).toHaveTextContent("20 de 21");
    await userEvent.setup().click(screen.getByTestId("run-case-tc-021"));
    expect(screen.getByTestId("run-cases-count")).toHaveTextContent("21 de 21");
    expect(screen.getByTestId("run-cases-error")).toHaveTextContent("como máximo 20");
    await userEvent.setup().click(screen.getByTestId("run-start"));
    expect(service.startRequests).toHaveLength(0);
    controller.dispose();
  });

  it("has no accessibility violations and every control has a test id", async () => {
    const harness = renderApp();
    await runToCases(harness);
    await openRunDialog(harness);
    await harness.user.click(screen.getByTestId("run-data-add"));
    await harness.user.click(screen.getByTestId("run-start"));
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
    expect(missingTestIds()).toEqual([]);
  });
});

describe("the Ejecución tab (X-19, X-22, AC-X11)", () => {
  it("shows the steps as the server reports them and ends with every kind of verdict", async () => {
    const harness = renderApp();
    await startSimulatedRun(harness);

    // The tab exists, is selected and has the focus; the notice of every view is there from the start.
    expect(screen.getByTestId("tab-execution")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("tab-execution")).toHaveFocus();
    expect(screen.getByTestId("execution-notice")).toHaveTextContent("pendiente de revisión humana");
    expect(screen.getByTestId("execution-notice")).toHaveTextContent("no es un defecto confirmado");
    expect(screen.getByTestId("execution-status")).toHaveTextContent("En curso");
    expect(screen.getByTestId("execution-cancel")).toBeInTheDocument();

    await tick(harness, 1000);
    expect(screen.getByTestId("execution-exploration")).toHaveTextContent("Correcta (2 páginas leídas)");
    // The agent looks at the page first: the case is running and has no step yet. Nothing was planned beforehand.
    expect(statusOf("tc-001")).toContain("En curso");
    expect(screen.queryByTestId("execution-step-tc-001-1")).not.toBeInTheDocument();

    // Steps appear one by one as the agent decides them, each with its reason, and the one in progress says so.
    await seconds(harness, 3);
    expect(screen.getByTestId("execution-step-tc-001-1-status")).toHaveTextContent("Falló");
    expect(screen.getByTestId("execution-step-tc-001-1-reason")).toHaveTextContent("Razón del agente: Intento cerrar la ventana promocional con su botón «×».");
    // Each step says which step of the case it serves, or that it only clears a notice (X-49).
    expect(screen.getByTestId("execution-step-tc-001-1-advances")).toHaveTextContent("Quitando un aviso");
    expect(screen.getByTestId("execution-step-tc-001-2-status")).toHaveTextContent("Hecho");
    // The agent wanted to give up and was refused: a note, not a failed action (X-69).
    expect(screen.getByTestId("execution-step-tc-001-3-status")).toHaveTextContent("Rechazado");
    expect(screen.getByTestId("execution-step-tc-001-3-advances")).toHaveTextContent("Intento rechazado");
    expect(screen.getByTestId("execution-step-tc-001-3-giveup")).toHaveTextContent("Intento rechazado: el agente quiso rendirse y se le pidió probar otra vía");
    expect(screen.queryByTestId("execution-step-tc-001-3-refused")).not.toBeInTheDocument();
    expect(screen.queryByTestId("execution-step-tc-001-3-observed")).not.toBeInTheDocument();
    expect(screen.getByTestId("execution-step-tc-001-4-status")).toHaveTextContent("En curso");
    expect(screen.queryByTestId("execution-step-tc-001-5")).not.toBeInTheDocument();

    // The recovery names what it does and how the pop-up closed (X-67); the case shows its progress live.
    await seconds(harness, 3);
    expect(screen.getByTestId("execution-step-tc-001-4-advances")).toHaveTextContent("Cerrando ventana emergente");
    expect(screen.getByTestId("execution-step-tc-001-4-strategy")).toHaveTextContent("Cómo se cerró: Strategy used: clicked a close control");
    expect(screen.getByTestId("execution-step-tc-001-5-advances")).toHaveTextContent("Paso 1 del caso");
    expect(screen.getByTestId("execution-case-tc-001-progress")).toHaveTextContent("Avance: 1 de 2 pasos");

    await seconds(harness, 20);
    expect(screen.getByTestId("execution-status")).toHaveTextContent("Terminada");
    expect(screen.queryByTestId("execution-cancel")).not.toBeInTheDocument();
    expect(statusOf("tc-001")).toContain("Pasó");
    expect(statusOf("tc-002")).toContain("Falló");
    expect(statusOf("tc-003")).toContain("Bloqueado");
    expect(statusOf("tc-004")).toContain("Bloqueado");
    expect(statusOf("tc-005")).toContain("Bloqueado");
    expect(screen.getByTestId("execution-case-tc-001-progress")).toHaveTextContent("Avance: 2 de 2 pasos");

    // The agent that wanders is stopped and the screen says so clearly, with its progress and the trace it left.
    expect(screen.getByTestId("execution-case-tc-003-drift")).toHaveTextContent("El agente no avanza hacia el caso");
    expect(screen.getByTestId("execution-case-tc-003-progress")).toHaveTextContent("Avance: 1 de 2 pasos");
    expect(screen.getByTestId("execution-step-tc-003-9-status")).toHaveTextContent("Hecho");
    expect(screen.getByTestId("execution-case-tc-003-reason")).toHaveTextContent("8 acciones sin llegar a un paso nuevo");
    expect(screen.queryByTestId("execution-case-tc-004-drift")).not.toBeInTheDocument();

    // A proposal the executor refused is marked and explained; there is no "Reparado" any more.
    expect(screen.getByTestId("execution-step-tc-001-8-status")).toHaveTextContent("Rechazado");
    expect(screen.getByTestId("execution-step-tc-001-8-refused")).toHaveTextContent("no cuenta para el veredicto");
    expect(screen.getByTestId("execution-step-tc-001-8-observed")).toHaveTextContent("not in the case");
    expect(screen.queryByText(/Reparado/)).not.toBeInTheDocument();
    // A failure says what was expected, what was seen and shows the screenshot with a description. The product is not sold: failed, not blocked (X-72).
    expect(screen.getByTestId("execution-case-tc-002-expected")).toHaveTextContent("Esperado:");
    expect(screen.getByTestId("execution-case-tc-002-observed")).toHaveTextContent("No encontramos productos que coincidan");
    expect(screen.getByTestId("execution-case-tc-002-screenshot")).toHaveAttribute("alt", expect.stringContaining("falló el paso 4 del caso TC-002"));
    expect(screen.getByTestId("execution-step-tc-002-4-image")).toBeInTheDocument();
    // The blocked cases say why: the budget ended. Their reason is labelled for the person.
    expect(screen.getByTestId("execution-case-tc-004-reason")).toHaveTextContent("Por qué se detuvo: The token budget");
    expect(screen.getByTestId("execution-case-tc-005-reason")).toHaveTextContent("token budget");
    // The summary: tokens and how much of the budget they were.
    expect(screen.getByTestId("execution-totals")).toHaveTextContent("1 pasaron, 1 fallaron, 3 bloqueados.");
    expect(screen.getByTestId("execution-duration")).toHaveTextContent(/\d+ s/);
    expect(screen.getByTestId("execution-model")).toHaveTextContent("fixture-model");
    // The token cards are not shown; only the notice that the budget ran out stays, since it explains the blocked cases.
    expect(screen.queryByTestId("execution-tokens")).toBeNull();
    expect(screen.getByTestId("execution-budget")).toHaveTextContent("Se agotó: el caso en curso y los siguientes quedaron bloqueados");
    expect(screen.getByTestId("execution-budget")).not.toHaveTextContent("78.000");
    expect(screen.getByTestId("tab-execution")).toHaveTextContent("1 de 5 pasaron");
  });

  it("announces each case that finishes and the end of the run in the live region", async () => {
    const harness = renderApp();
    await startSimulatedRun(harness);
    const live = screen.getByTestId("live-region");
    const seen: string[] = [];
    const observer = new MutationObserver(() => seen.push(live.textContent ?? ""));
    observer.observe(live, { childList: true, characterData: true, subtree: true });
    for (let second = 0; second < 30; second += 1) {
      await tick(harness, 1000);
    }
    observer.disconnect();
    const said = seen.join("\n");
    expect(said).toContain("Caso TC-001: pasó.");
    expect(said).toContain("Caso TC-002: falló.");
    expect(said).toContain("Caso TC-003: bloqueado.");
    expect(said).toContain("Caso TC-005: bloqueado.");
    expect(said).toContain("Ejecución detenida: se agotó el presupuesto de tokens. 1 pasaron, 1 fallaron, 3 bloqueados.");
    expect(said).toContain("Pendiente de revisión humana.");
  });

  it("cancels a run that is going on and keeps the results collected so far", async () => {
    const harness = renderApp();
    await startSimulatedRun(harness);
    await seconds(harness, 4);
    await harness.user.click(screen.getByTestId("execution-cancel"));
    await tick(harness, 0);

    expect(screen.getByTestId("execution-status")).toHaveTextContent("Cancelada");
    expect(screen.queryByTestId("execution-cancel")).not.toBeInTheDocument();
    expect(screen.getByTestId("execution-case-tc-001-verdict")).toBeInTheDocument();
    expect(screen.getByTestId("execution-notice")).toBeInTheDocument();
    expect(screen.getByTestId("execution-export")).toBeInTheDocument();
    await seconds(harness, 30);
    expect(screen.getByTestId("execution-status")).toHaveTextContent("Cancelada");
  });

  it("has no accessibility violations while it runs and once it ended", async () => {
    const harness = renderApp();
    await startSimulatedRun(harness);
    await seconds(harness, 3);
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
    await seconds(harness, 20);
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
    expect(missingTestIds()).toEqual([]);
  });

  it("is forgotten, and its run cancelled, when a new review starts", async () => {
    const harness = renderApp();
    await startSimulatedRun(harness);
    await seconds(harness, 2);
    await harness.user.click(screen.getByTestId("new-review"));
    await harness.user.click(screen.getByTestId("new-review-confirm"));
    expect(screen.queryByTestId("tab-execution")).not.toBeInTheDocument();
    expect(screen.getByTestId("screen-input")).toBeInTheDocument();
  });
});

describe("an image after every executed step (X-54, X-57, AC-X30, AC-X33)", () => {
  const finishedRun = async (harness: AppHarness) => {
    await startSimulatedRun(harness);
    await seconds(harness, 30);
    expect(screen.getByTestId("execution-status")).toHaveTextContent("Terminada");
  };

  it("shows a lazy thumbnail under each executed step with the case step and the result as its text, and none for a refused one", async () => {
    const harness = renderApp();
    await finishedRun(harness);

    const first = screen.getByTestId("execution-step-tc-001-1-image-thumbnail");
    expect(first).toHaveAttribute("alt", 'Quitando un aviso: Click button "×", resultado falló');
    expect(first).toHaveAttribute("loading", "lazy");
    expect(first.getAttribute("src")).toMatch(/^data:image\/svg\+xml/);
    expect(screen.getByTestId("execution-step-tc-001-5-image-thumbnail")).toHaveAttribute("alt", expect.stringMatching(/^Paso 1 del caso: Fill/));
    // A check that failed says so in its text alternative.
    expect(screen.getByTestId("execution-step-tc-002-4-image-thumbnail")).toHaveAttribute("alt", expect.stringMatching(/^Paso 2 del caso: .*, resultado falló$/));
    // The refused decisions never ran: no image and no "sin imagen" either. That includes the refused give-up note.
    for (const refused of ["3", "8"]) {
      expect(screen.getByTestId(`execution-step-tc-001-${refused}-status`)).toHaveTextContent("Rechazado");
      expect(screen.queryByTestId(`execution-step-tc-001-${refused}-image`)).not.toBeInTheDocument();
      expect(screen.queryByTestId(`execution-step-tc-001-${refused}-no-image`)).not.toBeInTheDocument();
    }
    // The wandering case keeps an image for each of its nine steps.
    expect(screen.getAllByTestId(/^execution-step-tc-003-\d+-image$/)).toHaveLength(9);
    expect(screen.getByTestId("execution-images-notice")).toHaveTextContent("pueden mostrar los valores de datos de prueba");
  });

  it("opens larger with Enter and with a click, traps focus, and closes with the button or Escape returning focus to the thumbnail", async () => {
    const harness = renderApp();
    await finishedRun(harness);
    const thumb = screen.getByTestId("execution-step-tc-001-7-image");
    expect(thumb.tagName).toBe("BUTTON");
    expect(thumb).toHaveAccessibleName(expect.stringContaining("Ampliar la imagen. Paso 2 del caso"));

    thumb.focus();
    await harness.user.keyboard("{Enter}");
    const dialog = screen.getByTestId("execution-image-dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(within(dialog).getByTestId("execution-image-large")).toHaveAttribute("alt", expect.stringContaining("Paso 2 del caso"));
    expect(screen.getByTestId("execution-image-close")).toHaveFocus();
    // Tab stays inside the dialog.
    await harness.user.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
    await harness.user.keyboard("{Enter}");
    expect(screen.queryByTestId("execution-image-dialog")).not.toBeInTheDocument();
    expect(thumb).toHaveFocus();

    await harness.user.click(thumb);
    expect(screen.getByTestId("execution-image-dialog")).toBeInTheDocument();
    await harness.user.keyboard("{Escape}");
    expect(screen.queryByTestId("execution-image-dialog")).not.toBeInTheDocument();
    expect(thumb).toHaveFocus();
  });

  it("says «Sin imagen» for a step that ran without one, and the step keeps its result", async () => {
    const snapshot = makeFinishedSnapshot({ images: false });
    const harness = renderApp({ runService: scriptedRunService({ getRun: () => ({ ok: true, run: snapshot }) }) });
    await runToCases(harness);
    await openRunDialog(harness);
    await harness.user.click(screen.getByTestId("run-start"));
    await tick(harness, 0);
    await tick(harness, 1000);

    expect(screen.getByTestId("execution-step-tc-001-1-status")).toHaveTextContent("Hecho");
    expect(screen.getByTestId("execution-step-tc-001-1-no-image")).toHaveTextContent("Sin imagen");
    expect(screen.queryByTestId("execution-step-tc-001-1-image")).not.toBeInTheDocument();
  });

  it("has no accessibility violations with the thumbnails and with the enlarged image open", async () => {
    const harness = renderApp();
    await finishedRun(harness);
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
    await harness.user.click(screen.getByTestId("execution-step-tc-001-5-image"));
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
    expect(missingTestIds()).toEqual([]);
  });
});

describe("a connection that fails (X-19)", () => {
  it("says it lost the connection after 3 failures and resumes the same run on retry", async () => {
    let calls = 0;
    const service = scriptedRunService({
      getRun: () => {
        calls += 1;
        return calls <= 3 ? { ok: false, kind: "unreachable" } : { ok: true, run: makeFinishedSnapshot() };
      },
    });
    const harness = renderApp({ runService: service });
    await runToCases(harness);
    await openRunDialog(harness);
    await harness.user.click(screen.getByTestId("run-start"));
    await tick(harness, 0);
    expect(screen.queryByTestId("execution-connection-lost")).not.toBeInTheDocument();

    await tick(harness, 1000);
    await tick(harness, 1000);
    const lost = screen.getByTestId("execution-connection-lost");
    expect(lost).toHaveTextContent("Perdí la conexión con el servidor");
    expect(lost).toHaveTextContent("puede seguir en marcha");
    expect(screen.getByTestId("live-region")).toHaveTextContent("Perdí la conexión");

    await harness.user.click(screen.getByTestId("execution-retry"));
    await tick(harness, 0);
    expect(service.getRunCalls.every((id) => id === RUN_ID)).toBe(true);
    expect(screen.queryByTestId("execution-connection-lost")).not.toBeInTheDocument();
    expect(screen.getByTestId("execution-status")).toHaveTextContent("Terminada");
  });

  it("shows the server's Spanish refusal in the dialog and keeps it open, with the data still there to fix and retry (X-82, X-83)", async () => {
    const service = scriptedRunService({ start: { ok: false, kind: "rejected", status: 409, message: "Ya hay una ejecución en curso. Espere a que termine." } });
    const harness = renderApp({ runService: service });
    await runToCases(harness);
    await openRunDialog(harness);
    await harness.user.click(screen.getByTestId("run-data-add"));
    await harness.user.type(screen.getByTestId("run-data-1-name"), "clave");
    await harness.user.type(screen.getByTestId("run-data-1-value"), SENTINEL);
    await harness.user.click(screen.getByTestId("run-start"));
    await tick(harness, 0);

    expect(screen.getByTestId("run-dialog")).toBeInTheDocument();
    expect(screen.getByTestId("run-start-error")).toHaveTextContent("Ya hay una ejecución en curso");
    expect(screen.getByTestId("run-start-error")).not.toHaveTextContent("se borraron al enviar");
    expect(service.startRequests[0]!.testData).toEqual([{ name: "clave", value: SENTINEL }]);
    // Revised rule: what was typed is not erased when the run starts.
    expect(screen.getByTestId("run-data-1-value")).toHaveValue(SENTINEL);
    expect(screen.getByTestId("run-data-1-name")).toHaveValue("clave");
  });

  it("does not start a second run from the cases tab while one is going on", async () => {
    const service = scriptedRunService({ getRun: () => ({ ok: true, run: makeRunSnapshot() }) });
    const harness = renderApp({ runService: service });
    await runToCases(harness);
    await openRunDialog(harness);
    await harness.user.click(screen.getByTestId("run-start"));
    await tick(harness, 0);
    await openTab(harness.user, "test-cases");
    expect(screen.getByTestId("run-on-web")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("run-on-web-hint")).toHaveTextContent("Ya hay una ejecución en curso");
    await harness.user.click(screen.getByTestId("run-on-web"));
    expect(screen.queryByTestId("run-dialog")).not.toBeInTheDocument();
  });
});

describe("exports (X-23, AC-X12) and test data (X-27)", () => {
  it("downloads the spec and both reports, with the notice and with no test data value anywhere", async () => {
    const capture = captureDownloads();
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(" ")));
    }
    const harness = renderApp();
    await runToCases(harness);
    await openRunDialog(harness);
    await keepFirstCases(harness, 4);
    await harness.user.type(screen.getByTestId("run-url"), "https://www.saucedemo.com/");
    await harness.user.click(screen.getByTestId("run-data-add"));
    await harness.user.type(screen.getByTestId("run-data-1-name"), "username");
    await harness.user.type(screen.getByTestId("run-data-1-value"), SENTINEL);
    await harness.user.click(screen.getByTestId("run-start"));
    await tick(harness, 0);
    // Revised rule (X-82): the value stays in the session's test data editor, so it is not absent from the page any
    // more. What must stay clean is the live region (announcements), the reports, the spec and the console.
    expect(screen.getByTestId("live-region")).not.toHaveTextContent(SENTINEL);
    for (let second = 0; second < 25; second += 1) {
      await tick(harness, 1000);
    }

    await harness.user.click(screen.getByTestId("execution-export-spec"));
    await harness.user.click(screen.getByTestId("execution-export-json"));
    await harness.user.click(screen.getByTestId("execution-export-txt"));
    expect(capture.downloads).toEqual(["ejecucion-2026-12-17.spec.ts", "informe-ejecucion-2026-12-17.json", "informe-ejecucion-2026-12-17.txt"]);
    const [spec, json, text] = await Promise.all(capture.blobs.map((blob) => blob.text()));

    expect(spec).toContain('from "@playwright/test"');
    // Written from the trace: what worked, the accepted check, none of the refused proposal.
    expect(spec).toContain('page.getByRole("searchbox", { name: "Buscar", exact: true }).fill("auriculares inalámbricos")');
    expect(spec).toContain("// Obstacle (a dialog or banner that blocked the page): Le pido al navegador que cierre la ventana emergente.");
    expect(spec).toContain("await dismissOverlay(page);");
    expect(spec).not.toContain("wanted to give up");
    expect(spec).toContain("// Case step 1: Escribo la búsqueda para llegar al producto.");
    expect(spec).not.toContain("Envío gratis");
    expect(spec).not.toContain("{{");
    // The report says which case step each action served, and how far each case got.
    const report = JSON.parse(json!) as { cases: { reachedSteps: number; steps: { advances: number | string; status: string; image: string | null }[] }[] };
    expect(report).toMatchObject({ notice: expect.stringContaining("pendiente de revisión humana"), reviewStatus: "proposed" });
    expect(report.cases[0]!.steps[0]!.advances).toBe("obstacle");
    // Each executed step lists its image file; the report says the images may show test data values.
    const reportSteps = report.cases[0]!.steps;
    expect(reportSteps.filter((step) => step.status !== "refused").every((step) => typeof step.image === "string")).toBe(true);
    expect(reportSteps.filter((step) => step.status === "refused").every((step) => step.image === null)).toBe(true);
    expect(JSON.parse(json!)).toMatchObject({ imagesNotice: expect.stringContaining("pueden mostrar los valores de datos de prueba") });
    expect(text).toContain("Imagen: TC-001-step-1-1.jpg");
    expect(text).toContain("pueden mostrar los valores de datos de prueba");
    expect(report.cases[2]).toMatchObject({ reachedSteps: 1, totalSteps: 2 });
    expect(text).toContain("(Quitando un aviso)");
    // The notes and the recovery are in both reports (X-67, X-69): the refused give-up has no image, the pop-up strategy is said.
    const noted = JSON.parse(json!) as { cases: { steps: { action?: string; note?: string; status: string; image: string | null }[] }[] };
    expect(noted.cases[0]!.steps.find((step) => step.action === "give_up")).toMatchObject({ status: "refused", image: null, note: expect.stringContaining("quiso rendirse") });
    expect(noted.cases[0]!.steps.some((step) => step.action === "dismiss_overlay" && step.status === "ok")).toBe(true);
    expect(text).toContain("(Intento rechazado) El agente quiso rendirse");
    expect(text).toContain("(Cerrando ventana emergente) Dismiss the dialog or overlay");
    expect(text).toContain("observado: Strategy used: clicked a close control");
    expect(text).toContain("Avance: 1 de 2 pasos");
    expect(text).toContain("no es un defecto confirmado");
    expect(screen.getByTestId("execution-export-status")).toHaveTextContent("informe-ejecucion-2026-12-17.txt");

    for (const [label, content] of [["spec", spec], ["JSON", json], ["text", text], ["live region", screen.getByTestId("live-region").textContent], ["console", logged.join("\n")]] as const) {
      expect(content, label).not.toContain(SENTINEL);
    }
  });
});
