import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTRACT_VERSION, type ImproveRequest, type ReviewRequest } from "@contract";
import type { ReviewService } from "../../../features/review";
import { RESPONSE_FIXTURES } from "../../../fixtures";
import { captureDownloads, type DownloadCapture } from "../../../test/downloads";
import {
  TEST_DELAY_MS,
  answerQuestion,
  generateProvisionalCases,
  openTab,
  proposeImprovement,
  reachReadyToClose,
  renderApp,
  runToCases,
  runToResult,
  submitExample,
} from "../../../test/renderApp";
import { serviceOf } from "../../../test/services";

afterEach(() => {
  vi.restoreAllMocks();
});

const text = (id: string) => screen.getByTestId(id).textContent;

/** The analysis the real agent returns for the first review: the rich fixture without test cases. */
const analysisBody = () => ({ ...(RESPONSE_FIXTURES.completedRich as object), mode: "analysis", testCases: [] });

describe("locked test cases and progress line (CH-25, CH-26, AC-C9)", () => {
  it("AC-C9: the analysis shows no test case; the tab is present, says why, lists what is missing and offers no closure", async () => {
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;

    expect(screen.queryByTestId("tab-coverage")).not.toBeInTheDocument();
    expect(screen.queryByTestId("tab-improved")).not.toBeInTheDocument();
    expect(screen.queryByTestId(/^test-case-tc-/)).not.toBeInTheDocument();
    expect(screen.getByTestId("tab-test-cases")).toHaveTextContent("Casos de prueba bloqueada");

    await user.click(screen.getByTestId("tab-test-cases"));
    expect(screen.getByTestId("test-cases-locked-notice")).toHaveTextContent("Se generan cuando la historia esté cerrada");
    const checklist = within(screen.getByTestId("test-cases-checklist")).getAllByRole("listitem");
    expect(checklist.map((item) => item.textContent)).toEqual([
      "8 preguntas pendientes",
      "5 problemas abiertos",
      "1 supuesto sin confirmar",
    ]);
    expect(screen.queryByTestId("close-story")).not.toBeInTheDocument();
    expect(screen.getByTestId("generate-provisional")).toBeInTheDocument();
  });

  it("CH-26: one progress line says the next action, and its link lands on the view where it is done", async () => {
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;
    expect(text("chain-progress-text")).toBe("Siguiente: responder 8 preguntas");
    expect(screen.queryByTestId("stepper")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("chain-progress-go"));
    expect(screen.getByTestId("tab-questions")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("tab-questions")).toHaveFocus();

    await openTab(user, "test-cases");
    await user.click(screen.getByTestId("test-cases-go-next"));
    expect(screen.getByTestId("tab-questions")).toHaveAttribute("aria-selected", "true");
  });

  it("CH-26, CH-45: the progress line follows the work: answers (problems without a question included), then the proposal, then closing", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await openTab(harness.user, "questions");
    for (const [id, answer] of [["q-001", "a"], ["q-002", "b"], ["q-003", "c"], ["q-004", "d"], ["q-005", "e"]] as const) {
      await answerQuestion(harness.user, `question-${id}`, answer);
    }
    expect(text("chain-progress-text")).toBe("Siguiente: responder 3 preguntas");
    for (const [id, answer] of [["q-f-003", "f"], ["q-f-004", "g"], ["q-f-005", "h"]] as const) {
      await answerQuestion(harness.user, `question-${id}`, answer);
    }
    expect(text("chain-progress-text")).toBe("Siguiente: proponer la historia mejorada");
    await harness.user.click(screen.getByTestId("assumption-a-001-confirm"));
    await harness.user.click(screen.getByTestId("questions-propose"));
    await harness.user.click(screen.getByTestId("improve-confirm"));
    await harness.advance(TEST_DELAY_MS);
    await harness.advance(TEST_DELAY_MS);
    // The three problems without a question were answered, so verification resolves them and nothing is left to resolve.
    expect(text("chain-progress-text")).toBe("Siguiente: cerrar la historia y generar casos");
  });
});

