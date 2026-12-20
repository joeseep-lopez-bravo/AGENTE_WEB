import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReviewResponseSchema, type CompletedResponse } from "@contract";
import { EXAMPLE_STORIES, buildQuestionItems, type ReviewService } from "../../../features/review";
import { RESPONSE_FIXTURES } from "../../../fixtures";
import { beforeUnloadWarns, captureDownloads, type DownloadCapture } from "../../../test/downloads";
import {
  answerQuestion,
  expandRow,
  openInputOptions,
  openTab,
  renderApp,
  runToCases,
  runToResult,
  submitExample,
} from "../../../test/renderApp";
import { sequenceService, serviceOf } from "../../../test/services";


const rich = ReviewResponseSchema.parse(RESPONSE_FIXTURES.completedRich) as CompletedResponse;
const questionTexts = buildQuestionItems(rich).map((item) => item.text);
const discountTitle = EXAMPLE_STORIES.find((example) => example.id === "discount-rules")?.request.title ?? "";

/** A second-round answer: fewer problems and questions than the first, so the comparison has something to say. */
function smallerResponse(): CompletedResponse {
  return { ...rich, findings: rich.findings.slice(0, 3), questions: rich.questions.slice(0, 2) };
}

const text = (id: string) => screen.getByTestId(id).textContent;

async function resultOnQuestions() {
  const harness = renderApp();
  await runToResult(harness);
  await openTab(harness.user, "questions");
  return harness;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("questions: answering (W-31, AC-W13)", () => {
  it("AC-W13: typing an answer sets Respondida in both places, and the question text appears once in its problem and once in Preguntas", async () => {
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;
    await openTab(user, "questions");

    expect(text("question-q-001-status")).toBe("Estado: Pendiente");
    await answerQuestion(user, "question-q-001", "No hay mínimo.");
    expect(text("question-q-001-status")).toBe("Estado: Respondida");
    expect(screen.getByTestId("live-region")).toHaveTextContent("Pregunta Q-001: Respondida.");
    expect(screen.getByTestId("question-q-001-answer-counter")).toHaveTextContent("14 de 1000 caracteres");

    // The same question inside its problem: its text once, the status that follows the answer, and a link.
    await openTab(user, "problems");
    await expandRow(user, "finding-f-001");
    const finding = screen.getByTestId("finding-f-001");
    const findingQuestion = within(finding).getByTestId("finding-f-001-question-text").textContent ?? "";
    expect(findingQuestion.length).toBeGreaterThan(10);
    expect(within(finding).getAllByText(findingQuestion)).toHaveLength(1);
    expect(within(finding).getByTestId("finding-f-001-question-status")).toHaveTextContent("Respondida");
    expect(within(finding).queryByRole("textbox", { name: /Respuesta a/ })).not.toBeInTheDocument();

    // Preguntas lists the same question once, and every other question once overall.
    const questionsView = screen.getByTestId("view-questions");
    expect(within(questionsView).getAllByText(findingQuestion)).toHaveLength(1);
    expect(screen.getAllByText(findingQuestion)).toHaveLength(2);
    for (const question of questionTexts) {
      expect(within(questionsView).getAllByText(question)).toHaveLength(1);
    }

    await openTab(user, "questions");
    expect(screen.getByTestId("question-q-001-answer")).toHaveValue("No hay mínimo.");
    // The first result has no test cases (CH-25): the review progress counts the five problems only. Since CH-54 a
    // problem whose question was answered counts as reviewed, so the one answered here is 1 of 5.
    expect(screen.getByTestId("review-progress")).toHaveTextContent("1 de 5 revisados");
  });

  it("AC-W13: the link inside a problem jumps to that same question and focuses its answer field", async () => {
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;
    await expandRow(user, "finding-f-002");

    await user.click(screen.getByTestId("finding-f-002-go-to-question"));
    expect(screen.getByTestId("tab-questions")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("question-q-002-answer")).toHaveFocus();
    expect(screen.getByTestId("live-region")).toHaveTextContent("Pregunta Q-002");

    await user.keyboard("Se suman.");
    await openTab(user, "problems");
    expect(screen.getByTestId("finding-f-002-question-status")).toHaveTextContent("Respondida");
  });

  it("W-31: No aplica is a status that can be reverted, and it keeps the typed answer", async () => {
    const { user } = await resultOnQuestions();
    await answerQuestion(user, "question-q-003", "Cuando hay promociones.");
    await user.click(screen.getByTestId("question-q-003-not-applicable"));

    expect(text("question-q-003-status")).toBe("Estado: No aplica");
    expect(screen.getByTestId("question-q-003-not-applicable")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("question-q-003-answer")).toHaveAttribute("readonly");
    expect(screen.getByTestId("question-q-003-answer")).toHaveValue("Cuando hay promociones.");

    await user.click(screen.getByTestId("question-q-003-not-applicable"));
    expect(text("question-q-003-status")).toBe("Estado: Respondida");
    expect(screen.getByTestId("question-q-003-answer")).not.toHaveAttribute("readonly");
  });

  it("W-31: an answer over 1000 characters shows a counter and an error, and is not stored", async () => {
    await resultOnQuestions();
    const field = screen.getByTestId("question-q-001-answer");
    fireEvent.change(field, { target: { value: "x".repeat(1001) } });

    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByTestId("question-q-001-answer-counter")).toHaveTextContent("1001 de 1000 caracteres");
    expect(screen.getByTestId("question-q-001-answer-error")).toHaveTextContent("por 1");
    expect(field.getAttribute("aria-describedby")).toContain(screen.getByTestId("question-q-001-answer-error").id);
    expect(text("question-q-001-status")).toBe("Estado: Pendiente");

    fireEvent.change(field, { target: { value: "x".repeat(1000) } });
    expect(screen.queryByTestId("question-q-001-answer-error")).not.toBeInTheDocument();
    expect(text("question-q-001-status")).toBe("Estado: Respondida");
  });

  it("W-31: a question appears with its source, in the agent's order", async () => {
    await resultOnQuestions();
    expect(
      screen.getAllByTestId(/^question-q-\d{3}$/).map((item) => item.getAttribute("data-test-id")),
    ).toEqual(["question-q-001", "question-q-002", "question-q-003", "question-q-004", "question-q-005"]);
    expect(text("question-q-001-source")).toContain("AC-3");
    expect(text("question-q-004-source")).toContain("Historia");
    expect(screen.getByTestId("question-q-001-finding")).toHaveTextContent("F-001");
  });
});

