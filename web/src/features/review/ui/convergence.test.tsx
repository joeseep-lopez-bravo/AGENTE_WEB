import { screen, waitFor, within } from "@testing-library/react";
import { axe } from "vitest-axe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReviewResponseSchema, type CompletedResponse } from "@contract";
import { buildQuestionItems } from "../../../features/review";
import { RESPONSE_FIXTURES } from "../../../fixtures";
import { captureDownloads, type DownloadCapture } from "../../../test/downloads";
import { TEST_DELAY_MS, answerQuestion, openTab, renderApp, runToResult } from "../../../test/renderApp";
import { sequenceService } from "../../../test/services";

afterEach(() => {
  vi.restoreAllMocks();
});

const rich = ReviewResponseSchema.parse(RESPONSE_FIXTURES.completedRich) as CompletedResponse;
// A problem without a question is not a question the agent asked: its explanation is never sent back as one (CH-43, CH-44).
const richTexts = buildQuestionItems(rich)
  .filter((item) => item.origin !== "finding_without_question")
  .map((item) => item.text);

/** An analysis round as the real agent returns it: the rich review without test cases. */
function analysis(extraQuestion?: string): CompletedResponse {
  return {
    ...rich,
    mode: "analysis",
    testCases: [],
    questions:
      extraQuestion === undefined
        ? rich.questions
        : [...rich.questions, { id: "Q-006", text: extraQuestion, sourceRef: { kind: "story" } }],
  };
}

const text = (id: string) => screen.getByTestId(id).textContent;

