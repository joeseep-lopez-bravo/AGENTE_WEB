import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RESPONSE_FIXTURES } from "../../../fixtures";
import { renderApp, runToResult } from "../../../test/renderApp";
import { fullResponseService } from "../../../test/services";

const TABS = ["problems", "questions", "test-cases", "coverage"] as const;

/** A `full` review: the test cases and the coverage tab are there from the first result, so all four tabs show. */
async function resultWithTabs() {
  const harness = renderApp({ service: fullResponseService(RESPONSE_FIXTURES.completedRich) });
  await runToResult(harness);
  return harness;
}

describe("result tabs: WAI-ARIA pattern (W-25)", () => {
  it("W-25: exposes tablist, tab and tabpanel with labels, counts and the Problemas view selected by default", async () => {
    await resultWithTabs();
    const list = screen.getByRole("tablist", { name: "Vistas del resultado" });
    const tabs = within(list).getAllByRole("tab");
    expect(tabs.map((tab) => tab.getAttribute("data-test-id"))).toEqual(TABS.map((id) => `tab-${id}`));
    expect(screen.getByTestId("tab-problems")).toHaveTextContent("Problemas 5");
    expect(screen.getByTestId("tab-questions")).toHaveTextContent("Preguntas 8");
    expect(screen.getByTestId("tab-test-cases")).toHaveTextContent("Casos de prueba 17");
    expect(screen.getByTestId("tab-coverage")).toHaveTextContent("Cobertura");

    expect(screen.getByTestId("tab-problems")).toHaveAttribute("aria-selected", "true");
    for (const id of TABS.slice(1)) {
      expect(screen.getByTestId(`tab-${id}`)).toHaveAttribute("aria-selected", "false");
    }
    for (const id of TABS) {
      const tab = screen.getByTestId(`tab-${id}`);
      const panel = screen.getByTestId(`tabpanel-${id}`);
      expect(panel).toHaveAttribute("role", "tabpanel");
      expect(tab.getAttribute("aria-controls")).toBe(panel.id);
      expect(panel.getAttribute("aria-labelledby")).toBe(tab.id);
      expect(panel.hidden).toBe(id !== "problems");
    }
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
  });

  it("W-25: uses a roving tabindex: only the selected tab is a Tab stop", async () => {
    const { user } = await resultWithTabs();
    expect(screen.getByTestId("tab-problems")).toHaveAttribute("tabindex", "0");
    for (const id of TABS.slice(1)) {
      expect(screen.getByTestId(`tab-${id}`)).toHaveAttribute("tabindex", "-1");
    }
    await user.click(screen.getByTestId("tab-test-cases"));
    expect(screen.getByTestId("tab-test-cases")).toHaveAttribute("tabindex", "0");
    expect(screen.getByTestId("tab-problems")).toHaveAttribute("tabindex", "-1");
  });

  it("W-25: arrow keys move and activate tabs with wrap-around, and Home and End jump to the ends; focus stays on the tab", async () => {
    const { user } = await resultWithTabs();
    screen.getByTestId("tab-problems").focus();

    await user.keyboard("{ArrowRight}");
    expect(screen.getByTestId("tab-questions")).toHaveFocus();
    expect(screen.getByTestId("tab-questions")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("tabpanel-questions").hidden).toBe(false);
    expect(screen.getByTestId("tabpanel-problems").hidden).toBe(true);

    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(screen.getByTestId("tab-coverage")).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByTestId("tab-problems")).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByTestId("tab-coverage")).toHaveFocus();

    await user.keyboard("{Home}");
    expect(screen.getByTestId("tab-problems")).toHaveFocus();
    expect(screen.getByTestId("tab-problems")).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{End}");
    expect(screen.getByTestId("tab-coverage")).toHaveFocus();
    expect(screen.getByTestId("tab-coverage")).toHaveAttribute("aria-selected", "true");
  });

  it("W-25: Tab from the selected tab reaches the content of its panel", async () => {
    const { user } = await resultWithTabs();
    screen.getByTestId("tab-problems").focus();
    await user.tab();
    expect(screen.getByTestId("tabpanel-problems")).toContainElement(document.activeElement as HTMLElement);
  });

  it("W-25: announces the view that opens in the live region", async () => {
    const { user } = await resultWithTabs();
    await user.click(screen.getByTestId("tab-questions"));
    expect(screen.getByTestId("live-region")).toHaveTextContent("Vista Preguntas.");
  });

  it("W-10: a view keeps its state (an expanded row) while another view is open", async () => {
    const { user } = await resultWithTabs();
    await user.click(screen.getByTestId("finding-f-001-toggle"));
    await user.click(screen.getByTestId("tab-coverage"));
    await user.click(screen.getByTestId("tab-problems"));
    expect(screen.getByTestId("finding-f-001-toggle")).toHaveAttribute("aria-expanded", "true");
  });
});
