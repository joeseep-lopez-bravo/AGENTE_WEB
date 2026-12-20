import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CompletedResponse, ReviewRequest } from "@contract";
import { createReviewState, type ReviewService } from "../../../features/review";
import { RESPONSE_FIXTURES, SCENARIO_REQUESTS } from "../../../fixtures";
import {
  type AppHarness,
  expandRow,
  generateProvisionalCases,
  openInputOptions,
  openTab,
  renderApp,
  runToCases,
  runToResult,
  submitExample,
} from "../../../test/renderApp";
import { serviceOf } from "../../../test/services";

async function loadRequestFile(harness: AppHarness, request: ReviewRequest) {
  await openInputOptions(harness.user);
  await harness.user.upload(
    screen.getByTestId("import-request-file"),
    new File([JSON.stringify(request)], "request.json", { type: "application/json" }),
  );
  await waitFor(() => expect(screen.getByTestId("import-status")).toHaveTextContent("importada"));
}

async function resultForQuoteVariants(request: ReviewRequest = SCENARIO_REQUESTS.loginQuoteVariants) {
  const harness = renderApp({ scenario: "completed-unknown-expected" });
  await loadRequestFile(harness, request);
  await harness.user.click(screen.getByTestId("submit-review"));
  await harness.advance(3000);
  expect(screen.getByTestId("screen-result")).toBeInTheDocument();
  return harness;
}

/** The quote-variants result with its provisional cases generated, for the screens that read test cases. */
async function casesForQuoteVariants() {
  const harness = await resultForQuoteVariants();
  await generateProvisionalCases(harness);
  return harness;
}

const status = (id: string) => screen.getByTestId(id).textContent;
const rowIds = (pattern: RegExp) => screen.getAllByTestId(pattern).map((row) => row.getAttribute("data-test-id"));

describe("results: header (W-09)", () => {
  it("W-09 / CH-25: leads with a plain verdict and counts problems and questions; the case counts appear only with cases", async () => {
    const harness = renderApp();
    await runToResult(harness);

    expect(screen.getByTestId("result-heading")).toHaveFocus();
    expect(screen.getByTestId("verdict")).toHaveTextContent("Necesita ajustes antes de probar");
    expect(screen.getByTestId("verdict-explanation")).toHaveTextContent("ambigüedades");
    expect(screen.getByTestId("proposal-label")).toHaveTextContent("Propuesta pendiente de revisión humana");
    expect(screen.getByTestId("count-problems")).toHaveTextContent("5 Problemas");
    expect(screen.getByTestId("count-questions")).toHaveTextContent("8 Preguntas");
    // Without cases, "criteria without a test" would be every criterion: it is not shown.
    expect(screen.queryByTestId("count-test-cases")).not.toBeInTheDocument();
    expect(screen.queryByTestId("count-criteria-without-test")).not.toBeInTheDocument();
    expect(screen.getByTestId("live-region")).toHaveTextContent(
      "Revisión completada: Necesita ajustes antes de probar. 5 problemas, 8 preguntas.",
    );

    await generateProvisionalCases(harness);
    expect(screen.getByTestId("count-test-cases")).toHaveTextContent("17 Casos de prueba");
    expect(screen.getByTestId("count-criteria-without-test")).toHaveTextContent("0 Criterios sin prueba");
  });

  it("W-09: offers two primary actions and keeps model, attempts and tokens collapsed under technical details", async () => {
    const harness = renderApp();
    await runToResult(harness);
    const { user } = harness;

    expect(screen.getByTestId("copy-pending-questions")).toHaveTextContent("Copiar preguntas pendientes");
    expect(screen.getByTestId("open-export")).toHaveTextContent("Exportar");

    const toggle = screen.getByTestId("technical-details-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("meta")).not.toBeInTheDocument();
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("meta")).toHaveTextContent("Modelo que respondió: gpt-6.1-terra");
    expect(screen.getByTestId("meta")).toHaveTextContent("Intentos: 1");
    expect(screen.getByTestId("meta")).toHaveTextContent("Tokens: 8118");
    expect(screen.getByTestId("meta")).toHaveTextContent("Versión del contrato");
  });

  it("W-09: has no giant summary block and none of the old jargon", async () => {
    const harness = renderApp();
    await runToResult(harness);
    expect(screen.queryByTestId("summary")).not.toBeInTheDocument();
    expect(screen.queryByTestId("section-nav")).not.toBeInTheDocument();
    expect(screen.queryByTestId("section-gaps")).not.toBeInTheDocument();
    for (const jargon of [/Trazabilidad/, /Brechas de cobertura/, /Dejar pendiente/, /Hallazgos/]) {
      expect(screen.queryByText(jargon)).not.toBeInTheDocument();
    }
  });

  it("W-09: shows a not-testable verdict and says there are no test cases", async () => {
    const harness = renderApp({ scenario: "not-testable" });
    await runToCases(harness, "no-criteria");
    expect(screen.getByTestId("verdict")).toHaveTextContent("No se puede probar todavía");
    expect(screen.getByTestId("proposal-label")).toBeInTheDocument();
    await openTab(harness.user, "test-cases");
    expect(screen.getByTestId("test-cases-empty")).toBeInTheDocument();
  });
});

