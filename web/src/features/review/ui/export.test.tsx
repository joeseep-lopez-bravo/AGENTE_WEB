import { screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTRACT_VERSION } from "@contract";
import { beforeUnloadWarns, captureDownloads, type DownloadCapture } from "../../../test/downloads";
import { answerQuestion, openTab, renderApp, runToCases, runToResult, type AppHarness } from "../../../test/renderApp";

afterEach(() => {
  vi.restoreAllMocks();
});

async function openExport(harness: AppHarness) {
  await harness.user.click(screen.getByTestId("open-export"));
  expect(screen.getByTestId("export-dialog")).toBeInTheDocument();
}

describe("export (W-20, W-21, AC-W9)", () => {
  let capture: DownloadCapture;
  beforeEach(() => {
    capture = captureDownloads();
  });

  it("W-20: Exportar opens a dialog with the reviewer name, the format and the approved-only option; Escape closes it and returns focus", async () => {
    const harness = renderApp();
    await runToCases(harness);
    const opener = screen.getByTestId("open-export");
    await harness.user.click(opener);

    expect(screen.getByTestId("export-reviewer-name")).toHaveFocus();
    expect(screen.getByTestId("export-approved-only")).not.toBeChecked();
    expect(screen.getByTestId("export-markdown")).toBeInTheDocument();
    expect(screen.getByTestId("export-json")).toBeInTheDocument();

    await harness.user.keyboard("{Escape}");
    expect(screen.queryByTestId("export-dialog")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it("AC-W9: exports Markdown with states, comments, reviewer, date, model and the AI statement", async () => {
    const harness = renderApp();
    await runToCases(harness);
    const { user } = harness;

    await openTab(user, "test-cases");
    await user.click(screen.getByTestId("test-case-tc-001-approve"));
    await user.click(screen.getByTestId("test-case-tc-002-reject"));
    await user.click(screen.getByTestId("test-case-tc-002-comment-toggle"));
    await user.type(screen.getByTestId("test-case-tc-002-comment"), "Falta el dato de negocio");
    await openExport(harness);
    // With an approved case the approved-only scope is on by default; this test checks the whole review.
    await user.click(screen.getByTestId("export-approved-only"));
    await user.type(screen.getByTestId("export-reviewer-name"), "Ana Pérez");
    expect(screen.getByTestId("export-statement")).toHaveTextContent("Revisión parcial");
    expect(screen.getByTestId("export-statement")).toHaveTextContent("Ana Pérez");

    await user.click(screen.getByTestId("export-markdown"));

    expect(capture.blobs).toHaveLength(1);
    expect(capture.downloads[0]).toMatch(/\.md$/);
    expect(capture.blobs[0]?.type).toContain("text/markdown");
    const markdown = await capture.blobs[0]!.text();
    expect(markdown).toContain("Ana Pérez");
    expect(markdown).toContain("2026-12-17");
    expect(markdown).toContain("gpt-6.1-terra");
    expect(markdown).toContain(CONTRACT_VERSION);
    expect(markdown).toContain("Falta el dato de negocio");
    expect(markdown).toMatch(/generado por IA/);
    expect(markdown).toContain("Aprobado");
    expect(markdown).toContain("Rechazado");
    expect(markdown).toContain("TC-017");
    expect(screen.getByTestId("export-status")).toHaveTextContent(".md");
  });

  it("AC-W9: exports JSON with each item's state and comment, and the header fields", async () => {
    const harness = renderApp();
    await runToCases(harness);
    const { user } = harness;

    await openTab(user, "problems");
    // A problem is discarded (CH-52); its comment lives in the question, so the comment is on a test case here.
    await user.click(screen.getByTestId("finding-f-002-reject"));
    await openTab(user, "test-cases");
    await user.click(screen.getByTestId("test-case-tc-001-comment-toggle"));
    await user.type(screen.getByTestId("test-case-tc-001-comment"), "No aplica");
    await openExport(harness);
    await user.click(screen.getByTestId("export-json"));

    expect(capture.downloads[0]).toMatch(/\.json$/);
    const document = JSON.parse(await capture.blobs[0]!.text()) as {
      header: { reviewer: string | null; model: string; contractVersion: string; date: string; dataClassification: string };
      findings: { id: string; review: { decision: string; comment: string; discarded?: boolean } }[];
      testCases: { id: string; review: { decision: string; comment: string } }[];
    };
    expect(document.header.reviewer).toBeNull();
    expect(document.header.model).toBe("gpt-6.1-terra");
    expect(document.header.contractVersion).toBe(CONTRACT_VERSION);
    expect(document.header.dataClassification).toBe("synthetic");
    expect(document.header.date).toBe("2026-12-17");
    expect(document.findings.find((finding) => finding.id === "F-002")?.review).toEqual({
      decision: "rejected",
      comment: "",
      discarded: true,
    });
    expect(document.testCases.find((testCase) => testCase.id === "TC-001")?.review).toMatchObject({ comment: "No aplica" });
    expect(document.testCases).toHaveLength(17);
  });

  it("W-20: the full export includes the questions with their status and answer, and the assumption confirmation", async () => {
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", "No hay mínimo.");
    await user.click(screen.getByTestId("question-q-002-not-applicable"));
    await user.click(screen.getByTestId("assumption-a-001-confirm"));

    await openExport(harness);
    await user.click(screen.getByTestId("export-json"));
    const document = JSON.parse(await capture.blobs[0]!.text()) as {
      questions: { id: string; status: string; answer: string }[];
      assumptions: { id: string; review: { state: string } }[];
    };
    const byId = Object.fromEntries(document.questions.map((question) => [question.id, question]));
    expect(byId["Q-001"]).toMatchObject({ status: "answered", answer: "No hay mínimo." });
    expect(byId["Q-002"]?.status).toBe("not_applicable");
    expect(byId["Q-003"]?.status).toBe("pending");
    expect(document.assumptions[0]?.review.state).toBe("confirmed");

    await user.click(screen.getByTestId("export-markdown"));
    const markdown = await capture.blobs[1]!.text();
    expect(markdown).toContain("No hay mínimo.");
  });

  it("AC-W9: the approved-only option exports only approved test cases", async () => {
    const harness = renderApp();
    await runToCases(harness);
    const { user } = harness;

    await openTab(user, "test-cases");
    await user.click(screen.getByTestId("test-case-tc-001-approve"));
    await user.click(screen.getByTestId("test-case-tc-002-reject"));
    await openExport(harness);
    // With approved cases, the approved-only file is the natural choice and says what it is for (X-32).
    expect(screen.getByTestId("export-approved-only")).toBeChecked();
    expect(screen.getByTestId("export-approved-only")).toHaveAccessibleName("Solo casos aprobados (para ejecutarlos después)");
    expect(screen.getByTestId("export-scope-hint")).toHaveTextContent("Ejecutar casos guardados");
    await user.click(screen.getByTestId("export-json"));

    const document = JSON.parse(await capture.blobs[0]!.text()) as {
      header: { scope: string };
      testCases: { id: string; review: { decision: string } }[];
      findings?: unknown;
    };
    expect(document.header.scope).toBe("approved_test_cases");
    expect(document.testCases.map((testCase) => testCase.id)).toEqual(["TC-001"]);
    expect(document.testCases.every((testCase) => testCase.review.decision === "approved")).toBe(true);
    expect(document.findings).toBeUndefined();
    expect(capture.downloads[0]).toContain("aprobados");

    // The full review stays one click away.
    await user.click(screen.getByTestId("export-approved-only"));
    await user.click(screen.getByTestId("export-json"));
    const full = JSON.parse(await capture.blobs[1]!.text()) as { header: { scope: string }; testCases: unknown[] };
    expect(full.header.scope).toBe("full");
    expect(full.testCases).toHaveLength(17);
  });

  it("W-20: revokes the object URL after the download and never uses a server", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await openExport(harness);
    await harness.user.click(screen.getByTestId("export-markdown"));
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    await harness.advance(1000);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:test-1");
    expect(document.querySelector("a[download]")).toBeNull();
  });

  it("W-21: shows the header statement before exporting, even without a reviewer name", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await openExport(harness);
    expect(screen.getByTestId("export-statement")).toHaveTextContent("Contenido generado por IA");
    expect(screen.getByTestId("export-statement")).toHaveTextContent("sin revisión humana");
  });

  it("W-21: the reviewer name is kept when the dialog is opened again", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await openExport(harness);
    await harness.user.type(screen.getByTestId("export-reviewer-name"), "Ana");
    await harness.user.click(screen.getByTestId("export-close"));
    await openExport(harness);
    expect(screen.getByTestId("export-reviewer-name")).toHaveValue("Ana");
  });
});