describe("questions: copy the pending ones (W-32, AC-W14)", () => {
  it("AC-W14: copies the title and only the pending questions, numbered, each with its source", async () => {
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "No hay mínimo.");

    await user.click(screen.getByTestId("questions-copy-pending"));
    await waitFor(() => expect(screen.getByTestId("live-region")).toHaveTextContent("Se copiaron 7 preguntas pendientes"));
    const copied = await navigator.clipboard.readText();
    expect(copied).toContain(discountTitle);
    expect(copied).toContain("1. ");
    expect(copied).toContain("7. ");
    expect(copied).not.toContain("8. ");
    expect(copied.match(/Fuente:/g)).toHaveLength(7);
    // The three problems without a question are labelled as such and name their finding (CH-44).
    expect(copied.match(/Problema sin pregunta F-00[345]: /g)).toHaveLength(3);
    expect(copied).not.toContain(questionTexts[0]);
    for (const question of questionTexts.slice(1)) {
      expect(copied).toContain(question);
    }
  });

  it("AC-W14: the same action is one click away in the result header", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await harness.user.click(screen.getByTestId("copy-pending-questions"));
    await waitFor(() => expect(screen.getByTestId("live-region")).toHaveTextContent("Se copiaron 8 preguntas pendientes"));
    expect(await navigator.clipboard.readText()).toContain("8. ");
  });

  it("AC-W14: when the clipboard is unavailable the text is shown ready to select, and Escape returns focus to the opener", async () => {
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });

    const opener = screen.getByTestId("copy-pending-questions");
    await user.click(opener);
    const dialog = await screen.findByTestId("clipboard-fallback-dialog");
    const field = within(dialog).getByTestId("clipboard-fallback-text");
    expect(field).toHaveAttribute("readonly");
    expect((field as HTMLTextAreaElement).value).toContain(discountTitle);
    expect((field as HTMLTextAreaElement).value).toContain("5. ");

    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("clipboard-fallback-dialog")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it("W-32: with nothing pending the action explains why and copies nothing", async () => {
    const { user } = await resultOnQuestions();
    for (const id of ["q-001", "q-002", "q-003", "q-004", "q-005", "q-f-003", "q-f-004", "q-f-005"]) {
      await user.click(screen.getByTestId(`question-${id}-not-applicable`));
    }
    expect(screen.getByTestId("questions-copy-pending")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("copy-pending-hint")).toHaveTextContent("No hay preguntas pendientes que copiar");

    await user.click(screen.getByTestId("questions-copy-pending"));
    expect(screen.getByTestId("live-region")).toHaveTextContent("No hay preguntas pendientes que copiar.");
    expect(screen.queryByTestId("clipboard-fallback-dialog")).not.toBeInTheDocument();
  });
});