describe("propose the improved story (CH-11)", () => {
  it("is disabled until a question is answered, then previews exactly what will be sent and sends nothing until confirmed", async () => {
    const improve = vi.fn<ReviewService["improve"]>(() => new Promise<unknown>(() => undefined));
    const harness = renderApp({
      service: { ...serviceOf(() => Promise.resolve(analysisBody())), improve },
    });
    await submitExample(harness);
    await harness.advance(0);
    const { user } = harness;
    await openTab(user, "questions");

    const propose = screen.getByTestId("questions-propose");
    expect(propose).toHaveTextContent("Proponer historia mejorada");
    expect(propose).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("questions-propose-hint")).toHaveTextContent("Responda al menos una pregunta");
    await user.click(propose);
    expect(screen.queryByTestId("improve-dialog")).not.toBeInTheDocument();

    await answerQuestion(user, "question-q-001", "No hay mínimo.");
    expect(propose).toHaveAttribute("aria-disabled", "false");
    await user.click(propose);

    const dialog = screen.getByTestId("improve-dialog");
    expect(dialog).toHaveTextContent("Se aplican 1 respuesta");
    expect(dialog).toHaveTextContent("7 preguntas quedan sin respuesta");
    expect(screen.getByTestId("improve-preview")).toHaveTextContent("Q-001 (respondida):");
    expect(screen.getByTestId("improve-preview")).toHaveTextContent("Respuesta: No hay mínimo.");
    expect(screen.getByTestId("improve-preview")).toHaveTextContent("Q-002 (sin respuesta):");
    expect(improve).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("improve-confirm"));
    expect(improve).toHaveBeenCalledTimes(1);
    const sent = improve.mock.calls[0]?.[0] as ImproveRequest;
    expect(sent.questions.find((question) => question.id === "Q-001")).toMatchObject({ state: "answered", answer: "No hay mínimo." });
    expect(sent.questions.filter((question) => question.state === "unanswered")).toHaveLength(7);
    expect(sent.original.mode).toBeUndefined();
  });

  it("cancelling the preview sends nothing and returns focus to the button", async () => {
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "Respuesta.");
    await user.click(screen.getByTestId("questions-propose"));
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("improve-dialog")).not.toBeInTheDocument();
    expect(screen.getByTestId("screen-result")).toBeInTheDocument();
    expect(screen.getByTestId("questions-propose")).toHaveFocus();
  });
});

describe("running the chain (CH-12, AC-C6)", () => {
  async function startImprovement() {
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "No hay mínimo.");
    await user.click(screen.getByTestId("questions-propose"));
    await user.click(screen.getByTestId("improve-confirm"));
    return harness;
  }

  it("CH-12: shows the real step, the expected time of the step and a cancel button", async () => {
    const harness = await startImprovement();
    expect(screen.getByTestId("processing-heading")).toHaveTextContent("Historia mejorada en curso");
    expect(text("processing-status")).toContain("Paso 1 de 2: redactando la historia mejorada");
    expect(text("expected-wait")).toBe("Se espera entre 45 y 90 segundos para este paso.");
    expect(screen.getByTestId("cancel-review")).toBeInTheDocument();
    // The screen mounts after the previous one finished leaving; its announcement follows on the next frame.
    await waitFor(() =>
      expect(screen.getByTestId("live-region")).toHaveTextContent("Paso 1 de 2: redactando la historia mejorada."),
    );

    await harness.advance(TEST_DELAY_MS);
    expect(text("processing-status")).toContain("Paso 2 de 2: verificando la propuesta");
    expect(screen.getByTestId("live-region")).toHaveTextContent("Paso 2 de 2: verificando la propuesta.");

    await harness.advance(TEST_DELAY_MS);
    expect(screen.getByTestId("screen-result")).toBeInTheDocument();
    expect(screen.getByTestId("tab-improved")).toHaveAttribute("aria-selected", "true");
  });

  it("AC-C6: cancelling in step 1 returns to the previous result with the answers intact and starts no later call", async () => {
    const improveCalls: string[] = [];
    const verify = vi.fn<ReviewService["verify"]>(() => new Promise<unknown>(() => undefined));
    let finishImprove: (value: unknown) => void = () => undefined;
    const improve = vi.fn<ReviewService["improve"]>((request) => {
      improveCalls.push(request.original.title);
      return new Promise<unknown>((resolve) => {
        finishImprove = resolve;
      });
    });
    const harness = renderApp({ service: { review: () => Promise.resolve(analysisBody()), improve, verify } });
    await submitExample(harness);
    await harness.advance(0);
    const { user } = harness;
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "No hay mínimo.");
    await user.click(screen.getByTestId("questions-propose"));
    await user.click(screen.getByTestId("improve-confirm"));
    expect(screen.getByTestId("cancel-hint")).toHaveTextContent("vuelve al resultado anterior, sin cambios");

    await user.click(screen.getByTestId("cancel-review"));
    expect(screen.getByTestId("screen-result")).toBeInTheDocument();
    expect(screen.getByTestId("tab-questions")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("question-q-001-answer")).toHaveValue("No hay mínimo.");
    expect(screen.queryByTestId("tab-improved")).not.toBeInTheDocument();

    // The abandoned call finishing later must not move the session forward.
    await act(async () => {
      finishImprove({ status: "completed" });
      await Promise.resolve();
    });
    expect(verify).not.toHaveBeenCalled();
    expect(screen.queryByTestId("tab-improved")).not.toBeInTheDocument();
  });

  it("AC-C6: cancelling in step 2 discards the half-made proposal and keeps the previous result", async () => {
    const harness = await startImprovement();
    await harness.advance(TEST_DELAY_MS);
    expect(text("processing-status")).toContain("Paso 2 de 2");
    expect(screen.getByTestId("cancel-hint")).toHaveTextContent("La propuesta ya redactada se descarta");
    await harness.user.click(screen.getByTestId("cancel-review"));
    expect(screen.getByTestId("screen-result")).toBeInTheDocument();
    expect(screen.queryByTestId("tab-improved")).not.toBeInTheDocument();
    expect(screen.getByTestId("question-q-001-answer")).toHaveValue("No hay mínimo.");
  });
});

