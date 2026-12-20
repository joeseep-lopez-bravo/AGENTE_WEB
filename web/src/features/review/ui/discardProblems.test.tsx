import { act, render, screen, waitFor, within } from "@testing-library/react";
import { axe } from "vitest-axe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReviewResponseSchema, type CompletedResponse } from "@contract";
import { buildQuestionItems } from "../../../features/review";
import { RESPONSE_FIXTURES } from "../../../fixtures";
import { renderApp, submitExample, type AppHarness } from "../../../test/renderApp";
import { sequenceService } from "../../../test/services";
import { DISCARD_NOTICE_MS, DiscardNotice } from "./DiscardedSection";

/**
 * CH-50..CH-55 in the screen. These tests use role and name queries on purpose: they do not depend on the
 * test ids of the tabs, so they keep running whatever the visual design does.
 *
 * completed-rich: five major problems. F-001 and F-002 have a question (Q-001, Q-002); F-003, F-004 and F-005 have
 * none and each gets its "Problema sin pregunta" item (Q-F-003...). completed-minor-only: two minor problems, no
 * question, no item.
 */
const rich = ReviewResponseSchema.parse(RESPONSE_FIXTURES.completedRich) as CompletedResponse;
const minorOnly = ReviewResponseSchema.parse(RESPONSE_FIXTURES.completedMinorOnly) as CompletedResponse;
const AXE_OPTIONS = { rules: { "color-contrast": { enabled: false } } };

afterEach(() => {
  vi.restoreAllMocks();
});

async function openResult(body: CompletedResponse = rich) {
  const { service, calls } = sequenceService(body, body);
  const harness = renderApp({ service });
  await submitExample(harness);
  await waitFor(() => expect(screen.getByTestId("screen-result")).toBeInTheDocument());
  return { harness, calls };
}

const tab = (name: RegExp) => screen.getByRole("tab", { name });
const button = (name: RegExp | string) => screen.getByRole("button", { name });
const liveRegion = () => screen.getByTestId("live-region");

async function reject(harness: AppHarness, findingId: string) {
  await harness.user.click(button(`Rechazar problema ${findingId}`));
}

async function goToQuestionsTab(harness: AppHarness) {
  await harness.user.click(tab(/^Preguntas/));
}

describe("AC-C20: a problem has no Aprobar", () => {
  it("shows no Aprobar on any problem row, and the row actions are Rechazar and Comentar", async () => {
    await openResult();
    expect(screen.queryByRole("button", { name: /Aprobar/ })).not.toBeInTheDocument();
    const group = screen.getByRole("group", { name: "Revisión de problema F-001" });
    expect(within(group).getAllByRole("button").map((item) => item.textContent)).toEqual(["Rechazar", "Comentar"]);
  });

  it("the bulk bar of problems has no approve action: only Rechazar selección", async () => {
    const { harness } = await openResult();
    await harness.user.click(button("Seleccionar varios"));
    expect(screen.queryByRole("button", { name: /Aprobar selección/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Volver a pendiente/ })).not.toBeInTheDocument();
    expect(button("Rechazar selección")).toBeInTheDocument();
  });

  it("the test cases keep their Aprobar, per row and in bulk", async () => {
    const { harness } = await openResult();
    await harness.user.click(tab(/^Casos de prueba/));
    expect(screen.getAllByRole("button", { name: /Aprobar caso de prueba TC-/ }).length).toBeGreaterThan(0);
    await harness.user.click(button("Seleccionar varios"));
    expect(button("Aprobar selección")).toBeInTheDocument();
  });
});

describe("AC-C21: Comentar on a problem leads to its question", () => {
  it("goes to the question of the problem, focuses its answer, highlights it and says so", async () => {
    const { harness } = await openResult();
    await harness.user.click(button("Comentar problema F-001: ir a su pregunta Q-001"));

    expect(tab(/^Preguntas/)).toHaveAttribute("aria-selected", "true");
    const answer = screen.getByRole("textbox", { name: /Respuesta a Q-001/ });
    await waitFor(() => expect(answer).toHaveFocus());
    expect(answer.closest("li")).toHaveClass("question-highlight");
    expect(liveRegion()).toHaveTextContent("Pregunta Q-001");
  });

  it("a blocker or major problem without a question leads to its Problema sin pregunta item", async () => {
    const { harness } = await openResult();
    await harness.user.click(button("Comentar problema F-003: ir a su pregunta Q-F-003"));
    expect(tab(/^Preguntas/)).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(screen.getByRole("textbox", { name: /Cómo se resuelve F-003/ })).toHaveFocus());
  });

  it("a minor problem without a question keeps the comment box in its row, and its comment counts as reviewed", async () => {
    const { harness } = await openResult(minorOnly);
    const progress = () => screen.getByTestId("review-progress");
    expect(progress()).toHaveTextContent("0 de ");
    await harness.user.click(button("Comentar sobre problema F-001"));
    expect(tab(/^Problemas/)).toHaveAttribute("aria-selected", "true");
    const box = screen.getByRole("textbox", { name: /Comentario sobre F-001/ });
    expect(box).toHaveFocus();
    await harness.user.type(box, "Lo veo con el equipo.");
    expect(progress()).toHaveTextContent("1 de ");
  });
});