describe("results: problems view (W-10)", () => {
  it("W-10: lists compact rows with the blocking problem first, each with source, statement, severity and state", async () => {
    await resultForQuoteVariants();
    expect(rowIds(/^finding-f-\d{3}$/)).toEqual(["finding-f-004", "finding-f-001", "finding-f-002", "finding-f-003"]);

    const first = screen.getByTestId("finding-f-004");
    expect(within(first).getByTestId("finding-f-004-source")).toHaveTextContent("AC-2");
    expect(within(first).getByTestId("finding-f-004-severity")).toHaveTextContent("Bloqueante");
    expect(within(first).getByTestId("finding-f-004-status")).toHaveTextContent("Pendiente");
    expect(within(first).getByTestId("finding-f-004-statement").textContent?.length).toBeGreaterThan(10);

    // Collapsed: quote and question are not rendered yet.
    expect(screen.getByTestId("finding-f-001-toggle")).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("finding-f-001-quote")).not.toBeInTheDocument();
  });

  it("W-10: expanding a row shows the verbatim quote, the full explanation and its question", async () => {
    const harness = await resultForQuoteVariants();
    const { user } = harness;
    await expandRow(user, "finding-f-001");

    const toggle = screen.getByTestId("finding-f-001-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle.getAttribute("aria-controls")).toBeTruthy();
    expect(screen.getByTestId("finding-f-001-quote")).toHaveTextContent("EL SISTEMA DEBE RESPONDER RÁPIDO AL INICIAR SESIÓN.");
    expect(screen.getByTestId("finding-f-001-explanation").textContent?.length).toBeGreaterThan(20);
    expect(screen.getByTestId("finding-f-001-question-text").textContent?.length).toBeGreaterThan(10);
    expect(screen.getByTestId("finding-f-001-question-status")).toHaveTextContent("Pendiente");
    expect(screen.getByTestId("finding-f-001-go-to-question")).toHaveTextContent("Ir a la pregunta Q-F-001");

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("finding-f-001-quote")).not.toBeInTheDocument();
  });

  it("W-10: filters by severity, category and state stay available but collapsed", async () => {
    const harness = await resultForQuoteVariants();
    const { user } = harness;
    expect(screen.getByTestId("finding-filters-toggle")).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("finding-filter-severity")).not.toBeInTheDocument();
    await user.click(screen.getByTestId("finding-filters-toggle"));

    await user.selectOptions(screen.getByTestId("finding-filter-severity"), "blocker");
    expect(screen.getByTestId("findings-visible-count")).toHaveTextContent("Mostrando 1 de 4");
    expect(screen.getByTestId("finding-f-004")).toBeInTheDocument();
    expect(screen.queryByTestId("finding-f-001")).not.toBeInTheDocument();

    await user.selectOptions(screen.getByTestId("finding-filter-severity"), "all");
    await user.selectOptions(screen.getByTestId("finding-filter-category"), "ambiguity");
    expect(screen.getByTestId("findings-visible-count")).toHaveTextContent("Mostrando 2 de 4");

    // A problem is discarded, not approved (CH-50): it leaves the list, and the state filter keeps the pending ones.
    await user.click(screen.getByTestId("finding-f-002-reject"));
    expect(screen.queryByTestId("finding-f-002")).not.toBeInTheDocument();
    await user.selectOptions(screen.getByTestId("finding-filter-state"), "pending");
    expect(screen.getByTestId("findings-visible-count")).toHaveTextContent("Mostrando 1 de 3");
  });
});