describe("the improved story tab (CH-13 to CH-19)", () => {
  it("CH-13: opens on the verdict in one sentence, with the proposal label and the actions in order", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await proposeImprovement(harness);

    expect(text("improved-verdict")).toBe("1 de 5 problemas resueltos, 1 nuevo, 4 sin resolver");
    expect(screen.getByTestId("improved-proposal-label")).toHaveTextContent("Propuesta pendiente de revisión humana");
    expect(screen.queryByTestId("improved-unverified-label")).not.toBeInTheDocument();
    const actions = [...screen.getByTestId("tabpanel-improved").querySelectorAll<HTMLElement>(".improved-actions button")];
    expect(actions.map((button) => button.textContent)).toEqual([
      "Copiar historia mejorada",
      "Revisar esta historia mejorada",
      "Exportar",
    ]);
    expect(screen.getByTestId("tab-improved")).toHaveTextContent("Historia mejorada");
  });

  it("CH-14: each change says why and its kind; a reword is quieter than an answer; nothing to approve per change (CH-19)", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await proposeImprovement(harness);

    const changes = screen.getAllByTestId("improved-change");
    const answer = changes.find((change) => change.getAttribute("data-kind") === "answer");
    const reword = changes.find((change) => change.getAttribute("data-kind") === "reword");
    expect(answer).toBeDefined();
    expect(reword).toBeDefined();
    expect(within(answer as HTMLElement).getByTestId("improved-change-reason")).toHaveTextContent("Aplica su respuesta a Q-001");
    expect(within(answer as HTMLElement).getByTestId("improved-change-kind")).toHaveTextContent("Respuesta aplicada");
    expect(answer).toHaveClass("change-strong");
    expect(reword).toHaveClass("change-quiet");
    expect(answer).toHaveTextContent("Antes");
    expect(answer).toHaveTextContent("Después");
    for (const change of changes) {
      expect(within(change).queryAllByRole("button")).toHaveLength(0);
    }
  });

  it("CH-15: the open items list who they come from and the source question is one click away", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await proposeImprovement(harness);
    const { user } = harness;

    const list = screen.getByTestId("improved-open-items");
    expect(list).toHaveTextContent("Sigue sin decidir");
    expect(within(list).getAllByRole("listitem")).toHaveLength(8);
    expect(screen.getByTestId("improved-open-q-002")).toHaveTextContent("Pregunta de origen: Q-002");

    await user.click(screen.getByTestId("improved-open-q-002-go"));
    expect(screen.getByTestId("tab-questions")).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(screen.getByTestId("question-q-002-answer")).toHaveFocus());
  });

  it("CH-16: verification per original problem with its quote, and new problems in their own short list with decisions", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await proposeImprovement(harness);
    const { user } = harness;

    expect(screen.queryByTestId("verdict-f-001")).not.toBeInTheDocument();
    await user.click(screen.getByTestId("improved-verification-toggle"));
    expect(text("verdict-f-001-status")).toBe("Resuelto");
    expect(screen.getByTestId("verdict-f-001")).toHaveTextContent("Cita que lo justifica");
    expect(text("verdict-f-002-status")).toBe("Sigue abierto");
    // F-003 has no question of its own and was left unanswered: like any unanswered question, it stays open.
    expect(text("verdict-f-003-status")).toBe("Sigue abierto");
    expect(screen.getByTestId("improved-verification-panel")).toHaveTextContent("no una aprobación de la historia");

    const newProblems = screen.getByTestId("improved-new-problems");
    expect(within(newProblems).getAllByRole("listitem")).toHaveLength(1);
    expect(text("new-problem-np-001-status")).toBe("Estado: Pendiente");
    await user.click(screen.getByTestId("new-problem-np-001-discard"));
    expect(text("new-problem-np-001-status")).toBe("Estado: Descartado");
    expect(screen.getByTestId("new-problem-np-001-discard")).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByTestId("new-problem-np-001-undo"));
    expect(text("new-problem-np-001-status")).toBe("Estado: Pendiente");
    await user.click(screen.getByTestId("new-problem-np-001-approve"));
    expect(text("new-problem-np-001-status")).toBe("Estado: Aprobado");
  });

  it("CH-17: copies the improved story as plain text in one click and says so", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await proposeImprovement(harness);
    await harness.user.click(screen.getByTestId("improved-copy"));
    await waitFor(() => expect(screen.getByTestId("improved-copy-status")).toHaveTextContent("Historia mejorada copiada"));
    const copied = await navigator.clipboard.readText();
    expect(copied).toContain("As a shopper");
    expect(copied).toContain("Acceptance criteria");
    expect(copied).toMatch(/^- AC-1: /m);
    expect(copied).not.toContain("<");
  });

  it("CH-17: without a clipboard the story is shown ready to select", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await proposeImprovement(harness);
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    await harness.user.click(screen.getByTestId("improved-copy"));
    const dialog = await screen.findByTestId("clipboard-fallback-dialog");
    expect(dialog).toHaveTextContent("Copie la historia mejorada a mano");
    expect((within(dialog).getByTestId("clipboard-fallback-text") as HTMLTextAreaElement).value).toContain("As a shopper");
  });

  it("CH-17: reviewing the improved story starts a new analysis round over it, after a confirmation", async () => {
    const calls: ReviewRequest[] = [];
    const review = vi.fn<ReviewService["review"]>((request) => {
      calls.push(request);
      return Promise.resolve(analysisBody());
    });
    const improve = vi.fn<ReviewService["improve"]>((request) =>
      Promise.resolve({
        status: "completed",
        contractVersion: CONTRACT_VERSION,
        reviewStatus: "proposed",
        title: request.original.title,
        story: `${request.original.story} With no minimum order.`,
        acceptanceCriteria: request.original.acceptanceCriteria,
        changes: [],
        openItems: [],
        meta: { model: "m", attempts: 1 },
      }),
    );
    const verify = vi.fn<ReviewService["verify"]>(() =>
      Promise.resolve({
        status: "completed",
        contractVersion: CONTRACT_VERSION,
        reviewStatus: "proposed",
        verdicts: [],
        newProblems: [],
        meta: { model: "m", attempts: 1 },
      }),
    );
    const harness = renderApp({ service: { review, improve, verify } });
    await submitExample(harness);
    await harness.advance(0);
    const { user } = harness;
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "No hay mínimo.");
    await user.click(screen.getByTestId("questions-propose"));
    await user.click(screen.getByTestId("improve-confirm"));
    await harness.advance(0);
    await harness.advance(0);
    await waitFor(() => expect(screen.getByTestId("tab-improved")).toBeInTheDocument());

    await user.click(screen.getByTestId("improved-review"));
    expect(screen.getByTestId("review-improved-dialog")).toHaveTextContent("ronda 2");
    expect(review).toHaveBeenCalledTimes(1);
    await user.click(screen.getByTestId("review-improved-confirm"));

    expect(review).toHaveBeenCalledTimes(2);
    const second = calls[1];
    expect(second?.mode).toBe("analysis");
    expect(second?.story).toContain("With no minimum order.");
    await waitFor(() => expect(screen.getByTestId("round-label")).toHaveTextContent("Ronda 2"));
    expect(screen.queryByTestId("tab-improved")).not.toBeInTheDocument();
    // Two analysis rounds compare problems and questions only: there are no cases to compare.
    expect(screen.getByTestId("round-comparison")).not.toHaveTextContent("Casos de prueba");
  });

  it("a proposal made from older answers says so and offers to propose again", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await proposeImprovement(harness);
    expect(screen.queryByTestId("improved-stale")).not.toBeInTheDocument();
    await openTab(harness.user, "questions");
    await answerQuestion(harness.user, "question-q-002", "Otra respuesta.");
    await openTab(harness.user, "improved");
    expect(screen.getByTestId("improved-stale")).toHaveTextContent("desactualizada");
    await harness.user.click(screen.getByTestId("improved-propose-again"));
    expect(screen.getByTestId("improve-dialog")).toHaveTextContent("Ya hay una propuesta");
  });
});