describe("questions: review again (W-33, W-35, AC-W15)", () => {
  async function secondRound(options: { context?: string } = {}) {
    const { service, review, calls } = sequenceService(rich, smallerResponse());
    const harness = renderApp({ service });
    const { user } = harness;
    await openInputOptions(user);
    await user.click(screen.getByTestId("load-example-discount-rules"));
    if (options.context !== undefined) {
      fireEvent.change(screen.getByTestId("input-context"), { target: { value: options.context } });
    }
    await user.click(screen.getByTestId("submit-review"));
    await waitFor(() => expect(screen.getByTestId("screen-result")).toBeInTheDocument());
    await openTab(user, "questions");
    return { harness, review, calls };
  }

  it("AC-W15: shows a preview, and after confirming sends the same story with the original context plus the clarifications", async () => {
    const { harness, review, calls } = await secondRound({ context: "Contexto original del equipo." });
    const { user } = harness;
    await answerQuestion(user, "question-q-001", "No hay monto mínimo.");
    await answerQuestion(user, "question-q-002", "Los porcentajes se suman.");

    await user.click(screen.getByTestId("questions-apply"));
    const dialog = screen.getByTestId("review-again-dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const preview = within(dialog).getByTestId("review-again-preview");
    expect(preview).toHaveTextContent("No hay monto mínimo.");
    expect(preview).toHaveTextContent("Los porcentajes se suman.");
    // The example story is in English, so the block follows the request language.
    expect(preview).toHaveTextContent("Answered questions");
    expect(review).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId("review-again-confirm"));
    await waitFor(() => expect(screen.getByTestId("screen-result")).toBeInTheDocument());

    expect(review).toHaveBeenCalledTimes(2);
    const [first, second] = calls;
    expect(second?.title).toBe(first?.title);
    expect(second?.story).toBe(first?.story);
    expect(second?.acceptanceCriteria).toEqual(first?.acceptanceCriteria);
    expect(second?.context?.startsWith("Contexto original del equipo.\n\n")).toBe(true);
    expect(second?.context).toContain("No hay monto mínimo.");
    expect(second?.context).toContain("Los porcentajes se suman.");
    expect(second?.context).toContain(questionTexts[0]);
  });

  it("AC-W15: the new result is labelled round 2 and shows in words how the counts changed", async () => {
    const { harness } = await secondRound();
    const { user } = harness;
    await answerQuestion(user, "question-q-001", "Respuesta.");
    await user.click(screen.getByTestId("questions-apply"));
    await user.click(screen.getByTestId("review-again-confirm"));
    await waitFor(() => expect(screen.getByTestId("screen-result")).toBeInTheDocument());

    expect(screen.getByTestId("round-label")).toHaveTextContent("Ronda 2");
    const change = screen.getByTestId("round-comparison");
    expect(change).toHaveTextContent("Problemas: de 5 a 3 (2 menos)");
    expect(change).toHaveTextContent("Preguntas: de 8 a 3 (5 menos)");
    expect(change).toHaveTextContent("Casos de prueba: sin cambios (17)");
    expect(screen.getByTestId("live-region")).toHaveTextContent("Ronda 2 completada");
    expect(screen.getByTestId("count-problems")).toHaveTextContent("3 Problemas");
    // Fresh review: nothing carried over from round 1.
    expect(screen.getByTestId("review-progress")).toHaveTextContent("0 de 20 revisados");
    await waitFor(() => expect(screen.getByTestId("result-heading")).toHaveFocus());
  });

  it("W-35: a round that changes nothing says so", async () => {
    const { service } = sequenceService(rich);
    const harness = renderApp({ service });
    await submitExample(harness);
    await waitFor(() => expect(screen.getByTestId("screen-result")).toBeInTheDocument());
    await openTab(harness.user, "questions");
    await answerQuestion(harness.user, "question-q-001", "Respuesta.");
    await harness.user.click(screen.getByTestId("questions-apply"));
    await harness.user.click(screen.getByTestId("review-again-confirm"));
    await waitFor(() => expect(screen.getByTestId("round-label")).toBeInTheDocument());
    expect(screen.getByTestId("round-comparison")).toHaveTextContent("Sin cambios respecto a la ronda anterior");
  });

  it("W-33: cancelling the preview with Escape sends nothing and returns focus to the apply button", async () => {
    const { harness, review } = await secondRound();
    const { user } = harness;
    await answerQuestion(user, "question-q-001", "Respuesta.");
    const apply = screen.getByTestId("questions-apply");
    await user.click(apply);
    expect(screen.getByTestId("review-again-cancel")).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("review-again-dialog")).not.toBeInTheDocument();
    expect(apply).toHaveFocus();
    expect(review).toHaveBeenCalledTimes(1);
  });

  it("W-33: cancelling the wait of round 2 returns to the previous result with its answers intact", async () => {
    let calls = 0;
    const service: ReviewService = serviceOf(() =>
      ++calls === 1 ? Promise.resolve(structuredClone(rich)) : new Promise<unknown>(() => undefined),
    );
    const harness = renderApp({ service });
    const { user } = harness;
    await submitExample(harness);
    await waitFor(() => expect(screen.getByTestId("screen-result")).toBeInTheDocument());
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "Respuesta que no debe perderse.");
    await user.click(screen.getByTestId("questions-apply"));
    await user.click(screen.getByTestId("review-again-confirm"));

    expect(screen.getByTestId("processing-heading")).toHaveTextContent("ronda 2");
    expect(screen.getByTestId("cancel-hint")).toHaveTextContent("vuelve al resultado anterior");
    await user.click(screen.getByTestId("cancel-review"));
    expect(screen.getByTestId("screen-result")).toBeInTheDocument();
    expect(screen.queryByTestId("round-label")).not.toBeInTheDocument();
    await openTab(user, "questions");
    expect(screen.getByTestId("question-q-001-answer")).toHaveValue("Respuesta que no debe perderse.");
  });
});

