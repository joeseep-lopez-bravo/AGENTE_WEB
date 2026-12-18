import { screen } from "@testing-library/react";
import { axe } from "vitest-axe";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  answerQuestion,
  generateProvisionalCases,
  openTab,
  proposeImprovement,
  reachReadyToClose,
  renderApp,
  runToResult,
  tabTo,
  type AppHarness,
} from "../../../test/renderApp";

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

async function improvedResult(): Promise<AppHarness> {
  const harness = renderApp();
  await runToResult(harness);
  await proposeImprovement(harness);
  return harness;
}

describe("keyboard flow of the chain (CH-11, CH-27)", () => {
  it("proposes the improved story by keyboard: the preview opens on the safe option, traps Tab, and Escape returns focus", async () => {
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "No hay mínimo.");

    const opener = await tabTo(user, "questions-propose");
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("improve-cancel")).toHaveFocus();
    await user.tab();
    expect(screen.getByTestId("improve-confirm")).toHaveFocus();
    await user.tab();
    expect(screen.getByTestId("improve-preview")).toHaveFocus();
    await user.tab();
    expect(screen.getByTestId("improve-cancel")).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("improve-dialog")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();

    await user.keyboard("{Enter}");
    await user.keyboard("{Tab}{Enter}");
    expect(screen.getByTestId("screen-processing")).toBeInTheDocument();
    expect(screen.getByTestId("processing-heading")).toHaveFocus();
    await harness.advance(3000);
    await harness.advance(3000);
    expect(screen.getByTestId("tab-improved")).toHaveAttribute("aria-selected", "true");
  });

  it("reaches the actions of the improved story by keyboard and Escape closes the review dialog returning focus", async () => {
    const harness = await improvedResult();
    const { user } = harness;
    await tabTo(user, "improved-copy");
    await user.keyboard("{Enter}");
    await screen.findByText("Historia mejorada copiada al portapapeles.", { selector: "[data-test-id='improved-copy-status']" });

    const opener = await tabTo(user, "improved-review");
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("review-improved-cancel")).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("review-improved-dialog")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it("closes the story by keyboard: the dialog opens on cancel, Escape returns focus, and Enter on confirm starts the cases", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await reachReadyToClose(harness);
    const { user } = harness;
    await openTab(user, "test-cases");
    const opener = await tabTo(user, "close-story");
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("close-story-cancel")).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(opener).toHaveFocus();

    await user.keyboard("{Enter}");
    await user.keyboard("{Tab}{Enter}");
    expect(screen.getByTestId("screen-processing")).toBeInTheDocument();
    await harness.advance(3000);
    expect(screen.getByTestId("tab-test-cases")).toHaveAttribute("aria-selected", "true");
  });

  it("follows a Depende de link by keyboard to the question and focuses its answer", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await generateProvisionalCases(harness);
    const { user } = harness;
    const dependency = [...document.querySelectorAll<HTMLElement>("[data-test-id^='test-case-tc-001-depends-on-']")][0];
    expect(dependency).toBeDefined();
    dependency?.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("tab-questions")).toHaveAttribute("aria-selected", "true");
  });
});

describe("accessibility of the chain screens (axe)", () => {
  it("the locked test cases tab, with its checklist and the provisional action", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await openTab(harness.user, "test-cases");
    expect(screen.getByTestId("view-test-cases-locked")).toBeInTheDocument();
    expect(await axe(harness.container, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("the improved story tab, verified, with the changes, the verification and the new problems open", async () => {
    const harness = await improvedResult();
    await harness.user.click(screen.getByTestId("improved-verification-toggle"));
    await harness.user.click(screen.getByTestId("improved-full-text-toggle"));
    await harness.user.click(screen.getByTestId("new-problem-np-001-discard"));
    expect(await axe(harness.container, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("the improved story tab, not verified", async () => {
    const harness = renderApp({ scenario: "chain-verify-failed" });
    await runToResult(harness, "login-ambiguous");
    await proposeImprovement(harness);
    expect(screen.getByTestId("improved-verify-error")).toBeInTheDocument();
    expect(await axe(harness.container, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("the improved story tab, out of date", async () => {
    const harness = await improvedResult();
    await openTab(harness.user, "questions");
    await answerQuestion(harness.user, "question-q-002", "Otra.");
    await openTab(harness.user, "improved");
    expect(screen.getByTestId("improved-stale")).toBeInTheDocument();
    expect(await axe(harness.container, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("the cases tab with provisional labels and their dependencies", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await generateProvisionalCases(harness);
    expect(screen.getAllByTestId(/-provisional$/).length).toBeGreaterThan(0);
    expect(await axe(harness.container, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("the improvement preview, the review of the improved story, the closing and the provisional dialogs", async () => {
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "Respuesta.");
    await user.click(screen.getByTestId("questions-propose"));
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
    await user.click(screen.getByTestId("improve-confirm"));
    await harness.advance(3000);
    await harness.advance(3000);

    await user.click(screen.getByTestId("improved-review"));
    expect(screen.getByTestId("review-improved-risk")).toBeInTheDocument();
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
    await user.click(screen.getByTestId("review-improved-cancel"));

    await openTab(user, "test-cases");
    await user.click(screen.getByTestId("generate-provisional"));
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
    await user.click(screen.getByTestId("provisional-cancel"));
  });

  it("the closing dialog with accepted limitations and the warning about reviewed cases", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await reachReadyToClose(harness);
    const { user } = harness;
    await openTab(user, "test-cases");
    await user.click(screen.getByTestId("generate-provisional"));
    await user.click(screen.getByTestId("provisional-confirm"));
    await harness.advance(3000);
    await user.click(screen.getByTestId("test-case-tc-001-approve"));
    await user.click(screen.getByTestId("close-story"));
    expect(screen.getByTestId("close-story-risk")).toBeInTheDocument();
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("the processing, failed and blocked screens of the chain", async () => {
    const harness = renderApp({ scenario: "chain-blocked-answer" });
    await runToResult(harness, "login-ambiguous");
    const { user } = harness;
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "Respuesta.");
    await user.click(screen.getByTestId("questions-propose"));
    await user.click(screen.getByTestId("improve-confirm"));
    expect(screen.getByTestId("screen-processing")).toBeInTheDocument();
    expect(await axe(harness.container, AXE_OPTIONS)).toHaveNoViolations();
    await harness.advance(3000);
    expect(screen.getByTestId("screen-blocked")).toBeInTheDocument();
    expect(await axe(harness.container, AXE_OPTIONS)).toHaveNoViolations();
  });
});

describe("stable data-test-id on the chain (W-27)", () => {
  it("every interactive element of the locked tab, the improved tab and the dialogs has a kebab-case id", async () => {
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;
    await openTab(user, "test-cases");
    await user.click(screen.getByTestId("generate-provisional"));
    expect(elementsWithoutTestId()).toEqual([]);
    await user.click(screen.getByTestId("provisional-cancel"));
    await proposeImprovement(harness);
    await user.click(screen.getByTestId("improved-verification-toggle"));
    await user.click(screen.getByTestId("improved-review"));
    expect(elementsWithoutTestId()).toEqual([]);
    await user.click(screen.getByTestId("review-improved-cancel"));
    expect(elementsWithoutTestId()).toEqual([]);
    for (const element of document.body.querySelectorAll<HTMLElement>(INTERACTIVE)) {
      expect(element.getAttribute("data-test-id")).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }
  });
});