describe("results: source traceability (AC-W6)", () => {
  it("AC-W6: expanding a finding highlights its quote in the submitted text, tolerating case, whitespace and quotes", async () => {
    const harness = await resultForQuoteVariants();
    const { user } = harness;

    await expandRow(user, "finding-f-001");
    expect(screen.getByTestId("finding-f-001-quote-highlight").textContent).toBe(
      "El sistema debe responder rápido al iniciar sesión.",
    );
    expect(screen.getByTestId("finding-f-001-excerpt")).toHaveTextContent("Texto de AC-1, con la cita marcada");

    await user.click(screen.getByTestId("finding-f-001-submitted-toggle"));
    expect(screen.getByTestId("finding-f-001-text-highlight").textContent).toBe(
      "El sistema debe responder rápido al iniciar sesión.",
    );
    expect(screen.getByTestId("finding-f-001-source-ac-1")).toContainElement(screen.getByTestId("finding-f-001-text-highlight"));
    // The full text includes the other sources, unmarked.
    expect(screen.getByTestId("finding-f-001-source-story")).toBeInTheDocument();

    await expandRow(user, "finding-f-002");
    expect(screen.getByTestId("finding-f-002-quote-highlight").textContent).toBe("Tras varios intentos fallidos\nla cuenta   se bloquea.");
    await expandRow(user, "finding-f-003");
    expect(screen.getByTestId("finding-f-003-quote-highlight").textContent).toBe(
      'La sesión expira después de "30 minutos" de inactividad.',
    );
  });

  it("AC-W6: says in words when the quote cannot be found and highlights nothing", async () => {
    const harness = await resultForQuoteVariants();
    const { user } = harness;
    await expandRow(user, "finding-f-004");
    await user.click(screen.getByTestId("finding-f-004-submitted-toggle"));

    expect(screen.queryByTestId("finding-f-004-quote-highlight")).not.toBeInTheDocument();
    expect(screen.queryByTestId("finding-f-004-text-highlight")).not.toBeInTheDocument();
    expect(screen.getByTestId("finding-f-004-quote-missing")).toHaveTextContent("No se pudo ubicar la cita de F-004");
    // The submitted text is still there, so the person knows where to look.
    expect(screen.getByTestId("finding-f-004-source-ac-2")).toBeInTheDocument();
  });

  it("AC-W6: renders the submitted text as text, never as HTML", async () => {
    const request: ReviewRequest = {
      ...SCENARIO_REQUESTS.loginQuoteVariants,
      story: 'Como usuario quiero <img src=x onerror="alert(1)"> iniciar sesión.',
    };
    const harness = await resultForQuoteVariants(request);
    await expandRow(harness.user, "finding-f-001");
    await harness.user.click(screen.getByTestId("finding-f-001-submitted-toggle"));
    expect(screen.getByTestId("finding-f-001-source-story")).toHaveTextContent("<img src=x");
    expect(screen.getByTestId("app-main").querySelector("img")).toBeNull();
  });
});