describe("questions: a later round that does not complete (W-35)", () => {
  it.each([
    ["failed", RESPONSE_FIXTURES.failedPermanent, "screen-failed"],
    ["blocked", RESPONSE_FIXTURES.blockedAuthorization, "screen-blocked"],
  ] as const)("W-35: when round 2 is %s, going back returns to the previous result with its answers", async (_name, body, screenId) => {
    const { service } = sequenceService(rich, body);
    const harness = renderApp({ service });
    const { user } = harness;
    await submitExample(harness);
    await waitFor(() => expect(screen.getByTestId("screen-result")).toBeInTheDocument());
    await user.click(screen.getByTestId("finding-f-003-reject"));
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "Respuesta que se conserva.");
    await user.click(screen.getByTestId("questions-apply"));
    await user.click(screen.getByTestId("review-again-confirm"));
    await waitFor(() => expect(screen.getByTestId(screenId)).toBeInTheDocument());

    expect(screen.getByTestId("back-to-input")).toHaveTextContent("Volver al resultado anterior");
    await user.click(screen.getByTestId("back-to-input"));
    expect(screen.getByTestId("screen-result")).toBeInTheDocument();
    expect(screen.queryByTestId("round-label")).not.toBeInTheDocument();
    expect(screen.getByTestId("review-progress")).toHaveTextContent("2 de 22 revisados");
    await openTab(user, "questions");
    expect(screen.getByTestId("question-q-001-answer")).toHaveValue("Respuesta que se conserva.");
  });
});

