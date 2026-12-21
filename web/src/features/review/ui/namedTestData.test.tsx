import { act, screen } from "@testing-library/react";
import { axe } from "vitest-axe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TestCase } from "@contract";
import { RESPONSE_FIXTURES } from "../../../fixtures";
import { captureDownloads, type DownloadCapture } from "../../../test/downloads";
import { makeCompleted, makeTestCase } from "../../../test/builders";
import { generateProvisionalCases, renderApp, submitExample, type AppHarness } from "../../../test/renderApp";
import { RUN_CONFIG_OPEN, scriptedRunService } from "../../../test/runService";
import { sequenceService } from "../../../test/services";

/** Cases whose steps name their data ({{usuario}}), end to end in jsdom with a fake service. */

const SENTINEL = "Zq7-PANEL-VALUE-7712";
const WAIT = { timeout: 4000 };
let capture: DownloadCapture;
beforeEach(() => {
  capture = captureDownloads();
});
afterEach(() => {
  vi.restoreAllMocks();
});

const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
  });

const named = (id: string, overrides: Partial<TestCase> = {}): TestCase =>
  makeTestCase(id, {
    title: `Acceso ${id}`,
    testData: ["usuario: standard_user", "contrasena: <valor de contrasena>"],
    steps: ["Introduce {{usuario}} en Username", "Introduce {{contrasena}} en Password", "Pulsa Login"],
    preconditions: ["La cuenta {{usuario}} existe"],
    expectedResult: "Se muestra el catálogo.",
    missingInformation: ["Falta el valor de los datos de prueba: contrasena."],
    ...overrides,
  });

async function toCases(runService = scriptedRunService({ config: RUN_CONFIG_OPEN })) {
  const analysis = { ...(structuredClone(RESPONSE_FIXTURES.completedRich) as object), testCases: [], mode: "analysis" };
  const cases = makeCompleted({ mode: "cases", findings: [], questions: [], assumptions: [], testCases: [named("TC-001"), makeTestCase("TC-002", { testData: [], steps: ["Abre la tienda"], preconditions: [] })] });
  const { service, calls } = sequenceService(analysis, cases);
  const harness = renderApp({ service, runService });
  await submitExample(harness, "login-ambiguous");
  await harness.advance(3000);
  await screen.findByTestId("tab-test-cases", {}, WAIT);
  await generateProvisionalCases(harness);
  await screen.findByTestId("test-case-tc-001", {}, WAIT);
  return { harness, calls, runService };
}

const open = (harness: AppHarness, id: string) => harness.user.click(screen.getByTestId(`test-case-${id}-toggle`));

describe("the case card shows the names (5)", () => {
  it("steps, preconditions and data lines show the names as chips; a datum without a value says so", async () => {
    const { harness } = await toCases();
    await open(harness, "tc-001");
    const steps = screen.getByTestId("test-case-tc-001-steps");
    expect(steps).toHaveTextContent("Introduce {{usuario}} en Username");
    expect(steps.querySelectorAll("code.data-name")).toHaveLength(2);
    const data = screen.getByTestId("test-case-tc-001-test-data");
    expect(data).toHaveTextContent("usuario: standard_user");
    expect(data).toHaveTextContent("contrasena: falta el valor (valor de contrasena)");
    expect(screen.getByText("Falta el valor de los datos de prueba: contrasena.")).toBeInTheDocument();
    // A case with no data has no chips.
    await open(harness, "tc-002");
    expect(screen.getByTestId("test-case-tc-002-steps").querySelector("code.data-name")).toBeNull();
    expect(await axe(document.body, { rules: { "color-contrast": { enabled: false } } })).toHaveNoViolations();
  });
});

describe("the panel and the names (5)", () => {
  it("suggests the name with its value, lists the name that still needs one, and fills a row for it by name", async () => {
    const { harness } = await toCases();
    const { user } = harness;
    expect(screen.getByTestId("test-data-suggestion-usuario")).toHaveTextContent("usuario = standard_user");
    expect(screen.queryByTestId("test-data-suggestion-contrasena")).not.toBeInTheDocument();
    expect(screen.getByTestId("test-data-needed-contrasena")).toHaveTextContent("{{contrasena}}");
    expect(screen.getByTestId("test-data-needed-contrasena")).toHaveTextContent("valor de contrasena");
    expect(screen.getByTestId("test-data-coverage-tc-001")).toHaveTextContent("0 de 2 datos cubiertos");
    // The person's name is never renamed: they add the suggestion and the needed one, and give the value.
    await user.click(screen.getByTestId("test-data-add-usuario"));
    await user.click(screen.getByTestId("test-data-needed-add-contrasena"));
    expect(screen.getByTestId("test-data-1-name")).toHaveValue("usuario");
    expect(screen.getByTestId("test-data-2-name")).toHaveValue("contrasena");
    await user.type(screen.getByTestId("test-data-2-value"), SENTINEL);
    expect(screen.getByTestId("test-data-coverage-tc-001")).toHaveTextContent("2 de 2 datos cubiertos");
    expect(screen.queryByTestId("test-data-needed")).not.toBeInTheDocument();
  });

  it("says before the run which names the chosen cases lack, and stops saying it when the panel has them", async () => {
    const { harness } = await toCases();
    const { user } = harness;
    await user.click(screen.getByTestId("test-case-tc-001-approve"));
    await user.click(screen.getByTestId("run-on-web"));
    await screen.findByTestId("run-dialog", {}, WAIT);
    await settle();
    expect(screen.getByTestId("run-missing-data")).toHaveTextContent("{{usuario}}");
    expect(screen.getByTestId("run-missing-data")).toHaveTextContent("{{contrasena}}");
    expect(screen.getByTestId("run-missing-data")).toHaveTextContent("quedarán bloqueados");
    await user.click(screen.getByTestId("run-data-add"));
    await user.type(screen.getByTestId("run-data-1-name"), "usuario");
    await user.type(screen.getByTestId("run-data-1-value"), "standard_user");
    expect(screen.getByTestId("run-missing-data")).not.toHaveTextContent("{{usuario}}");
    expect(screen.getByTestId("run-missing-data")).toHaveTextContent("{{contrasena}}");
  });

  it("the value typed in the panel goes in the run request and nowhere else: not to the model, not in the file without the option", async () => {
    const runService = scriptedRunService({ config: RUN_CONFIG_OPEN });
    const { harness, calls } = await toCases(runService);
    const { user } = harness;
    await user.click(screen.getByTestId("test-data-needed-add-contrasena"));
    await user.type(screen.getByTestId("test-data-1-value"), SENTINEL);
    await user.click(screen.getByTestId("open-export"));
    await user.click(screen.getByTestId("export-json"));
    await user.click(screen.getByTestId("export-markdown"));
    for (const blob of capture.blobs) expect(await blob.text()).not.toContain(SENTINEL);
    expect(JSON.stringify(calls)).not.toContain(SENTINEL);
    // With the option, only the existing section carries it.
    await user.click(screen.getByTestId("export-include-data"));
    await user.click(screen.getByTestId("export-markdown"));
    const text = await capture.blobs.at(-1)!.text();
    expect(text.split("\n").filter((line) => line.includes(SENTINEL))).toHaveLength(1);
  });
});
