import { fireEvent, screen } from "@testing-library/react";
import { axe } from "vitest-axe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SCENARIO_REQUESTS } from "../../../fixtures";
import { captureDownloads } from "../../../test/downloads";
import {
  answerQuestion,
  expandRow,
  generateProvisionalCases,
  openInputOptions,
  openTab,
  renderApp,
  runToCases,
  runToResult,
  submitExample,
  type AppHarness,
} from "../../../test/renderApp";

/**
 * jsdom has no layout or rendering, so axe cannot evaluate `color-contrast` here:
 * the rule is disabled and contrast is a manual check (see web/README.md).
 */
const AXE_OPTIONS = { rules: { "color-contrast": { enabled: false } } };

const INTERACTIVE = 'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])';

function elementsWithoutTestId(): string[] {
  return [...document.body.querySelectorAll<HTMLElement>(INTERACTIVE)]
    .filter((element) => !element.hasAttribute("data-test-id"))
    .map((element) => element.outerHTML.slice(0, 120));
}

afterEach(() => {
  vi.restoreAllMocks();
});

async function qualityResult(options: { cases?: boolean } = {}): Promise<AppHarness> {
  const harness = renderApp({ scenario: "completed-unknown-expected" });
  await openInputOptions(harness.user);
  await harness.user.upload(
    screen.getByTestId("import-request-file"),
    new File([JSON.stringify(SCENARIO_REQUESTS.loginQuoteVariants)], "r.json", { type: "application/json" }),
  );
  await screen.findByText(/Solicitud importada/);
  await harness.user.click(screen.getByTestId("submit-review"));
  await harness.advance(3000);
  if (options.cases === true) {
    await generateProvisionalCases(harness);
  }
  return harness;
}