describe("questions: review again is guarded (W-34, AC-W16)", () => {
  let capture: DownloadCapture;
  beforeEach(() => {
    capture = captureDownloads();
  });

  it("AC-W16: with no answered question the action is refused with the reason, in an alert, and nothing is sent", async () => {
    const { service, review } = sequenceService(rich);
    const harness = renderApp({ service });
    await submitExample(harness);
    await waitFor(() => expect(screen.getByTestId("screen-result")).toBeInTheDocument());
    const { user } = harness;
    await openTab(user, "questions");
    await user.click(screen.getByTestId("question-q-001-not-applicable"));

    await user.click(screen.getByTestId("questions-apply"));
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("responda al menos una pregunta");
    expect(alert).toHaveTextContent("No aplica");
    expect(screen.queryByTestId("review-again-dialog")).not.toBeInTheDocument();
    expect(review).toHaveBeenCalledTimes(1);

    // The refusal belongs to the state it was made against: answering clears it.
    await answerQuestion(user, "question-q-002", "Respuesta.");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("AC-W16: answers longer than the form's 4000-character context are not refused", async () => {
    const { service, review } = sequenceService(rich);
    const harness = renderApp({ service });
    const { user } = harness;
    await openInputOptions(user);
    await user.click(screen.getByTestId("load-example-discount-rules"));
    fireEvent.change(screen.getByTestId("input-context"), { target: { value: "c".repeat(3900) } });
    await user.click(screen.getByTestId("submit-review"));
    await waitFor(() => expect(screen.getByTestId("screen-result")).toBeInTheDocument());
    await openTab(user, "questions");
    fireEvent.change(screen.getByTestId("question-q-001-answer"), { target: { value: "r".repeat(500) } });

    await user.click(screen.getByTestId("questions-apply"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByTestId("review-again-dialog")).toBeInTheDocument();
    expect(review).toHaveBeenCalledTimes(1);
  });

  it("W-34: with unexported decisions the preview warns they will be lost and offers to export first; nothing is sent until confirmed", async () => {
    const { service, review } = sequenceService(rich, smallerResponse());
    const harness = renderApp({ service });
    const { user } = harness;
    await submitExample(harness);
    await waitFor(() => expect(screen.getByTestId("screen-result")).toBeInTheDocument());
    // CH-50: a problem is no longer approved; discarding F-003 is the decision that has not been exported.
    await user.click(screen.getByTestId("finding-f-003-reject"));
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "Respuesta.");

    await user.click(screen.getByTestId("questions-apply"));
    expect(screen.getByTestId("review-again-risk")).toHaveTextContent("Tiene decisiones sin exportar");
    expect(review).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId("review-again-export-first"));
    expect(screen.getByTestId("export-dialog")).toBeInTheDocument();
    await user.click(screen.getByTestId("export-json"));
    expect(capture.blobs).toHaveLength(1);

    // Escape closes only the top dialog; the preview stays, and the warning is gone because the work was exported.
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("export-dialog")).not.toBeInTheDocument();
    expect(screen.getByTestId("review-again-dialog")).toBeInTheDocument();
    expect(screen.queryByTestId("review-again-risk")).not.toBeInTheDocument();
    expect(screen.getByTestId("review-again-dialog")).toHaveFocus();
    expect(review).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId("review-again-confirm"));
    await waitFor(() => expect(screen.getByTestId("round-label")).toBeInTheDocument());
    expect(review).toHaveBeenCalledTimes(2);
  });

  it("W-34: answers alone are not decisions at risk, so there is no warning", async () => {
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "Respuesta.");
    await user.click(screen.getByTestId("questions-apply"));
    expect(screen.getByTestId("review-again-dialog")).toBeInTheDocument();
    expect(screen.queryByTestId("review-again-risk")).not.toBeInTheDocument();
  });
});