describe("failures of the chain (AC-C4, AC-C5)", () => {
  it("AC-C5: when verification fails the improved story stays, labelled not verified, with the step 2 error and a retry", async () => {
    const harness = renderApp({ scenario: "chain-verify-failed" });
    await runToResult(harness, "login-ambiguous");
    await proposeImprovement(harness);
    const { user } = harness;

    expect(screen.getByTestId("tab-improved")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("improved-unverified-label")).toHaveTextContent("No verificada");
    expect(text("improved-verdict")).toContain("No verificada");
    expect(screen.getByTestId("improved-verify-error")).toHaveTextContent("Paso 2 de 2");
    expect(screen.getByTestId("improved-proposal-label")).toBeInTheDocument();
    expect(screen.getByTestId("improved-copy")).toBeInTheDocument();
    expect(screen.queryByTestId("improved-verification-toggle")).not.toBeInTheDocument();
    expect(screen.getByTestId("tab-improved")).toHaveTextContent("no verificada");

    await user.click(screen.getByTestId("improved-retry-verification"));
    expect(text("processing-status")).toContain("Paso 2 de 2: verificando la propuesta");
    await harness.advance(TEST_DELAY_MS);
    expect(screen.getByTestId("improved-unverified-label")).toBeInTheDocument();
  });

  it("AC-C4: a blocked improvement shows the block screen, sends nothing more and returns to the intact result", async () => {
    const harness = renderApp({ scenario: "chain-blocked-answer" });
    await runToResult(harness, "login-ambiguous");
    const { user } = harness;
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "Respuesta.");
    await user.click(screen.getByTestId("questions-propose"));
    await user.click(screen.getByTestId("improve-confirm"));
    await harness.advance(TEST_DELAY_MS);

    expect(screen.getByTestId("blocked-heading")).toHaveTextContent("Mejora de la historia bloqueada");
    expect(screen.getByTestId("blocked-nothing-sent")).toHaveTextContent("No se envió nada al modelo");
    await user.click(screen.getByTestId("back-to-input"));
    expect(screen.getByTestId("screen-result")).toBeInTheDocument();
    expect(screen.getByTestId("question-q-001-answer")).toHaveValue("Respuesta.");
    expect(screen.queryByTestId("tab-improved")).not.toBeInTheDocument();
  });

  it("a failed improvement says what failed and keeps the previous result", async () => {
    const harness = renderApp({
      service: {
        review: () => Promise.resolve(analysisBody()),
        improve: () => Promise.reject(new TypeError("Failed to fetch")),
        verify: () => new Promise<unknown>(() => undefined),
      },
    });
    await submitExample(harness);
    await harness.advance(0);
    await openTab(harness.user, "questions");
    await answerQuestion(harness.user, "question-q-001", "Respuesta.");
    await harness.user.click(screen.getByTestId("questions-propose"));
    await harness.user.click(screen.getByTestId("improve-confirm"));
    await waitFor(() => expect(screen.getByTestId("failed-heading")).toHaveTextContent("La historia mejorada no se pudo completar"));
    expect(screen.getByTestId("screen-failed")).toHaveTextContent("El resultado anterior se conserva");
    await harness.user.click(screen.getByTestId("back-to-input"));
    expect(screen.getByTestId("question-q-001-answer")).toHaveValue("Respuesta.");
  });
});

