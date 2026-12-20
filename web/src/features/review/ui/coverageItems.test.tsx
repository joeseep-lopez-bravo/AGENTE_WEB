import { screen, within } from "@testing-library/react";
import { axe } from "vitest-axe";
import { describe, expect, it } from "vitest";
import type { CompletedResponse, CoverageItem, ResponseMeta } from "@contract";
import { RESPONSE_FIXTURES } from "../../../fixtures";
import { expandRow, openTab, renderApp, runToResult } from "../../../test/renderApp";
import { fullResponseService } from "../../../test/services";

/**
 * K-11: the case cards say which coverage item each case covers and its risk; the Cobertura tab lists the items with
 * the cases that cover them, the state of the main flow, the counts and, when the result is partial, a warning that
 * does not rely on color. A `full` response carries its own meta, which is how these tests give it the coverage.
 */

const AXE_OPTIONS = { rules: { "color-contrast": { enabled: false } } };

const story = { kind: "story" } as const;
const ac1 = { kind: "acceptance_criterion", id: "AC-1" } as const;

const ITEMS: readonly CoverageItem[] = [
  { id: "CI-001", sourceRefs: [story, ac1], technique: "acceptance_criteria_based", kind: "main_flow", description: "A shopper with a gold card pays and gets the discount", risk: "high" },
  { id: "CI-002", sourceRefs: [ac1], technique: "boundary_value_analysis", kind: "boundary", description: "The order is exactly at the minimum", risk: "medium", group: "minimum order" },
  { id: "CI-003", sourceRefs: [ac1], technique: "boundary_value_analysis", kind: "boundary", description: "The order is just under the minimum", risk: "low", group: "minimum order" },
];

function responseWith(options: { partial: boolean; mainFlowCase?: boolean; withCoverage?: boolean }): CompletedResponse {
  const response = structuredClone(RESPONSE_FIXTURES.completedRich) as CompletedResponse;
  const mainFlowCase = options.mainFlowCase ?? true;
  if (options.withCoverage === false) return response;
  response.testCases = response.testCases.map((testCase, index) => {
    if (index === 0) return mainFlowCase ? { ...testCase, coverageItemId: "CI-001", riskLevel: "high" } : { ...testCase, coverageItemId: "CI-002", riskLevel: "medium" };
    if (index === 1) return { ...testCase, coverageItemId: "CI-002", riskLevel: "medium" };
    return testCase;
  });
  const meta: ResponseMeta = {
    ...response.meta,
    knowledgeVersion: "1.0.0",
    knowledgeModules: ["acceptance-criteria"],
    coverageItems: [...ITEMS],
    coverage: options.partial
      ? {
          items: 3,
          covered: 2,
          mainFlowCovered: mainFlowCase,
          status: "partial",
          failedChecks: ["case_missing: CI-003 has no case", "case_missing: again", "never_seen_code: SECRET-AGENT-TEXT", "targeted_repair_stage_2: the model did not answer"],
        }
      : { items: 3, covered: 2, mainFlowCovered: mainFlowCase, status: "complete" },
  };
  response.meta = meta;
  return response;
}

async function open(response: CompletedResponse, tab: "coverage" | "test-cases") {
  const harness = renderApp({ service: fullResponseService(response) });
  await runToResult(harness);
  await openTab(harness.user, tab);
  return harness;
}