describe("questions: assumptions (W-11, W-36)", () => {
  it("W-36: an assumption is marked Confirmado or Incorrecto with an optional correction, and both go into the preview", async () => {
    const { user } = await resultOnQuestions();
    expect(text("assumption-a-001-state")).toBe("Estado: Sin revisar");
    expect(screen.queryByTestId("assumption-a-001-correction")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("assumption-a-001-confirm"));
    expect(text("assumption-a-001-state")).toBe("Estado: Confirmado");
    expect(screen.getByTestId("assumption-a-001-confirm")).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByTestId("assumption-a-001-incorrect"));
    expect(text("assumption-a-001-state")).toBe("Estado: Incorrecto");
    await user.type(screen.getByTestId("assumption-a-001-correction"), "Se aplica el mayor.");

    await answerQuestion(user, "question-q-001", "Respuesta.");
    await user.click(screen.getByTestId("questions-apply"));
    const preview = screen.getByTestId("review-again-preview");
    expect(preview).toHaveTextContent("Reviewed assumptions");
    expect(preview).toHaveTextContent("Incorrect");
    expect(preview).toHaveTextContent("Se aplica el mayor.");
    expect(screen.getByTestId("review-again-dialog")).toHaveTextContent("1 supuesto revisado");
  });

  it("W-36: pressing the chosen state again clears it", async () => {
    const { user } = await resultOnQuestions();
    await user.click(screen.getByTestId("assumption-a-001-confirm"));
    await user.click(screen.getByTestId("assumption-a-001-confirm"));
    expect(text("assumption-a-001-state")).toBe("Estado: Sin revisar");
  });

  it("W-36: assumptions alone do not allow reviewing again", async () => {
    const { user } = await resultOnQuestions();
    await user.click(screen.getByTestId("assumption-a-001-confirm"));
    await user.click(screen.getByTestId("questions-apply"));
    expect(screen.getByRole("alert")).toHaveTextContent("responda al menos una pregunta");
  });

  it("W-11: each test case shows the assumptions it relies on (listed by the agent, marked as things to confirm)", async () => {
    const harness = renderApp();
    await runToCases(harness);
    expect(screen.getByTestId("assumptions")).toHaveTextContent("Supuestos por confirmar");
    await openTab(harness.user, "test-cases");
    const withAssumption = rich.testCases.find((testCase) => testCase.assumptionIds.length > 0);
    expect(withAssumption).toBeDefined();
    const row = `test-case-${withAssumption?.id.toLowerCase()}`;
    await expandRow(harness.user, row);
    expect(screen.getByTestId(`${row}-assumptions`)).toHaveTextContent("A-001:");
  });
});

describe("questions: session (AC-W10, W-20)", () => {
  it("AC-W10: an answered question that was not exported triggers the leave warning, and exporting clears it", async () => {
    captureDownloads();
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;
    expect(beforeUnloadWarns()).toBe(true);
    await user.click(screen.getByTestId("open-export"));
    await user.click(screen.getByTestId("export-json"));
    expect(beforeUnloadWarns()).toBe(false);
    await user.click(screen.getByTestId("export-close"));

    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "Respuesta.");
    expect(beforeUnloadWarns()).toBe(true);
  });

  it("AC-W10: the leave warning also covers the previous result while a later round runs", async () => {
    let calls = 0;
    const service: ReviewService = serviceOf(() =>
      ++calls === 1 ? Promise.resolve(structuredClone(rich)) : new Promise<unknown>(() => undefined),
    );
    const harness = renderApp({ service });
    const { user } = harness;
    await submitExample(harness);
    await waitFor(() => expect(screen.getByTestId("screen-result")).toBeInTheDocument());
    captureDownloads();
    await user.click(screen.getByTestId("open-export"));
    await user.click(screen.getByTestId("export-json"));
    await user.click(screen.getByTestId("export-close"));
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "Respuesta.");
    await user.click(screen.getByTestId("questions-apply"));
    await user.click(screen.getByTestId("review-again-confirm"));
    expect(screen.getByTestId("screen-processing")).toBeInTheDocument();
    expect(beforeUnloadWarns()).toBe(true);
  });
});