describe("CH-38: the Questions tab leads with the improved story", () => {
  it("proposes the improved story as the primary action, before 'Revisar de nuevo (ronda 2)'", async () => {
    const { service } = sequenceService(analysis());
    const harness = renderApp({ service });
    await runToResult(harness);
    await openTab(harness.user, "questions");

    const propose = screen.getByTestId("questions-propose");
    const again = screen.getByTestId("questions-apply");
    expect(propose).toHaveTextContent("Proponer historia mejorada");
    expect(again).toHaveTextContent("Revisar de nuevo (ronda 2)");
    expect(propose).toHaveClass("button-primary");
    expect(again).toHaveClass("button-secondary");
    expect(again).not.toHaveClass("button-primary");
    expect(propose.compareDocumentPosition(again) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const toolbar = propose.parentElement as HTMLElement;
    expect(toolbar.querySelectorAll(".button-primary")).toHaveLength(1);
  });

  it("round 2 dialog has no warning; round 3 warns; round 4 also counts the rounds; none of them blocks", async () => {
    const { service, calls } = sequenceService(analysis(), analysis("Round two question?"), analysis("Round three question?"), analysis());
    const harness = renderApp({ service });
    const { user } = harness;
    await runToResult(harness);
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "Sin mínimo.");

    await user.click(screen.getByTestId("questions-apply"));
    expect(screen.getByTestId("review-again-dialog")).toBeInTheDocument();
    expect(screen.queryByTestId("review-again-rounds-warning")).not.toBeInTheDocument();
    await user.click(screen.getByTestId("review-again-confirm"));
    await waitFor(() => expect(screen.getByTestId("round-label")).toHaveTextContent("Ronda 2"));

    await openTab(user, "questions");
    expect(screen.getByTestId("questions-apply")).toHaveTextContent("Revisar de nuevo (ronda 3)");
    await answerQuestion(user, "question-q-001", "Sin mínimo.");
    await user.click(screen.getByTestId("questions-apply"));
    expect(text("review-again-rounds-advice")).toBe(
      "Cada ronda nueva puede traer observaciones nuevas. Si ya respondió lo importante, proponga la historia mejorada o cierre la historia.",
    );
    expect(screen.queryByTestId("review-again-rounds-passed")).not.toBeInTheDocument();
    // The warning comes before the preview of what is sent.
    const warning = screen.getByTestId("review-again-rounds-warning");
    const preview = screen.getByTestId("review-again-preview");
    expect(warning.compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(screen.getByTestId("review-again-confirm"));
    await waitFor(() => expect(screen.getByTestId("round-label")).toHaveTextContent("Ronda 3"));

    await openTab(user, "questions");
    expect(screen.getByTestId("questions-apply")).toHaveTextContent("Revisar de nuevo (ronda 4)");
    await answerQuestion(user, "question-q-001", "Sin mínimo.");
    await user.click(screen.getByTestId("questions-apply"));
    expect(text("review-again-rounds-passed")).toBe("Ya van 3 rondas.");
    expect(screen.getByTestId("review-again-rounds-advice")).toBeInTheDocument();
    expect(screen.getByTestId("review-again-confirm")).not.toHaveAttribute("aria-disabled", "true");
    await user.click(screen.getByTestId("review-again-confirm"));
    await waitFor(() => expect(screen.getByTestId("round-label")).toHaveTextContent("Ronda 4"));

    // AC-C16 through the whole application: each round carries its number and every earlier question.
    expect(calls).toHaveLength(4);
    expect(calls[0]).not.toHaveProperty("round");
    expect(calls[1]).toMatchObject({ round: 2, askedQuestions: richTexts });
    expect(calls[2]).toMatchObject({ round: 3, askedQuestions: [...richTexts, "Round two question?"] });
    expect(calls[3]).toMatchObject({ round: 4, askedQuestions: [...richTexts, "Round two question?", "Round three question?"] });
  });
});

describe("CH-35, CH-37: only minor findings open", () => {
  let capture: DownloadCapture;
  beforeEach(() => {
    capture = captureDownloads();
  });

  it("says it in the progress line and in the closing area, lists them as limitations and lets the person close", async () => {
    const harness = renderApp({ scenario: "completed-minor-only" });
    const { user } = harness;
    await runToResult(harness);

    expect(text("chain-progress-text")).toBe("Siguiente: cerrar la historia y generar casos");
    expect(text("chain-progress-note")).toBe("Solo quedan observaciones menores: puede cerrar y pasarán como limitaciones aceptadas");
    // The minor findings stay visible in the Problemas tab.
    expect(screen.getByTestId("count-problems")).toHaveTextContent("2 Problemas");

    await openTab(user, "test-cases");
    expect(screen.getByTestId("test-cases-ready")).toBeInTheDocument();
    expect(text("test-cases-minor-only")).toBe("Solo quedan observaciones menores: puede cerrar y pasarán como limitaciones aceptadas");
    expect(screen.queryByTestId("test-cases-checklist")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("close-story"));
    const dialog = screen.getByTestId("close-story-dialog");
    expect(within(dialog).getByTestId("close-story-minor-only")).toHaveTextContent("Solo quedan observaciones menores");
    const limitations = within(dialog).getByTestId("close-story-minor-findings");
    const items = within(limitations).getAllByRole("listitem").map((item) => item.textContent ?? "");
    expect(items).toHaveLength(2);
    expect(items[0]).toMatch(/^Observación menor F-001: The criterion does not say how the discounted amount is rounded/);
    expect(items[1]).toMatch(/^Observación menor F-002: /);
    expect(within(dialog).queryByTestId("close-story-not-applicable")).not.toBeInTheDocument();
    expect(within(dialog).queryByTestId("close-story-no-limitations")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("close-story-confirm"));
    await harness.advance(TEST_DELAY_MS);
    expect(screen.getByTestId("view-test-cases-wrap")).toBeInTheDocument();
    expect(screen.queryByTestId("chain-progress-note")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("open-export"));
    await user.click(screen.getByTestId("export-markdown"));
    const markdown = await capture.blobs[0]!.text();
    expect(markdown).toContain("Limitaciones aceptadas (observaciones menores sin resolver):");
    expect(markdown).toContain("- Observación menor F-001:");
  });

  it("never shows the sentence while a question or a major finding is still open", async () => {
    const harness = renderApp({ service: sequenceService(analysis()).service });
    await runToResult(harness);
    expect(text("chain-progress-text")).toBe("Siguiente: responder 8 preguntas");
    expect(screen.queryByTestId("chain-progress-note")).not.toBeInTheDocument();
  });

  it("does not list minor findings as missing in the locked Casos de prueba checklist", async () => {
    const mixed = analysis();
    const findings = mixed.findings.map((finding, index) => (index >= 3 ? { ...finding, severity: "minor" as const } : finding));
    const { service } = sequenceService({ ...mixed, findings });
    const harness = renderApp({ service });
    await runToResult(harness);
    await openTab(harness.user, "test-cases");
    const items = within(screen.getByTestId("test-cases-checklist")).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "6 preguntas pendientes",
      "3 problemas abiertos",
      "1 supuesto sin confirmar",
    ]);
    expect(screen.getByTestId("count-problems")).toHaveTextContent("5 Problemas");
    expect(screen.queryByTestId("test-cases-minor-only")).not.toBeInTheDocument();
  });
});

describe("the new dialogs have no detectable violations", () => {
  const AXE_OPTIONS = { rules: { "color-contrast": { enabled: false } } };

  it("the re-review dialog with the round warning", async () => {
    const { service } = sequenceService(analysis(), analysis(), analysis(), analysis());
    const harness = renderApp({ service });
    const { user } = harness;
    await runToResult(harness);
    for (const round of [2, 3]) {
      await openTab(user, "questions");
      await answerQuestion(user, "question-q-001", "Sin mínimo.");
      await user.click(screen.getByTestId("questions-apply"));
      await user.click(screen.getByTestId("review-again-confirm"));
      await waitFor(() => expect(screen.getByTestId("round-label")).toHaveTextContent(`Ronda ${round}`));
    }
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "Sin mínimo.");
    await user.click(screen.getByTestId("questions-apply"));
    expect(screen.getByTestId("review-again-rounds-passed")).toBeInTheDocument();
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("the closing dialog with minor findings as limitations", async () => {
    const harness = renderApp({ scenario: "completed-minor-only" });
    await runToResult(harness);
    await openTab(harness.user, "test-cases");
    await harness.user.click(screen.getByTestId("close-story"));
    expect(screen.getByTestId("close-story-minor-findings")).toBeInTheDocument();
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
  });
});