describe("results: review decisions (W-16, AC-W7)", () => {
  it("AC-W7: everything starts pending and labelled as a proposal; approving and rejecting only updates the progress line and that item", async () => {
    const harness = renderApp();
    await runToCases(harness);
    const { user } = harness;

    expect(screen.getByTestId("proposal-label")).toBeInTheDocument();
    expect(screen.getByTestId("review-progress")).toHaveTextContent("0 de 22 revisados");
    for (const id of ["f-001", "f-002", "f-003", "f-004", "f-005"]) {
      expect(status(`finding-${id}-status`)).toBe("Estado: Pendiente");
    }

    await user.click(screen.getByTestId("finding-f-001-reject"));
    await openTab(user, "test-cases");
    await user.click(screen.getByTestId("test-case-tc-003-reject"));

    // A discarded problem leaves its list (CH-52): it is not shown as "Rechazado" in the row any more.
    expect(screen.queryByTestId("finding-f-001-status")).not.toBeInTheDocument();
    expect(status("test-case-tc-003-status")).toBe("Estado: Rechazado");
    expect(status("finding-f-002-status")).toBe("Estado: Pendiente");
    expect(status("test-case-tc-004-status")).toBe("Estado: Pendiente");
    expect(screen.getByTestId("review-progress")).toHaveTextContent("2 de 22 revisados");
    // Nothing else moved: no answers, still a proposal. The discarded problem and its question leave the counters.
    expect(screen.getByTestId("count-problems")).toHaveTextContent("4 Problemas");
    expect(screen.getByTestId("count-questions")).toHaveTextContent("7 Preguntas");
    expect(screen.getByTestId("proposal-label")).toBeInTheDocument();
    expect(screen.getByTestId("live-region")).toHaveTextContent("TC-003: Rechazado. 2 de 22 revisados.");
  });

  it("W-16: approve and reject are one click each, show their state in text and aria-pressed, and Undo returns to pending (test cases; a problem is only discarded, CH-50)", async () => {
    const harness = renderApp();
    await runToCases(harness);
    const { user } = harness;
    await openTab(user, "test-cases");
    const approve = screen.getByTestId("test-case-tc-001-approve");
    const reject = screen.getByTestId("test-case-tc-001-reject");

    expect(approve).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("test-case-tc-001-undo")).not.toBeInTheDocument();

    await user.click(approve);
    expect(approve).toHaveAttribute("aria-pressed", "true");
    expect(reject).toHaveAttribute("aria-pressed", "false");
    expect(status("test-case-tc-001-status")).toBe("Estado: Aprobado");

    await user.click(reject);
    expect(status("test-case-tc-001-status")).toBe("Estado: Rechazado");
    expect(approve).toHaveAttribute("aria-pressed", "false");

    await user.click(screen.getByTestId("test-case-tc-001-undo"));
    expect(status("test-case-tc-001-status")).toBe("Estado: Pendiente");
    expect(screen.queryByTestId("test-case-tc-001-undo")).not.toBeInTheDocument();
    expect(screen.getByTestId("review-progress")).toHaveTextContent("0 de 22 revisados");
  });

  it("W-16: the comment box opens on demand and the comment is kept, flagged and editable", async () => {
    const harness = renderApp();
    await runToCases(harness);
    const { user } = harness;
    await openTab(user, "test-cases");

    expect(screen.queryByTestId("test-case-tc-002-comment")).not.toBeInTheDocument();
    const toggle = screen.getByTestId("test-case-tc-002-comment-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    const box = screen.getByTestId("test-case-tc-002-comment");
    expect(box).toHaveFocus();
    await user.type(box, "Revisar con negocio");
    expect(box).toHaveValue("Revisar con negocio");

    await user.click(toggle);
    expect(screen.queryByTestId("test-case-tc-002-comment")).not.toBeInTheDocument();
    expect(screen.getByTestId("test-case-tc-002-has-comment")).toHaveTextContent("Con comentario");
    expect(screen.getByTestId("test-case-tc-001-comment-toggle")).toHaveTextContent("Comentar");
    expect(toggle).toHaveTextContent("Ver comentario");

    await user.click(toggle);
    expect(screen.getByTestId("test-case-tc-002-comment")).toHaveValue("Revisar con negocio");
    await user.type(screen.getByTestId("test-case-tc-002-comment"), " hoy");
    expect(screen.getByTestId("test-case-tc-002-comment")).toHaveValue("Revisar con negocio hoy");
  });
});

