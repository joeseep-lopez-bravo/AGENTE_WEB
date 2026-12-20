import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "vitest-axe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReviewResponseSchema, type CompletedResponse, type ReviewRequest } from "@contract";
import { App } from "../../../App";
import type { ReviewService } from "../index";
import { RESPONSE_FIXTURES } from "../../../fixtures";
import { makeAnalysis, makeCompleted, makeTestCase } from "../../../test/builders";
import { captureDownloads, type DownloadCapture } from "../../../test/downloads";
import { createFakeClock } from "../../../test/fakeClock";
import { RECORDED_EXAMPLES } from "../../../test/recordedExamples";
import { TEST_DELAY_MS, answerQuestion, openTab, renderApp, runToResult, submitExample, type AppHarness } from "../../../test/renderApp";
import { serviceOf } from "../../../test/services";

const AXE_OPTIONS = { rules: { "color-contrast": { enabled: false } } };
const AUTO_NOTE = "Los casos se generaron automáticamente porque no quedaban preguntas ni problemas abiertos.";
const AUTO_STARTED = "Se inició automáticamente porque no quedan preguntas ni problemas abiertos.";
const SETTING_LABEL = "Generar los casos automáticamente cuando no queden preguntas ni problemas abiertos";

afterEach(() => {
  vi.restoreAllMocks();
});

const rich = ReviewResponseSchema.parse(RESPONSE_FIXTURES.completedRich) as CompletedResponse;
const firstRound = (): CompletedResponse => ({ ...rich, mode: "analysis", testCases: [] });
const cleanRound = () => makeAnalysis({ findings: [], questions: [], assumptions: [] });
const casesBody = () =>
  makeCompleted({ mode: "cases", findings: [], questions: [], assumptions: [], testCases: [makeTestCase("TC-001")], coverageGaps: [] });

/**
 * A service that answers the first review with the rich analysis and the second with a clean story, then holds the
 * cases request until `release` is called, so the automatic run can be observed while it waits.
 */
function heldCasesService() {
  const calls: ReviewRequest[] = [];
  let release: () => void = () => undefined;
  const service: ReviewService = serviceOf((request) => {
    calls.push(request);
    if (calls.length === 1) return Promise.resolve(structuredClone(firstRound()));
    if (calls.length === 2) return Promise.resolve(structuredClone(cleanRound()));
    return new Promise((resolve) => {
      release = () => resolve(structuredClone(casesBody()));
    });
  });
  return { service, calls, release: () => release() };
}

/** Answers Q-001 in round 1 and asks for round 2, which comes back clean. */
async function roundTwoClean(harness: AppHarness): Promise<void> {
  const { user } = harness;
  await runToResult(harness);
  await openTab(user, "questions");
  await answerQuestion(user, "question-q-001", "Sin mínimo.");
  await user.click(screen.getByTestId("questions-apply"));
  await user.click(screen.getByTestId("review-again-confirm"));
}

const text = (id: string) => screen.getByTestId(id).textContent;