describe("the Cobertura tab with a partial result (K-11)", () => {
  it("warns in a status region with a title and the failed checks in plain Spanish, once each, never the agent's text", async () => {
    await open(responseWith({ partial: true }), "coverage");
    const warning = screen.getByTestId("coverage-partial-warning");

    expect(warning).toHaveAttribute("role", "status");
    expect(warning).toHaveTextContent("Cobertura parcial.");
    const checks = within(screen.getByTestId("coverage-partial-checks")).getAllByRole("listitem");
    expect(checks.map((entry) => entry.textContent)).toEqual([
      "Hay elementos de cobertura sin su caso de prueba.",
      "El agente señaló una comprobación de cobertura que esta pantalla no reconoce y que no se pudo cumplir.",
      "La corrección automática del diseño de los casos (etapa 2) no se pudo completar.",
    ]);
    expect(screen.getByTestId("view-coverage")).not.toHaveTextContent("SECRET-AGENT-TEXT");
  });

  it("does not depend on color: the warning has an icon marked decorative and words; the items say 'Con caso' or 'Sin caso'", async () => {
    await open(responseWith({ partial: true }), "coverage");
    const warning = screen.getByTestId("coverage-partial-warning");
    expect(warning.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByTestId("coverage-item-ci-001-status")).toHaveTextContent("Con caso");
    expect(screen.getByTestId("coverage-item-ci-003-status")).toHaveTextContent("Sin caso");
  });

  it("lists each item with its kind, description, technique, risk and the cases that cover it, and the counts", async () => {
    await open(responseWith({ partial: true }), "coverage");
    const table = screen.getByTestId("coverage-items-table");
    expect(within(table).getAllByRole("columnheader").map((header) => header.textContent)).toEqual(["Elemento", "Técnica", "Riesgo", "Casos de prueba", "Estado"]);

    const first = screen.getByTestId("coverage-item-ci-001");
    expect(first).toHaveTextContent("CI-001 · Flujo principal");
    expect(first).toHaveTextContent("A shopper with a gold card pays and gets the discount");
    expect(first).toHaveTextContent("Basada en criterios de aceptación");
    expect(first).toHaveTextContent("Alto");
    expect(screen.getByTestId("coverage-item-ci-001-cases")).toHaveTextContent("TC-001");
    expect(screen.getByTestId("coverage-item-ci-002-cases")).toHaveTextContent("TC-002");
    expect(screen.getByTestId("coverage-item-ci-003-cases")).toHaveTextContent("Ninguno");
    expect(screen.getByTestId("coverage-item-ci-003")).toHaveClass("row-flagged");
    expect(screen.getByTestId("coverage-items-count")).toHaveTextContent("2 de 3 elementos tienen caso de prueba.");
  });

  it("says 'Flujo principal cubierto' when the main-flow item has a case", async () => {
    await open(responseWith({ partial: true }), "coverage");
    expect(screen.getByTestId("coverage-main-flow-status")).toHaveTextContent("Flujo principal cubierto");
  });

  it("says 'Falta el flujo principal' when it has none, with its own words and not only a color", async () => {
    await open(responseWith({ partial: true, mainFlowCase: false }), "coverage");
    const status = screen.getByTestId("coverage-main-flow-status");
    expect(status).toHaveTextContent("Falta el flujo principal");
    expect(status).toHaveClass("chip-coverage-uncovered");
  });

  it("keeps the table of criteria below the items", async () => {
    await open(responseWith({ partial: true }), "coverage");
    const view = screen.getByTestId("view-coverage");
    expect(within(view).getByTestId("coverage-table")).toBeInTheDocument();
    const items = screen.getByTestId("coverage-items");
    const criteria = screen.getByTestId("coverage-table");
    expect(items.compareDocumentPosition(criteria) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("has no detectable accessibility violations (the contrast rule needs a real browser: see npm run contrast)", async () => {
    const harness = await open(responseWith({ partial: true, mainFlowCase: false }), "coverage");
    expect(await axe(harness.container, AXE_OPTIONS)).toHaveNoViolations();
  });
});

describe("the Cobertura tab with a complete result, and without coverage items", () => {
  it("shows the items and no warning when the coverage is complete", async () => {
    await open(responseWith({ partial: false }), "coverage");
    expect(screen.getByTestId("coverage-items")).toBeInTheDocument();
    expect(screen.getByTestId("coverage-main-flow-status")).toHaveTextContent("Flujo principal cubierto");
    expect(screen.queryByTestId("coverage-partial-warning")).not.toBeInTheDocument();
  });

  it("shows exactly what it showed before for a response that carries no coverage items", async () => {
    await open(responseWith({ partial: false, withCoverage: false }), "coverage");
    expect(screen.getByTestId("view-coverage")).toBeInTheDocument();
    expect(screen.getByTestId("coverage-table")).toBeInTheDocument();
    expect(screen.queryByTestId("coverage-items")).not.toBeInTheDocument();
    expect(screen.queryByTestId("coverage-partial-warning")).not.toBeInTheDocument();
  });
});

describe("the case cards (K-11)", () => {
  it("show the coverage item and the risk next to the technique, and name them for a screen reader", async () => {
    await open(responseWith({ partial: false }), "test-cases");
    const item = screen.getByTestId("test-case-tc-001-coverage-item");
    expect(item).toHaveTextContent("CI-001");
    expect(item).toHaveTextContent("Elemento de cobertura:");
    expect(screen.getByTestId("test-case-tc-001-risk")).toHaveTextContent("Riesgo alto");
    expect(screen.getByTestId("test-case-tc-002-risk")).toHaveTextContent("Riesgo medio");
    expect(screen.getByTestId("test-case-tc-001-technique")).toBeInTheDocument();
  });

  it("show nothing of it for a case that has no coverage item", async () => {
    await open(responseWith({ partial: false }), "test-cases");
    expect(screen.queryByTestId("test-case-tc-003-coverage-item")).not.toBeInTheDocument();
    expect(screen.queryByTestId("test-case-tc-003-risk")).not.toBeInTheDocument();
  });

  it("describe the item in the detail: id, description and kind", async () => {
    const harness = await open(responseWith({ partial: false }), "test-cases");
    await expandRow(harness.user, "test-case-tc-002");
    expect(screen.getByTestId("test-case-tc-002-coverage-item-detail")).toHaveTextContent(
      "CI-002: The order is exactly at the minimum (Valor límite)",
    );
  });

  it("have no detectable accessibility violations with the new chips and the expanded detail", async () => {
    const harness = await open(responseWith({ partial: false }), "test-cases");
    await expandRow(harness.user, "test-case-tc-001");
    expect(await axe(harness.container, AXE_OPTIONS)).toHaveNoViolations();
  });
});