describe("results: select several (W-17, AC-W8)", () => {
  it("AC-W8: the mode is off when the result appears: no checkboxes and no bulk toolbar", async () => {
    const harness = renderApp();
    await runToCases(harness);
    expect(screen.getByTestId("findings-select-mode")).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("findings-bulk")).not.toBeInTheDocument();
    expect(screen.queryByTestId("finding-f-001-select")).not.toBeInTheDocument();
    await openTab(harness.user, "test-cases");
    expect(screen.getByTestId("test-cases-select-mode")).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("test-case-tc-001-select")).not.toBeInTheDocument();
  });

  it("AC-W8: a bulk action asks for confirmation with the count and changes only the selection", async () => {
    const harness = renderApp();
    await runToCases(harness);
    const { user } = harness;

    await user.click(screen.getByTestId("findings-select-mode"));
    await user.click(screen.getByTestId("finding-f-001-select"));
    await user.click(screen.getByTestId("finding-f-003-select"));
    expect(screen.getByTestId("findings-selected-count")).toHaveTextContent("2 seleccionados de 5 visibles");

    await user.click(screen.getByTestId("findings-bulk-reject"));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("2 problemas");
    expect(dialog).toHaveTextContent("descartarán");
    expect(status("finding-f-001-status")).toBe("Estado: Pendiente");

    await user.click(screen.getByTestId("findings-bulk-confirm-confirm"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // The discarded problems leave the list (CH-52); the others do not change.
    expect(screen.queryByTestId("finding-f-001")).not.toBeInTheDocument();
    expect(screen.queryByTestId("finding-f-003")).not.toBeInTheDocument();
    expect(status("finding-f-002-status")).toBe("Estado: Pendiente");
    expect(status("finding-f-004-status")).toBe("Estado: Pendiente");
    expect(screen.getByTestId("findings-selected-count")).toHaveTextContent("0 seleccionados");
    expect(screen.getByTestId("review-progress")).toHaveTextContent("2 de 22 revisados");
  });

  it("AC-W8: leaving the mode clears the selection and hides the checkboxes and the toolbar", async () => {
    const harness = renderApp();
    await runToCases(harness);
    const { user } = harness;
    await user.click(screen.getByTestId("findings-select-mode"));
    await user.click(screen.getByTestId("finding-f-001-select"));
    expect(screen.getByTestId("findings-selected-count")).toHaveTextContent("1 seleccionado");

    await user.click(screen.getByTestId("findings-select-mode"));
    expect(screen.queryByTestId("findings-bulk")).not.toBeInTheDocument();
    expect(screen.queryByTestId("finding-f-001-select")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("findings-select-mode"));
    expect(screen.getByTestId("findings-selected-count")).toHaveTextContent("0 seleccionados");
  });

  it("AC-W8: an empty selection does nothing: no dialog, no change, and the buttons explain why", async () => {
    const harness = renderApp();
    await runToCases(harness);
    await harness.user.click(screen.getByTestId("findings-select-mode"));
    // CH-50: a problem has no approval, neither one by one nor in bulk; the only bulk action is to discard.
    expect(screen.queryByTestId("findings-bulk-approve")).not.toBeInTheDocument();
    expect(screen.queryByTestId("findings-bulk-pending")).not.toBeInTheDocument();
    for (const id of ["findings-bulk-reject"]) {
      const button = screen.getByTestId(id);
      expect(button).toHaveAttribute("aria-disabled", "true");
      await harness.user.click(button);
    }
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByTestId("findings-bulk-hint")).toHaveTextContent("Marque con su casilla uno o más problemas");
    expect(screen.getByTestId("review-progress")).toHaveTextContent("0 de 22 revisados");
  });

  it("W-17: Select visible respects the filters; the dialog is cancelled with Escape and focus returns", async () => {
    const harness = renderApp();
    await runToCases(harness);
    const { user } = harness;
    await openTab(user, "test-cases");

    await user.click(screen.getByTestId("test-case-filters-toggle"));
    await user.selectOptions(screen.getByTestId("test-case-filter-priority"), "high");
    const visible = Number(
      /Mostrando (\d+) de 17/.exec(screen.getByTestId("test-cases-visible-count").textContent ?? "")?.[1],
    );
    expect(visible).toBeGreaterThan(0);
    expect(visible).toBeLessThan(17);

    await user.click(screen.getByTestId("test-cases-select-mode"));
    await user.click(screen.getByTestId("test-cases-select-visible"));
    expect(screen.getByTestId("test-cases-selected-count")).toHaveTextContent(`${visible} seleccionados de ${visible} visibles`);

    const reject = screen.getByTestId("test-cases-bulk-reject");
    await user.click(reject);
    expect(screen.getByRole("dialog")).toHaveTextContent(`${visible} casos de prueba`);
    expect(screen.getByTestId("test-cases-bulk-confirm-cancel")).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(reject).toHaveFocus();
    expect(screen.getByTestId("review-progress")).toHaveTextContent("0 de 22 revisados");

    await user.click(reject);
    await user.click(screen.getByTestId("test-cases-bulk-confirm-confirm"));
    expect(screen.getByTestId("review-progress")).toHaveTextContent(`${visible} de 22 revisados`);
  });

  it("W-17: the confirmation dialog traps Tab and Shift+Tab inside", async () => {
    const harness = renderApp();
    await runToCases(harness);
    const { user } = harness;
    await user.click(screen.getByTestId("findings-select-mode"));
    await user.click(screen.getByTestId("finding-f-001-select"));
    await user.click(screen.getByTestId("findings-bulk-reject"));

    const cancel = screen.getByTestId("findings-bulk-confirm-cancel");
    const confirm = screen.getByTestId("findings-bulk-confirm-confirm");
    expect(cancel).toHaveFocus();
    await user.tab();
    expect(confirm).toHaveFocus();
    await user.tab();
    expect(cancel).toHaveFocus();
    await user.tab({ shift: true });
    expect(confirm).toHaveFocus();
  });
});