describe("CH-48: the setting in the Questions tab", () => {
  it("is on by default in the application, with the exact label, and 'Nueva revisión' keeps the person's choice", async () => {
    // The application's own wiring: no `autoCases` prop, so no harness default is involved.
    const clock = createFakeClock(new Date(2026, 11, 17, 12, 0, 0).getTime());
    render(<App clock={clock} delayMs={TEST_DELAY_MS} initialScenarioId="completed-rich" examples={RECORDED_EXAMPLES} />);
    const user = userEvent.setup();
    const reviewExample = async () => {
      await user.click(screen.getByTestId("input-options-toggle"));
      await user.click(screen.getByTestId("load-example-discount-rules"));
      await user.click(screen.getByTestId("submit-review"));
      await act(async () => {
        clock.advance(TEST_DELAY_MS);
        await Promise.resolve();
      });
      await openTab(user, "questions");
    };

    await reviewExample();
    expect(screen.getByRole("checkbox", { name: SETTING_LABEL })).toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: SETTING_LABEL }));
    expect(screen.getByRole("checkbox", { name: SETTING_LABEL })).not.toBeChecked();

    await user.click(screen.getByTestId("new-review"));
    await user.click(screen.getByTestId("new-review-confirm"));
    expect(screen.getByTestId("screen-input")).toBeInTheDocument();
    await reviewExample();
    expect(screen.getByRole("checkbox", { name: SETTING_LABEL })).not.toBeChecked();
  });

  it("is off in the test harness, so the manual flow tests stay as they were", async () => {
    const harness = renderApp({ scenario: "completed-rich" });
    await runToResult(harness);
    await openTab(harness.user, "questions");
    expect(screen.getByRole("checkbox", { name: SETTING_LABEL })).not.toBeChecked();
  });

  it("is also there when the agent has no questions, and turning it off keeps the manual flow after the next round", async () => {
    const { service, calls } = heldCasesService();
    const harness = renderApp({ service, autoCases: true });
    const { user } = harness;
    await runToResult(harness);
    await openTab(user, "questions");
    await user.click(screen.getByRole("checkbox", { name: SETTING_LABEL }));
    await answerQuestion(user, "question-q-001", "Sin mínimo.");
    await user.click(screen.getByTestId("questions-apply"));
    await user.click(screen.getByTestId("review-again-confirm"));
    await waitFor(() => expect(screen.getByTestId("round-label")).toHaveTextContent("Ronda 2"));

    // AC-C12: nothing was generated, the story waits for the person.
    expect(calls).toHaveLength(2);
    expect(screen.queryByTestId("screen-processing")).not.toBeInTheDocument();
    await openTab(user, "questions");
    expect(screen.getByTestId("questions-empty")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: SETTING_LABEL })).not.toBeChecked();
    await openTab(user, "test-cases");
    expect(screen.getByTestId("close-story")).toHaveTextContent("Cerrar historia y generar casos");
    expect(screen.getByTestId("generate-provisional")).toBeInTheDocument();
  });
});

