import { screen, waitFor, within } from "@testing-library/react";
import { axe } from "vitest-axe";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ImproveRequest } from "@contract";
import type { ReviewService } from "../../../features/review";
import { RESPONSE_FIXTURES } from "../../../fixtures";
import { captureDownloads } from "../../../test/downloads";
import { TEST_DELAY_MS, answerQuestion, expandRow, openTab, renderApp, runToResult } from "../../../test/renderApp";
import { serviceOf } from "../../../test/services";

afterEach(() => {
  vi.restoreAllMocks();
});

const text = (id: string) => screen.getByTestId(id).textContent;

/** One major finding, F-001, with no question and no listed question (CH-44). */
async function resultWithProblemWithoutQuestion() {
  const harness = renderApp({ scenario: "completed-major-no-question" });
  await runToResult(harness);
  return harness;
}

describe("CH-44: a problem without a question in the Questions tab", () => {
  it("is listed as Problema sin pregunta with its explanation, its source and its problem, and counts as a question", async () => {
    const { user } = await resultWithProblemWithoutQuestion();
    expect(screen.getByTestId("count-problems")).toHaveTextContent("1 Problemas");
    expect(screen.getByTestId("count-questions")).toHaveTextContent("1 Preguntas");
    expect(screen.getByTestId("tab-questions")).toHaveTextContent("Preguntas 1");

    await openTab(user, "questions");
    const item = screen.getByTestId("question-q-f-001");
    expect(within(item).getByTestId("question-q-f-001-kind")).toHaveTextContent("Problema sin pregunta");
    expect(text("question-q-f-001-source")).toContain("Historia");
    expect(text("question-q-f-001-finding")).toBe("Viene del problema F-001");
    expect(text("question-q-f-001-text")).toContain("a coupon becomes available at checkout");
    expect(text("question-q-f-001-status")).toBe("Estado: Pendiente");
    expect(screen.getByLabelText("Cómo se resuelve F-001 (opcional)")).toBe(screen.getByTestId("question-q-f-001-answer"));
    expect(screen.getByTestId("question-q-f-001-answer-counter")).toHaveTextContent("0 de 1000 caracteres");
    expect(screen.getByTestId("question-q-f-001-not-applicable")).toHaveTextContent("Marcar como No aplica");
    expect(screen.getByTestId("questions-summary")).toHaveTextContent("1 pendientes, 0 respondidas, 0 no aplican.");
  });

  it("answering it enables Proponer historia mejorada, and the next step goes from answering to proposing", async () => {
    const { user } = await resultWithProblemWithoutQuestion();
    expect(text("chain-progress-text")).toBe("Siguiente: responder 1 pregunta");
    await openTab(user, "questions");
    const propose = screen.getByTestId("questions-propose");
    expect(propose).toHaveAttribute("aria-disabled", "true");

    await answerQuestion(user, "question-q-f-001", "Se recalculan los descuentos y primero va el de miembro.");
    expect(text("question-q-f-001-status")).toBe("Estado: Respondida");
    expect(screen.getByTestId("live-region")).toHaveTextContent("Problema sin pregunta F-001: Respondida.");
    expect(propose).toHaveAttribute("aria-disabled", "false");
    expect(text("chain-progress-text")).toBe("Siguiente: proponer la historia mejorada");

    await user.click(propose);
    expect(screen.getByTestId("improve-dialog")).toHaveTextContent("Se aplican 1 respuesta");
    expect(screen.getByTestId("improve-preview")).toHaveTextContent("Se recalculan los descuentos y primero va el de miembro.");
  });

  it("marking it No aplica closes the problem and leaves the story ready to close as an accepted limitation", async () => {
    const { user } = await resultWithProblemWithoutQuestion();
    await openTab(user, "questions");
    await user.click(screen.getByTestId("question-q-f-001-not-applicable"));
    expect(text("question-q-f-001-status")).toBe("Estado: No aplica");
    expect(text("chain-progress-text")).toBe("Siguiente: cerrar la historia y generar casos");
  });

  it("the Problemas row says it has no question and its link opens the Questions tab at that item", async () => {
    const { user } = await resultWithProblemWithoutQuestion();
    const note = screen.getByTestId("finding-f-001-no-question");
    expect(note).toHaveTextContent("Sin pregunta: indique cómo se resuelve en la pestaña Preguntas");
    expect(screen.getByTestId("finding-f-001-question-status")).toHaveTextContent("Pendiente");
    await expandRow(user, "finding-f-001");
    expect(screen.queryByTestId("finding-f-001-question-text")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("finding-f-001-go-to-question"));
    expect(screen.getByTestId("tab-questions")).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(screen.getByTestId("question-q-f-001-answer")).toHaveFocus());
  });

  it("the improvement is sent with the explanation as the question and the decision as the answer", async () => {
    const improve = vi.fn<ReviewService["improve"]>(() => new Promise<unknown>(() => undefined));
    const body = { ...(RESPONSE_FIXTURES.completedMajorNoQuestion as object), mode: "analysis", testCases: [] };
    const harness = renderApp({ service: { ...serviceOf(() => Promise.resolve(body)), improve } });
    await runToResult(harness);
    const { user } = harness;
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-f-001", "Primero el de miembro.");
    await user.click(screen.getByTestId("questions-propose"));
    await user.click(screen.getByTestId("improve-confirm"));

    const sent = improve.mock.calls[0]?.[0] as ImproveRequest;
    expect(sent.questions).toHaveLength(1);
    expect(sent.questions[0]).toMatchObject({
      id: "Q-001",
      state: "answered",
      answer: "Primero el de miembro.",
    });
    expect(sent.questions[0]?.text).toContain("a coupon becomes available at checkout");
    expect(sent.findings.map((finding) => finding.id)).toEqual(["F-001"]);
  });

  it("verification closes the problem once its decision is answered and the story can then be closed", async () => {
    const harness = await resultWithProblemWithoutQuestion();
    const { user } = harness;
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-f-001", "Primero el de miembro.");
    await user.click(screen.getByTestId("questions-propose"));
    await user.click(screen.getByTestId("improve-confirm"));
    await harness.advance(TEST_DELAY_MS);
    await harness.advance(TEST_DELAY_MS);

    expect(text("chain-progress-text")).toBe("Siguiente: cerrar la historia y generar casos");
  });

  it("is in the export, marked as a problem without a question", async () => {
    const capture = captureDownloads();
    const { user } = await resultWithProblemWithoutQuestion();
    await user.click(screen.getByTestId("open-export"));
    await user.click(screen.getByTestId("export-markdown"));
    const markdown = await capture.blobs[0]!.text();
    expect(markdown).toContain("Q-F-001 (Problema sin pregunta, Fuente: Historia, hallazgo F-001)");
  });

  it("has no detectable accessibility violations on the Questions tab", async () => {
    const { user } = await resultWithProblemWithoutQuestion();
    await openTab(user, "questions");
    expect(await axe(document.body, { rules: { "color-contrast": { enabled: false } } })).toHaveNoViolations();
  });
});