describe("results: test cases view (W-12, W-22, W-18)", () => {
  it("W-12: a compact row shows id, title, type, priority, technique and state, and expands to every field", async () => {
    const harness = renderApp({ scenario: "completed-es" });
    await runToCases(harness, "login-ambiguous");
    const { user } = harness;
    await openTab(user, "test-cases");

    const row = screen.getByTestId("test-case-tc-001");
    expect(row).toHaveTextContent("TC-001");
    expect(screen.getByTestId("test-case-tc-001-title").textContent?.length).toBeGreaterThan(5);
    for (const field of ["type", "priority", "technique", "status"]) {
      expect(within(row).getByTestId(`test-case-tc-001-${field}`)).toBeInTheDocument();
    }
    expect(within(row).queryByText("Justificación de la técnica")).not.toBeInTheDocument();

    await expandRow(user, "test-case-tc-001");
    for (const label of [
      "Origen",
      "Técnica",
      "Justificación de la técnica",
      "Precondiciones",
      "Datos de prueba",
      "Pasos",
      "Resultado esperado",
      "Supuestos en los que se apoya",
    ]) {
      expect(within(row).getByText(label)).toBeInTheDocument();
    }
    const assumptions = screen.getByTestId("test-case-tc-001-assumptions");
    expect(assumptions).toHaveTextContent("A-001:");
    expect(assumptions).toHaveTextContent("A-002:");
    expect(assumptions).not.toHaveTextContent("supuesto no encontrado");
  });

  it("W-12: an unknown expected result is explicit and comes with its missing information", async () => {
    const harness = await casesForQuoteVariants();
    await openTab(harness.user, "test-cases");
    await expandRow(harness.user, "test-case-tc-002");
    const row = screen.getByTestId("test-case-tc-002");
    expect(within(row).getByTestId("test-case-tc-002-expected-unknown")).toHaveTextContent("Resultado esperado desconocido");
    expect(within(row).getByTestId("test-case-tc-002-missing-information")).toHaveTextContent(
      "No se define si la sesión ya está expirada",
    );
    await expandRow(harness.user, "test-case-tc-001");
    expect(within(screen.getByTestId("test-case-tc-001")).queryByTestId("test-case-tc-001-expected-unknown")).toBeNull();
  });

  it("W-22: copies a single test case to the clipboard from the expanded row", async () => {
    const harness = renderApp();
    await runToCases(harness);
    await openTab(harness.user, "test-cases");
    await expandRow(harness.user, "test-case-tc-001");
    await harness.user.click(screen.getByTestId("test-case-tc-001-copy"));
    await waitFor(() => expect(screen.getByTestId("test-case-tc-001-copy-status")).toHaveTextContent("copiado"));
    const text = await navigator.clipboard.readText();
    expect(text).toContain("TC-001:");
    expect(text).toContain("Pasos:");
    expect(text).not.toContain("TC-002");
  });

  it("W-22: shows a graceful message when the clipboard is unavailable", async () => {
    const harness = renderApp();
    await runToCases(harness);
    await openTab(harness.user, "test-cases");
    await expandRow(harness.user, "test-case-tc-001");
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    await harness.user.click(screen.getByTestId("test-case-tc-001-copy"));
    await waitFor(() =>
      expect(screen.getByTestId("test-case-tc-001-copy-status")).toHaveTextContent("No se pudo copiar automáticamente"),
    );
  });

  it("W-18: edits a test case, marks it as edited, keeps the original available and can restore it", async () => {
    const harness = renderApp();
    await runToCases(harness);
    const { user } = harness;
    await openTab(user, "test-cases");
    const original = screen.getByTestId("test-case-tc-001-title").textContent ?? "";

    await expandRow(user, "test-case-tc-001");
    await user.click(screen.getByTestId("test-case-tc-001-edit"));
    const title = screen.getByTestId("test-case-tc-001-edit-title");
    await user.clear(title);
    await user.type(title, "Titulo editado por la persona");
    await user.click(screen.getByTestId("test-case-tc-001-edit-save"));

    expect(screen.getByTestId("test-case-tc-001-title")).toHaveTextContent("Titulo editado por la persona");
    expect(screen.getByTestId("test-case-tc-001-edited")).toHaveTextContent("Editado");
    expect(screen.queryByTestId("test-case-tc-002-edited")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("test-case-tc-001-toggle-original"));
    expect(screen.getByTestId("test-case-tc-001-original")).toBeInTheDocument();

    await user.click(screen.getByTestId("test-case-tc-001-revert"));
    expect(screen.getByTestId("test-case-tc-001-title").textContent).toBe(original);
    expect(screen.queryByTestId("test-case-tc-001-edited")).not.toBeInTheDocument();
  });

  it("W-18: rejects an invalid edit (no steps) with an inline error and keeps the case unchanged", async () => {
    const harness = renderApp();
    await runToCases(harness);
    const { user } = harness;
    await openTab(user, "test-cases");
    await expandRow(user, "test-case-tc-001");
    await user.click(screen.getByTestId("test-case-tc-001-edit"));
    await user.clear(screen.getByTestId("test-case-tc-001-edit-steps"));
    await user.click(screen.getByTestId("test-case-tc-001-edit-save"));
    expect(screen.getByTestId("test-case-tc-001-edit-error")).toBeInTheDocument();
    expect(screen.queryByTestId("test-case-tc-001-edited")).not.toBeInTheDocument();
  });
});