describe("session (W-23, W-24, AC-W10)", () => {
  beforeEach(() => {
    captureDownloads();
  });

  it("AC-W10: warns before leaving only while there is unexported review work", async () => {
    const harness = renderApp();
    expect(beforeUnloadWarns()).toBe(false);

    await runToResult(harness);
    expect(beforeUnloadWarns()).toBe(true);

    await openExport(harness);
    await harness.user.click(screen.getByTestId("export-markdown"));
    expect(beforeUnloadWarns()).toBe(false);

    await harness.user.click(screen.getByTestId("export-close"));
    await harness.user.click(screen.getByTestId("finding-f-001-reject"));
    expect(beforeUnloadWarns()).toBe(true);

    await openExport(harness);
    await harness.user.click(screen.getByTestId("export-json"));
    expect(beforeUnloadWarns()).toBe(false);
  });

  it("AC-W10: stores nothing in the browser after a full flow", async () => {
    const harness = renderApp();
    await runToResult(harness);
    await harness.user.click(screen.getByTestId("finding-f-003-reject"));
    await openTab(harness.user, "questions");
    await answerQuestion(harness.user, "question-q-001", "Una respuesta");
    await openExport(harness);
    await harness.user.type(screen.getByTestId("export-reviewer-name"), "Ana");
    await harness.user.click(screen.getByTestId("export-json"));

    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
  });

  it("W-24: a new review asks for confirmation and, once confirmed, clears everything", async () => {
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;
    await user.click(screen.getByTestId("finding-f-001-reject"));

    await user.click(screen.getByTestId("new-review"));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("sin exportar");
    await user.click(screen.getByTestId("new-review-cancel"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByTestId("new-review")).toHaveFocus();
    expect(screen.getByTestId("screen-result")).toBeInTheDocument();

    await user.click(screen.getByTestId("new-review"));
    await user.click(screen.getByTestId("new-review-confirm"));

    expect(screen.getByTestId("screen-input")).toBeInTheDocument();
    expect(screen.getByTestId("input-title")).toHaveValue("");
    expect(screen.getByTestId("input-story")).toHaveValue("");
    expect(screen.queryByTestId("criterion-1-text")).not.toBeInTheDocument();
    expect(screen.queryByTestId("screen-result")).not.toBeInTheDocument();
    expect(screen.getByTestId("input-heading")).toHaveFocus();
    expect(beforeUnloadWarns()).toBe(false);
  });

  it("W-24: asks for confirmation even when nothing is unexported", async () => {
    const harness = renderApp();
    await harness.user.type(screen.getByTestId("input-title"), "Algo");
    await harness.user.click(screen.getByTestId("new-review"));
    expect(screen.getByRole("dialog")).not.toHaveTextContent("sin exportar");
    await harness.user.keyboard("{Escape}");
    expect(screen.getByTestId("input-title")).toHaveValue("Algo");
    await harness.user.click(screen.getByTestId("new-review"));
    await harness.user.click(screen.getByTestId("new-review-confirm"));
    await waitFor(() => expect(screen.getByTestId("input-title")).toHaveValue(""));
  });

  it("W-24: starting a new review while waiting cancels the pending call", async () => {
    const harness = renderApp({ scenario: "hang" });
    await harness.user.click(screen.getByTestId("input-options-toggle"));
    await harness.user.click(screen.getByTestId("load-example-no-criteria"));
    await harness.user.click(screen.getByTestId("submit-review"));
    expect(screen.getByTestId("screen-processing")).toBeInTheDocument();
    await harness.user.click(screen.getByTestId("new-review"));
    await harness.user.click(screen.getByTestId("new-review-confirm"));
    expect(screen.getByTestId("screen-input")).toBeInTheDocument();
    expect(harness.clock.pendingTimers()).toBe(0);
  });
});