describe("closing the story and generating cases (CH-27, CH-29, AC-C10, AC-C12)", () => {
  it("AC-C12: a story ready to close generates nothing by itself; the closure is offered, not taken", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await reachReadyToClose(harness);
    expect(text("chain-progress-text")).toBe("Siguiente: cerrar la historia y generar casos");
    await openTab(harness.user, "test-cases");
    expect(screen.getByTestId("test-cases-ready")).toHaveTextContent("lista para cerrar");
    expect(screen.getByTestId("close-story")).toBeInTheDocument();

    await harness.advance(10 * 60 * 1000);
    expect(screen.getByTestId("screen-result")).toBeInTheDocument();
    expect(screen.getByTestId("view-test-cases-locked")).toBeInTheDocument();
    expect(screen.queryByTestId(/^test-case-tc-/)).not.toBeInTheDocument();
  });

  it("CH-27: the closing preview says what is closed and the accepted limitations; cancelling generates nothing", async () => {
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;
    // F-003..F-005 are discarded first: doing it after the improvement would make the proposal out of date (CH-53).
    await openTab(user, "problems");
    for (const id of ["f-003", "f-004", "f-005"]) {
      await user.click(screen.getByTestId(`finding-${id}-reject`));
    }
    await openTab(user, "questions");
    await user.click(screen.getByTestId("assumption-a-001-confirm"));
    await user.click(screen.getByTestId("question-q-005-not-applicable"));
    await proposeImprovement(harness, {
      "q-001": "Sin mínimo.",
      "q-002": "Se suma el cupón.",
      "q-003": "Ninguna.",
      "q-004": "El subtotal.",
    });
    await openTab(user, "test-cases");
    await user.click(screen.getByTestId("close-story"));

    const dialog = screen.getByTestId("close-story-dialog");
    expect(dialog).toHaveTextContent("la historia mejorada");
    // The discarded questions of the three problems are not part of the answers used (CH-53): four, not seven.
    expect(screen.getByTestId("close-story-summary")).toHaveTextContent("4 preguntas respondidas");
    expect(screen.getByTestId("close-story-limitations")).toHaveTextContent("Limitaciones aceptadas");
    expect(screen.getByTestId("close-story-limitations")).toHaveTextContent("Q-005");

    await user.click(screen.getByTestId("close-story-cancel"));
    expect(screen.queryByTestId("close-story-dialog")).not.toBeInTheDocument();
    expect(screen.getByTestId("close-story")).toHaveFocus();
    expect(screen.getByTestId("view-test-cases-locked")).toBeInTheDocument();
  });

  it("AC-C10: confirming closes the story and generates the cases with the real step; the cases carry no provisional label", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await reachReadyToClose(harness);
    const { user } = harness;
    await openTab(user, "test-cases");
    await user.click(screen.getByTestId("close-story"));
    expect(screen.getByTestId("close-story-no-limitations")).toBeInTheDocument();
    await user.click(screen.getByTestId("close-story-confirm"));

    expect(screen.getByTestId("processing-heading")).toHaveTextContent("Generación de casos en curso");
    expect(text("processing-status")).toContain("Generando los casos de prueba de la historia cerrada");
    expect(text("expected-wait")).toBe("Se espera entre 30 y 70 segundos.");
    await harness.advance(TEST_DELAY_MS);

    expect(screen.getByTestId("tab-test-cases")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("cases-basis")).toHaveTextContent("historia cerrada");
    expect(screen.getAllByTestId(/^test-case-tc-\d{3}$/)).toHaveLength(17);
    expect(screen.queryByText("Provisional")).not.toBeInTheDocument();
    expect(screen.queryByTestId(/-provisional$/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("close-story")).not.toBeInTheDocument();
    expect(screen.queryByTestId("generate-provisional")).not.toBeInTheDocument();
    expect(screen.getByTestId("tab-coverage")).toBeInTheDocument();
    expect(screen.getByTestId("count-test-cases")).toHaveTextContent("17 Casos de prueba");
    expect(text("chain-progress-text")).toBe("Casos de prueba generados");
  });

  it("CH-29: cancelling the generation returns to the previous result, still closed-ready and without cases", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await reachReadyToClose(harness);
    const { user } = harness;
    await openTab(user, "test-cases");
    await user.click(screen.getByTestId("close-story"));
    await user.click(screen.getByTestId("close-story-confirm"));
    await user.click(screen.getByTestId("cancel-review"));

    expect(screen.getByTestId("screen-result")).toBeInTheDocument();
    expect(screen.getByTestId("tab-test-cases")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("view-test-cases-locked")).toBeInTheDocument();
    expect(screen.queryByTestId("tab-coverage")).not.toBeInTheDocument();
    expect(screen.getByTestId("close-story")).toBeInTheDocument();
  });
});