describe("results: coverage view (W-13)", () => {
  it("W-13: one table with each criterion, its cases and its gap; a criterion with neither is flagged in words and counted in the header", async () => {
    const harness = await casesForQuoteVariants();
    const { user } = harness;

    expect(screen.getByTestId("count-criteria-without-test")).toHaveTextContent("2 Criterios sin prueba");
    expect(screen.getByTestId("tab-coverage")).toHaveTextContent("Cobertura 2 sin prueba");

    await openTab(user, "coverage");
    const table = screen.getByTestId("coverage-table");
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Criterio",
      "Casos de prueba",
      "Brecha declarada",
      "Estado",
    ]);
    expect(screen.getByTestId("coverage-status-ac-1")).toHaveTextContent("Sin prueba");
    expect(screen.getByTestId("coverage-reason-ac-1")).toHaveTextContent("ni una brecha explicada");
    expect(screen.getByTestId("coverage-row-ac-1")).toHaveClass("row-flagged");
    expect(screen.getByTestId("coverage-status-ac-4")).toHaveTextContent("brecha declarada");
    expect(screen.getByTestId("coverage-row-ac-4")).toHaveTextContent("Ninguno");
    expect(screen.getByTestId("coverage-status-ac-2")).toHaveTextContent("Con pruebas");
    expect(screen.getByTestId("coverage-row-ac-2")).toHaveTextContent("TC-001");
    expect(screen.getByTestId("coverage-summary")).toHaveTextContent("2 criterios no tienen casos de prueba");
  });

  it("W-13: gaps live only in the coverage table: there is no separate gaps section", async () => {
    await casesForQuoteVariants();
    expect(screen.queryByTestId("section-gaps")).not.toBeInTheDocument();
    expect(screen.queryByTestId("uncovered-warning")).not.toBeInTheDocument();
    expect(screen.queryByTestId("coverage-gap-1")).not.toBeInTheDocument();
    expect(screen.getAllByText(/Brecha declarada/)).toHaveLength(1);
  });

  it("W-13: a response with full coverage says so and flags nothing", async () => {
    const harness = renderApp();
    await runToCases(harness);
    await openTab(harness.user, "coverage");
    expect(screen.getByTestId("coverage-summary")).toHaveTextContent("Todos los criterios tienen casos de prueba");
    expect(screen.getByTestId("tab-coverage")).not.toHaveTextContent("sin prueba");
  });
});

describe("results: performance (W-26)", () => {
  it("W-26: renders a response with 24 test cases in under one second (loose bound for jsdom)", async () => {
    const rich = RESPONSE_FIXTURES.completedRich as CompletedResponse;
    const testCases = Array.from({ length: 24 }, (_, index) => ({
      ...rich.testCases[index % rich.testCases.length]!,
      id: `TC-${String(index + 1).padStart(3, "0")}`,
    }));
    const body = { ...rich, testCases };
    expect(Object.keys(createReviewState(body as CompletedResponse).testCases)).toHaveLength(24);

    let resolve: (value: unknown) => void = () => undefined;
    const review = vi.fn<ReviewService["review"]>(
      () =>
        new Promise<unknown>((done) => {
          resolve = done;
        }),
    );
    const harness = renderApp({ service: serviceOf(review) });
    await submitExample(harness);

    const started = performance.now();
    await act(async () => {
      resolve(body);
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("screen-result")).toBeInTheDocument());
    const elapsed = performance.now() - started;

    expect(screen.getAllByTestId(/^test-case-tc-\d{3}$/)).toHaveLength(24);
    expect(elapsed).toBeLessThan(1000);
  });
});