describe("CH-48, AC-C18: the automatic run", () => {
  it("announces itself under the title and keeps the real step, the expected time and the cancel", async () => {
    const harness = renderApp({ scenario: "completed-minor-only", autoCases: true });
    await submitExample(harness);
    await harness.advance(TEST_DELAY_MS);

    expect(screen.getByTestId("screen-processing")).toBeInTheDocument();
    expect(text("processing-automatic")).toBe(AUTO_STARTED);
    expect(text("processing-heading")).toBe("Generación de casos en curso");
    expect(text("processing-status")).toContain("Generando los casos de prueba de la historia cerrada");
    expect(text("expected-wait")).toContain("Se espera entre 30 y 70 segundos");
    expect(screen.getByTestId("cancel-review")).toBeInTheDocument();
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("ends on the cases with the note, the answers used and the accepted limitations", async () => {
    const harness = renderApp({ scenario: "completed-minor-only", autoCases: true });
    await submitExample(harness);
    await harness.advance(TEST_DELAY_MS);
    await harness.advance(TEST_DELAY_MS);

    const note = screen.getByTestId("cases-auto-note");
    expect(within(note).getByText(AUTO_NOTE)).toBeInTheDocument();
    expect(text("cases-auto-answers")).toBe("Respuestas usadas: 0.");
    const limitations = within(screen.getByTestId("cases-auto-limitations")).getAllByRole("listitem");
    expect(limitations).toHaveLength(2);
    expect(limitations[0]).toHaveTextContent(/^Observación menor F-001: /);
    expect(screen.getByTestId("cases-basis")).toHaveTextContent("Casos generados con la historia cerrada.");
    expect(screen.getByTestId("chain-progress-text")).toHaveTextContent("Casos de prueba generados");
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("a cancel returns to the result untouched and the cases do not start again; the person can still close by hand", async () => {
    const harness = renderApp({ scenario: "completed-minor-only", autoCases: true });
    const { user } = harness;
    await submitExample(harness);
    await harness.advance(TEST_DELAY_MS);
    await user.click(screen.getByTestId("cancel-review"));

    expect(screen.queryByTestId("screen-processing")).not.toBeInTheDocument();
    await harness.advance(TEST_DELAY_MS * 3);
    expect(screen.queryByTestId("screen-processing")).not.toBeInTheDocument();
    await openTab(user, "test-cases");
    expect(screen.getByTestId("close-story")).toBeInTheDocument();
    expect(screen.queryByTestId("cases-auto-note")).not.toBeInTheDocument();
  });

  it("with the setting off a ready result waits for the person and the manual cases carry no automatic note", async () => {
    const harness = renderApp({ scenario: "completed-minor-only" });
    const { user } = harness;
    await runToResult(harness);
    expect(screen.queryByTestId("screen-processing")).not.toBeInTheDocument();
    await openTab(user, "test-cases");
    await user.click(screen.getByTestId("close-story"));
    await user.click(screen.getByTestId("close-story-confirm"));
    expect(screen.getByTestId("screen-processing")).toBeInTheDocument();
    expect(screen.queryByTestId("processing-automatic")).not.toBeInTheDocument();
    expect(text("processing-status")).toContain("Generando los casos de prueba de la historia cerrada");
  });
});

describe("CH-47, AC-C19: earlier answers count", () => {
  it("the closing preview says one answer from an earlier round, never 0, when round 2 has no questions", async () => {
    const { service } = heldCasesService();
    const harness = renderApp({ service });
    await roundTwoClean(harness);
    await waitFor(() => expect(screen.getByTestId("round-label")).toHaveTextContent("Ronda 2"));
    await openTab(harness.user, "test-cases");
    await harness.user.click(screen.getByTestId("close-story"));

    const summary = text("close-story-summary") ?? "";
    expect(summary).toContain("1 pregunta respondida (1 de una ronda anterior).");
    expect(summary).not.toContain("0 preguntas respondidas");
  });

  it("the automatic cases carry the clarification block and the note counts the answer of round 1", async () => {
    const { service, calls, release } = heldCasesService();
    const harness = renderApp({ service, autoCases: true });
    const capture: DownloadCapture = captureDownloads();
    await roundTwoClean(harness);
    await waitFor(() => expect(screen.getByTestId("processing-automatic")).toHaveTextContent(AUTO_STARTED));

    expect(calls[2]).toMatchObject({ mode: "cases", casesInput: { closed: true } });
    expect(calls[2]?.context).toContain("Clarifications from the person responsible for the story:");
    expect(calls[2]?.context).toContain("Answer: Sin mínimo.");
    await act(async () => {
      release();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("cases-auto-note")).toBeInTheDocument());
    expect(text("cases-auto-answers")).toBe("Respuestas usadas: 1.");
    expect(screen.queryByTestId("cases-auto-limitations")).not.toBeInTheDocument();

    await harness.user.click(screen.getByTestId("open-export"));
    await harness.user.click(screen.getByTestId("export-markdown"));
    expect(await capture.blobs[0]?.text()).toContain("- Cierre: automático");
    expect(calls).toHaveLength(3);
  });

  it("the setting and the note pass the accessibility check", async () => {
    const { service, release } = heldCasesService();
    const harness = renderApp({ service, autoCases: true });
    await roundTwoClean(harness);
    await waitFor(() => expect(screen.getByTestId("processing-automatic")).toBeInTheDocument());
    await act(async () => {
      release();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("cases-auto-note")).toBeInTheDocument());
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
    await openTab(harness.user, "questions");
    expect(screen.getByRole("checkbox", { name: SETTING_LABEL })).toBeChecked();
    expect(await axe(document.body, AXE_OPTIONS)).toHaveNoViolations();
  });
});