describe("AC-C22: Rechazar discards the problem and its question", () => {
  it("removes both from lists, counters and badges, names it in the live region and offers Deshacer", async () => {
    const { harness } = await openResult();
    expect(tab(/^Problemas\s*5$/)).toBeInTheDocument();
    expect(tab(/^Preguntas\s*8$/)).toBeInTheDocument();

    await reject(harness, "F-001");

    expect(screen.queryByRole("button", { name: "Rechazar problema F-001" })).not.toBeInTheDocument();
    expect(tab(/^Problemas\s*4$/)).toBeInTheDocument();
    expect(tab(/^Preguntas\s*7$/)).toBeInTheDocument();
    expect(screen.getByTestId("count-problems")).toHaveTextContent("4");
    expect(liveRegion()).toHaveTextContent("Problema F-001 descartado, junto con su pregunta.");
    expect(screen.getByTestId("discard-notice-text")).toHaveTextContent("Problema F-001 descartado, junto con su pregunta.");

    await goToQuestionsTab(harness);
    expect(screen.queryByRole("textbox", { name: /Respuesta a Q-001/ })).not.toBeInTheDocument();
    expect(screen.getByTestId("questions-summary")).toHaveTextContent("1 descartadas");
  });

  it("Deshacer in the notice restores both at once", async () => {
    const { harness } = await openResult();
    await reject(harness, "F-001");
    await harness.user.click(button("Deshacer"));
    expect(screen.queryByTestId("discard-notice")).not.toBeInTheDocument();
    expect(button("Rechazar problema F-001")).toBeInTheDocument();
    expect(tab(/^Problemas\s*5$/)).toBeInTheDocument();
    expect(tab(/^Preguntas\s*8$/)).toBeInTheDocument();
  });

  it("the notice is gone after navigating to another tab", async () => {
    const { harness } = await openResult();
    await reject(harness, "F-001");
    expect(screen.getByTestId("discard-notice")).toBeInTheDocument();
    await goToQuestionsTab(harness);
    expect(screen.queryByTestId("discard-notice")).not.toBeInTheDocument();
  });

  it("Descartados is collapsed, labels the problem Descartado and Restaurar brings back the problem and its question", async () => {
    const { harness } = await openResult();
    await reject(harness, "F-001");
    const toggle = button(/Descartados \(1\)/);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await harness.user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const section = screen.getByTestId("findings-discarded");
    expect(within(section).getByText("Descartado")).toBeInTheDocument();

    await harness.user.click(within(section).getByRole("button", { name: "Restaurar problema F-001" }));
    expect(screen.queryByTestId("findings-discarded")).not.toBeInTheDocument();
    expect(button("Rechazar problema F-001")).toBeInTheDocument();
    expect(tab(/^Preguntas\s*8$/)).toBeInTheDocument();
    await goToQuestionsTab(harness);
    expect(screen.getByRole("textbox", { name: /Respuesta a Q-001/ })).toBeInTheDocument();
  });

  it("the question tab lists it under Descartados as Descartada and Restaurar there restores the problem too", async () => {
    const { harness } = await openResult();
    await reject(harness, "F-001");
    await goToQuestionsTab(harness);
    await harness.user.click(button(/Descartados \(1\)/));
    const section = screen.getByTestId("questions-discarded");
    expect(within(section).getByText("Descartada")).toBeInTheDocument();

    await harness.user.click(within(section).getByRole("button", { name: "Restaurar pregunta Q-001 y su problema" }));
    expect(screen.getByRole("textbox", { name: /Respuesta a Q-001/ })).toBeInTheDocument();
    await harness.user.click(tab(/^Problemas/));
    expect(button("Rechazar problema F-001")).toBeInTheDocument();
    expect(tab(/^Problemas\s*5$/)).toBeInTheDocument();
  });

  it("a blocker or major problem without a question discards its Problema sin pregunta item", async () => {
    const { harness } = await openResult();
    await reject(harness, "F-003");
    expect(tab(/^Preguntas\s*7$/)).toBeInTheDocument();
    await goToQuestionsTab(harness);
    expect(screen.queryByRole("textbox", { name: /Cómo se resuelve F-003/ })).not.toBeInTheDocument();
    await harness.user.click(button(/Descartados \(1\)/));
    expect(screen.getByTestId("questions-discarded")).toHaveTextContent("Problema sin pregunta F-003");
  });

  it("the bulk Rechazar discards each selected problem with its question, after the confirmation", async () => {
    const { harness } = await openResult();
    await harness.user.click(button("Seleccionar varios"));
    await harness.user.click(screen.getByRole("checkbox", { name: "Seleccionar F-001" }));
    await harness.user.click(screen.getByRole("checkbox", { name: "Seleccionar F-003" }));
    await harness.user.click(button("Rechazar selección"));
    await harness.user.click(button("Confirmar (2)"));

    expect(tab(/^Problemas\s*3$/)).toBeInTheDocument();
    expect(tab(/^Preguntas\s*6$/)).toBeInTheDocument();
    expect(liveRegion()).toHaveTextContent("2 problemas descartados, junto con sus preguntas.");
    await harness.user.click(button(/Descartados \(2\)/));
    expect(screen.getByTestId("findings-discarded")).toHaveTextContent("Problema F-001");
    expect(screen.getByTestId("findings-discarded")).toHaveTextContent("Problema F-003");
  });

  it("discarding every problem leaves a message and the way back, and the header counts them as reviewed", async () => {
    const { harness } = await openResult(minorOnly);
    await reject(harness, "F-001");
    await reject(harness, "F-002");
    expect(screen.getByTestId("findings-all-discarded")).toBeInTheDocument();
    expect(screen.getByTestId("review-progress")).toHaveTextContent("2 de 4 revisados");
  });
});