describe("provisional cases (CH-27, CH-28, AC-C11)", () => {
  it("CH-27: always available once there is an analysis, with a warning that the cases may change and a preview", async () => {
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;
    await openTab(user, "test-cases");
    expect(screen.getByTestId("generate-provisional")).toHaveTextContent("Generar casos provisionales");
    await user.click(screen.getByTestId("generate-provisional"));

    expect(screen.getByTestId("provisional-warning")).toHaveTextContent("Estos casos pueden cambiar");
    expect(screen.getByTestId("provisional-summary")).toHaveTextContent("la historia original");
    expect(screen.getByTestId("provisional-summary")).toHaveTextContent("8 puntos abiertos");
    await user.click(screen.getByTestId("provisional-cancel"));
    expect(screen.getByTestId("generate-provisional")).toHaveFocus();
    expect(screen.queryByTestId("processing-heading")).not.toBeInTheDocument();
  });

  it("AC-C11: each provisional case is labelled, says what it depends on and links to that question", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await generateProvisionalCases(harness);
    const { user } = harness;

    expect(screen.getByTestId("cases-basis")).toHaveTextContent("sin cerrar la historia");
    const labels = screen.getAllByTestId(/^test-case-tc-\d{3}-provisional$/);
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      expect(label).toHaveTextContent("Provisional");
    }
    const first = screen.getByTestId("test-case-tc-001-depends-on");
    expect(first).toHaveTextContent(/Depende de: .*[QA]-\d{3}/);
    const link = within(first).getAllByRole("button")[0] as HTMLElement;
    const target = link.textContent ?? "";
    await user.click(link);
    if (target.startsWith("Q-")) {
      expect(screen.getByTestId("tab-questions")).toHaveAttribute("aria-selected", "true");
      await waitFor(() => expect(screen.getByTestId(`question-${target.toLowerCase()}-answer`)).toHaveFocus());
    } else {
      expect(screen.getByTestId("tab-questions")).toHaveAttribute("aria-selected", "true");
    }
  });

  it("generating again warns before replacing cases the person already reviewed", async () => {
    const harness = renderApp();
    await runToCases(harness);
    const { user } = harness;
    await user.click(screen.getByTestId("generate-provisional"));
    expect(screen.queryByTestId("provisional-risk")).not.toBeInTheDocument();
    await user.click(screen.getByTestId("provisional-cancel"));

    await user.click(screen.getByTestId("test-case-tc-001-approve"));
    await user.click(screen.getByTestId("generate-provisional"));
    expect(screen.getByTestId("provisional-risk")).toHaveTextContent("Ya revisó casos de prueba");
    await user.click(screen.getByTestId("provisional-confirm"));
    await harness.advance(TEST_DELAY_MS);
    expect(text("test-case-tc-001-status")).toBe("Estado: Pendiente");
  });

  it("cancelling the generation of provisional cases keeps the analysis and its answers", async () => {
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "Respuesta.");
    await openTab(user, "test-cases");
    await user.click(screen.getByTestId("generate-provisional"));
    await user.click(screen.getByTestId("provisional-confirm"));
    expect(text("processing-status")).toContain("Generando casos de prueba provisionales");
    await user.click(screen.getByTestId("cancel-review"));
    expect(screen.getByTestId("view-test-cases-locked")).toBeInTheDocument();
    expect(screen.getByTestId("question-q-001-answer")).toHaveValue("Respuesta.");
  });
});