describe("accessibility with axe (W-25)", () => {
  it("canary: axe does flag known-bad markup, so the passing checks below are meaningful", async () => {
    const wrapper = document.createElement("div");
    wrapper.append(document.createElement("img"));
    document.body.append(wrapper);
    const results = await axe(wrapper, AXE_OPTIONS);
    wrapper.remove();
    expect(results.violations.length).toBeGreaterThan(0);
  });

  it("input screen has no detectable violations, collapsed and with the examples open", async () => {
    const { container, user } = renderApp();
    expect(await axe(container, AXE_OPTIONS)).toHaveNoViolations();
    await openInputOptions(user);
    await user.click(screen.getByTestId("load-example-login-ambiguous"));
    expect(await axe(container, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("input screen with inline errors has no detectable violations", async () => {
    const { container, user } = renderApp();
    await user.click(screen.getByTestId("submit-review"));
    expect(screen.getByTestId("form-error-summary")).toBeInTheDocument();
    expect(await axe(container, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("processing screen has no detectable violations", async () => {
    const harness = renderApp({ scenario: "hang" });
    await submitExample(harness);
    expect(await axe(harness.container, AXE_OPTIONS)).toHaveNoViolations();
  });

  it.each(["problems", "questions", "test-cases", "coverage"] as const)(
    "completed screen, %s tab (rich fixture), has no detectable violations",
    async (tab) => {
      const harness = renderApp();
      await runToCases(harness);
      await openTab(harness.user, tab);
      expect(await axe(harness.container, AXE_OPTIONS)).toHaveNoViolations();
    },
  );

  it("completed screen with an expanded problem (quote, question link, full text) has no detectable violations", async () => {
    const harness = await qualityResult();
    await expandRow(harness.user, "finding-f-001");
    await harness.user.click(screen.getByTestId("finding-f-001-submitted-toggle"));
    await harness.user.click(screen.getByTestId("finding-f-001-comment-toggle"));
    await harness.user.click(screen.getByTestId("finding-filters-toggle"));
    await harness.user.click(screen.getByTestId("technical-details-toggle"));
    expect(await axe(harness.container, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("completed screen with an expanded test case, the editor and select mode has no detectable violations", async () => {
    const harness = await qualityResult({ cases: true });
    const { user } = harness;
    await openTab(user, "test-cases");
    await expandRow(user, "test-case-tc-002");
    await user.click(screen.getByTestId("test-case-tc-002-edit"));
    await user.click(screen.getByTestId("test-cases-select-mode"));
    expect(await axe(harness.container, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("completed screen with edge-case data (unknown result, uncovered criterion) has no detectable violations", async () => {
    const harness = await qualityResult({ cases: true });
    await openTab(harness.user, "coverage");
    expect(await axe(harness.container, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("questions view with answers, an over-limit field and a refusal has no detectable violations", async () => {
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "Una respuesta.");
    fireEvent.change(screen.getByTestId("question-q-002-answer"), { target: { value: "x".repeat(1001) } });
    await user.click(screen.getByTestId("assumption-a-001-incorrect"));
    await user.click(screen.getByTestId("question-q-003-not-applicable"));
    expect(await axe(harness.container, AXE_OPTIONS)).toHaveNoViolations();

    await user.click(screen.getByTestId("question-q-001-not-applicable"));
    await user.click(screen.getByTestId("questions-apply"));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(await axe(harness.container, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("blocked screen has no detectable violations", async () => {
    const harness = renderApp({ scenario: "blocked-authorization" });
    await runToResult(harness);
    expect(await axe(harness.container, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("failed screen has no detectable violations", async () => {
    const harness = renderApp({ scenario: "failed-retryable" });
    await runToResult(harness);
    expect(await axe(harness.container, AXE_OPTIONS)).toHaveNoViolations();
  });
});

describe("accessibility of the dialogs (W-25)", () => {
  it("the new-review confirmation has no detectable violations", async () => {
    const harness = renderApp();
    await harness.user.click(screen.getByTestId("new-review"));
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("the bulk confirmation has no detectable violations", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await harness.user.click(screen.getByTestId("findings-select-mode"));
    await harness.user.click(screen.getByTestId("finding-f-001-select"));
    await harness.user.click(screen.getByTestId("findings-bulk-reject"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("the export dialog has no detectable violations", async () => {
    captureDownloads();
    const harness = renderApp();
    await runToResult(harness);
    await harness.user.click(screen.getByTestId("open-export"));
    await harness.user.click(screen.getByTestId("export-json"));
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("the review-again preview, with the decisions warning, has no detectable violations", async () => {
    const harness = renderApp();
    await runToResult(harness);
    // A problem is discarded, not approved (CH-50). F-003 has no answer to give, so F-001's question stays available.
    await harness.user.click(screen.getByTestId("finding-f-003-reject"));
    await openTab(harness.user, "questions");
    await answerQuestion(harness.user, "question-q-001", "Una respuesta.");
    await harness.user.click(screen.getByTestId("questions-apply"));
    expect(screen.getByTestId("review-again-risk")).toBeInTheDocument();
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("the clipboard fallback dialog has no detectable violations", async () => {
    const harness = renderApp();
    await runToResult(harness);
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    await harness.user.click(screen.getByTestId("copy-pending-questions"));
    await screen.findByTestId("clipboard-fallback-dialog");
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
  });
});

describe("stable data-test-id on every interactive element (W-27)", () => {
  it("covers input, processing, every result tab, expanded rows and the dialogs", async () => {
    captureDownloads();
    const input = renderApp({ scenario: "hang" });
    await openInputOptions(input.user);
    await input.user.click(screen.getByTestId("load-example-discount-rules"));
    expect(elementsWithoutTestId()).toEqual([]);

    await input.user.click(screen.getByTestId("submit-review"));
    expect(screen.getByTestId("screen-processing")).toBeInTheDocument();
    expect(elementsWithoutTestId()).toEqual([]);
    input.unmount();

    const result = renderApp();
    await runToResult(result);
    const { user } = result;
    expect(elementsWithoutTestId()).toEqual([]);
    await expandRow(user, "finding-f-001");
    await user.click(screen.getByTestId("finding-f-001-submitted-toggle"));
    await user.click(screen.getByTestId("finding-f-001-comment-toggle"));
    await user.click(screen.getByTestId("finding-filters-toggle"));
    await user.click(screen.getByTestId("technical-details-toggle"));
    expect(elementsWithoutTestId()).toEqual([]);

    await openTab(user, "questions");
    await user.click(screen.getByTestId("assumption-a-001-incorrect"));
    await answerQuestion(user, "question-q-001", "Una respuesta.");
    expect(elementsWithoutTestId()).toEqual([]);

    await openTab(user, "test-cases");
    expect(screen.getByTestId("view-test-cases-locked")).toBeInTheDocument();
    expect(elementsWithoutTestId()).toEqual([]);
    await generateProvisionalCases(result);
    await expandRow(user, "test-case-tc-001");
    await user.click(screen.getByTestId("test-case-tc-001-edit"));
    await user.click(screen.getByTestId("test-cases-select-mode"));
    expect(elementsWithoutTestId()).toEqual([]);
    await openTab(user, "coverage");
    expect(elementsWithoutTestId()).toEqual([]);
    result.unmount();
  });

  it("covers the dialogs: preview, export and bulk confirmation", async () => {
    const result = renderApp();
    await runToResult(result);
    const { user } = result;
    await user.click(screen.getByTestId("finding-f-003-reject"));
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "Una respuesta.");
    await user.click(screen.getByTestId("questions-apply"));
    expect(elementsWithoutTestId()).toEqual([]);
    await user.click(screen.getByTestId("review-again-export-first"));
    expect(elementsWithoutTestId()).toEqual([]);
    result.unmount();

    for (const scenario of ["blocked-authorization", "failed-retryable", "failed-permanent"] as const) {
      const harness = renderApp({ scenario });
      await runToResult(harness);
      expect(elementsWithoutTestId()).toEqual([]);
      harness.unmount();
    }
  });

  it("ids are kebab-case", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await openTab(harness.user, "questions");
    for (const element of document.body.querySelectorAll<HTMLElement>(INTERACTIVE)) {
      expect(element.getAttribute("data-test-id")).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }
  });
});

describe("landmarks and headings (W-25)", () => {
  it("has a skip link, banner, main, contentinfo and a single h1", () => {
    renderApp();
    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(screen.getByRole("contentinfo")).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByTestId("skip-to-main")).toHaveAttribute("href", "#main-content");
    expect(screen.getByRole("main")).toHaveAttribute("id", "main-content");
  });

  it("the result screen keeps a single h1 and one h2 that names the verdict", async () => {
    const harness = renderApp();
    await runToResult(harness);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 2, name: "Necesita ajustes antes de probar" })).toBeInTheDocument();
  });
});