describe("AC-C23: what follows a discard", () => {
  it("the next step asks to answer one question less: the discarded one is not open any more", async () => {
    const { harness } = await openResult({ ...rich, mode: "analysis", testCases: [] });
    const step = () => screen.getByTestId("chain-progress-text").textContent ?? "";
    expect(step()).toBe("Siguiente: responder 8 preguntas");
    await reject(harness, "F-001");
    expect(step()).toBe("Siguiente: responder 7 preguntas");
    await harness.user.click(button("Deshacer"));
    expect(step()).toBe("Siguiente: responder 8 preguntas");
  });

  it("the next round keeps the discarded question in askedQuestions and does not send its answer", async () => {
    const { harness, calls } = await openResult();
    const questionText = buildQuestionItems(rich).find((item) => item.id === "Q-001")?.text ?? "";
    await goToQuestionsTab(harness);
    await harness.user.type(screen.getByRole("textbox", { name: /Respuesta a Q-001/ }), "Respuesta que se descarta.");
    await harness.user.type(screen.getByRole("textbox", { name: /Respuesta a Q-002/ }), "Respuesta que se conserva.");
    await harness.user.click(tab(/^Problemas/));
    await reject(harness, "F-001");
    await goToQuestionsTab(harness);
    await harness.user.click(screen.getByTestId("questions-apply"));
    await harness.user.click(screen.getByTestId("review-again-confirm"));
    await waitFor(() => expect(calls).toHaveLength(2));

    const second = calls[1];
    expect(second?.askedQuestions).toContain(questionText);
    expect(second?.context ?? "").toContain("Respuesta que se conserva.");
    expect(second?.context ?? "").not.toContain("Respuesta que se descarta.");
  });
});

describe("keyboard and accessibility of the discard", () => {
  it("the Deshacer notice dismisses itself after ten seconds, and correctness does not depend on it", () => {
    vi.useFakeTimers();
    try {
      const onDismiss = vi.fn();
      render(<DiscardNotice message="Problema F-001 descartado." onUndo={() => undefined} onDismiss={onDismiss} />);
      act(() => {
        vi.advanceTimersByTime(DISCARD_NOTICE_MS - 1);
      });
      expect(onDismiss).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(onDismiss).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Rechazar, Descartados and Restaurar work with the keyboard alone", async () => {
    const { harness } = await openResult();
    button("Rechazar problema F-001").focus();
    await harness.user.keyboard("{Enter}");
    expect(screen.queryByRole("button", { name: "Rechazar problema F-001" })).not.toBeInTheDocument();

    const toggle = button(/Descartados \(1\)/);
    toggle.focus();
    await harness.user.keyboard("{Enter}");
    const restore = screen.getByRole("button", { name: "Restaurar problema F-001" });
    restore.focus();
    await harness.user.keyboard(" ");
    expect(button("Rechazar problema F-001")).toBeInTheDocument();
  });

  it("Comentar is reachable with the keyboard and moves the focus to the answer", async () => {
    const { harness } = await openResult();
    button("Comentar problema F-002: ir a su pregunta Q-002").focus();
    await harness.user.keyboard("{Enter}");
    await waitFor(() => expect(screen.getByRole("textbox", { name: /Respuesta a Q-002/ })).toHaveFocus());
  });

  it("has no axe violations with the notice and the open Descartados section, in both tabs", async () => {
    const { harness } = await openResult();
    await reject(harness, "F-001");
    await harness.user.click(button(/Descartados \(1\)/));
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
    await goToQuestionsTab(harness);
    await harness.user.click(button(/Descartados \(1\)/));
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
  });
});