describe("export of the chain (CH-18)", () => {
  let capture: DownloadCapture;
  beforeEach(() => {
    capture = captureDownloads();
  });

  it("exports the improved story, its changes, the verification, the closure state and the provisional cases", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await proposeImprovement(harness);
    await generateProvisionalCases(harness);
    const { user } = harness;

    await user.click(screen.getByTestId("open-export"));
    expect(screen.getByTestId("export-includes")).toHaveTextContent("la historia mejorada");
    expect(screen.getByTestId("export-includes")).toHaveTextContent("provisionales");
    await user.click(screen.getByTestId("export-json"));
    const json = JSON.parse(await capture.blobs[0]!.text()) as {
      header: { casesStatus: string; reviewedByHuman: boolean; statement: string };
      improvedStory: { status: string; reviewedByHuman: boolean; changes: unknown[]; openItems: unknown[] };
      verification: { status: string; summary: string };
      closure: { ready: boolean; confirmed: boolean };
      testCases: { provisional?: boolean; dependsOn?: string[] }[];
    };
    expect(json.header.casesStatus).toBe("provisional");
    expect(json.header.reviewedByHuman).toBe(false);
    // CH-54: the one problem whose question was answered counts as reviewed; nothing else was decided.
    expect(json.header.statement).toContain("Revisión parcial");
    expect(json.header.statement).toContain("1 de 22 elementos tienen decisión");
    expect(json.improvedStory).toMatchObject({ status: "proposed", reviewedByHuman: false });
    expect(json.improvedStory.changes.length).toBeGreaterThan(0);
    // The seven unanswered questions (three of them problems without a question) and the assumption nobody confirmed.
    expect(json.improvedStory.openItems).toHaveLength(8);
    expect(json.verification).toMatchObject({ status: "verified", summary: "1 de 5 problemas resueltos, 1 nuevo, 4 sin resolver" });
    expect(json.closure).toMatchObject({ ready: false, confirmed: false });
    expect(json.testCases.some((testCase) => testCase.provisional === true && (testCase.dependsOn ?? []).length > 0)).toBe(true);

    await user.click(screen.getByTestId("export-markdown"));
    const markdown = await capture.blobs[1]!.text();
    expect(markdown).toContain("Propuesta pendiente de revisión humana");
    expect(markdown).toContain("Provisional");
    expect(markdown).toContain("Depende de");
  });

  it("the human-review statement keeps following the real progress once cases exist", async () => {
    const harness = renderApp();
    await runToCases(harness);
    const { user } = harness;
    await user.click(screen.getByTestId("test-case-tc-001-approve"));
    await user.click(screen.getByTestId("open-export"));
    expect(screen.getByTestId("export-statement")).toHaveTextContent("Revisión parcial");
    expect(screen.getByTestId("export-statement")).toHaveTextContent("1 de 22");
  });

  it("an analysis result exports without the approved-only option and without test cases", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await harness.user.click(screen.getByTestId("open-export"));
    expect(screen.queryByTestId("export-approved-only")).not.toBeInTheDocument();
    await harness.user.click(screen.getByTestId("export-json"));
    const json = JSON.parse(await capture.blobs[0]!.text()) as { header: { casesStatus: string }; testCases: unknown[] };
    expect(json.header.casesStatus).toBe("none");
    expect(json.testCases).toEqual([]);
  });
});

describe("tabs with the improved story", () => {
  it("lists the five views in order once there is a proposal and cases, and the arrow keys reach all of them", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await proposeImprovement(harness);
    await generateProvisionalCases(harness);
    const { user } = harness;
    const tabs = within(screen.getByRole("tablist", { name: "Vistas del resultado" })).getAllByRole("tab");
    expect(tabs.map((tab) => tab.getAttribute("data-test-id"))).toEqual([
      "tab-problems",
      "tab-questions",
      "tab-improved",
      "tab-test-cases",
      "tab-coverage",
    ]);
    await user.click(screen.getByTestId("tab-problems"));
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(screen.getByTestId("tab-improved")).toHaveFocus();
    expect(screen.getByTestId("tabpanel-improved").hidden).toBe(false);
    await user.keyboard("{ArrowRight}");
    expect(screen.getByTestId("tab-test-cases")).toHaveFocus();
  });

  it("a result with cases generated from the analysis keeps the open tab after cancelling an unrelated run", async () => {
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "No hay mínimo.");
    await user.click(screen.getByTestId("questions-propose"));
    await user.click(screen.getByTestId("improve-confirm"));
    await user.click(screen.getByTestId("cancel-review"));
    expect(screen.getByTestId("tab-questions")).toHaveAttribute("aria-selected", "true");
  });
});
