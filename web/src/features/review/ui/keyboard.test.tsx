import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp, tabTo } from "../../../test/renderApp";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("keyboard-only flow (AC-W12, W-25)", () => {
  it("AC-W12: completes input, submit, review, answering a question, bulk approval and export using only the keyboard", async () => {
    const blobs: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
      blobs.push(blob as Blob);
      return "blob:keyboard";
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    const harness = renderApp();
    const { user } = harness;

    // The skip link is the first stop.
    await user.tab();
    expect(screen.getByTestId("skip-to-main")).toHaveFocus();

    // Input: type the title and the story by keyboard, add a criterion by keyboard.
    await tabTo(user, "input-title");
    await user.keyboard("Descuentos con teclado");
    await tabTo(user, "input-story");
    await user.keyboard("Como cliente quiero descuentos para pagar menos.");
    await tabTo(user, "add-criterion");
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("criterion-1-text")).toHaveFocus();
    await user.keyboard("Los miembros oro reciben el 15 por ciento.");

    // The examples and import are collapsed, and the disclosure is reachable by keyboard.
    await tabTo(user, "input-options-toggle");
    expect(screen.getByTestId("input-options-toggle")).toHaveAttribute("aria-expanded", "false");

    await tabTo(user, "submit-review");
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("screen-processing")).toBeInTheDocument();
    await harness.advance(3000);
    expect(screen.getByTestId("screen-result")).toBeInTheDocument();

    // Problems: expand a row and discard another problem with Space (a problem is rejected, never approved: CH-50).
    await tabTo(user, "finding-f-001-toggle");
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("finding-f-001-toggle")).toHaveAttribute("aria-expanded", "true");
    await tabTo(user, "finding-f-003-reject");
    await user.keyboard(" ");
    expect(screen.queryByTestId("finding-f-003")).not.toBeInTheDocument();
    expect(screen.getByTestId("review-progress")).toHaveTextContent("1 de 5 revisados");

    // Questions: arrow to the tab, answer a question by typing.
    await tabTo(user, "tab-problems");
    await user.keyboard("{ArrowRight}");
    expect(screen.getByTestId("tab-questions")).toHaveAttribute("aria-selected", "true");
    await tabTo(user, "question-q-001-answer");
    await user.keyboard("No hay monto mínimo.");
    expect(screen.getByTestId("question-q-001-status")).toHaveTextContent("Respondida");

    // Casos de prueba is locked: it explains itself and offers provisional cases. Ask for them by keyboard.
    await tabTo(user, "tab-questions");
    await user.keyboard("{ArrowRight}");
    expect(screen.getByTestId("tab-test-cases")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("test-cases-locked-notice")).toHaveTextContent("Se generan cuando la historia esté cerrada");
    await tabTo(user, "generate-provisional");
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("provisional-cancel")).toHaveFocus();
    await user.keyboard("{Tab}{Enter}");
    expect(screen.getByTestId("screen-processing")).toBeInTheDocument();
    await harness.advance(3000);
    expect(screen.getByTestId("tab-test-cases")).toHaveAttribute("aria-selected", "true");

    // Test cases: select several with the keyboard and confirm the dialog.
    await tabTo(user, "test-cases-select-mode");
    await user.keyboard(" ");
    await tabTo(user, "test-case-tc-001-select");
    await user.keyboard(" ");
    await tabTo(user, "test-cases-bulk-approve");
    await user.keyboard("{Enter}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.keyboard("{Tab}{Enter}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByTestId("test-case-tc-001-status")).toHaveTextContent("Aprobado");

    // Export: the dialog opens with the name field focused.
    await tabTo(user, "open-export");
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("export-reviewer-name")).toHaveFocus();
    await user.keyboard("Revisora");
    // With an approved case the approved-only scope is on by default; this test checks the whole review, so turn it off.
    await tabTo(user, "export-approved-only");
    expect(screen.getByTestId("export-approved-only")).toBeChecked();
    await user.keyboard(" ");
    expect(screen.getByTestId("export-approved-only")).not.toBeChecked();
    await tabTo(user, "export-markdown");
    await user.keyboard("{Enter}");

    expect(blobs).toHaveLength(1);
    const markdown = await blobs[0]!.text();
    expect(markdown).toContain("Revisora");
    expect(markdown).toContain("Aprobado");
    expect(markdown).toContain("Descartado");
    expect(markdown).toContain("No hay monto mínimo.");
    expect(screen.getByTestId("export-status")).toHaveTextContent(".md");

    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("export-dialog")).not.toBeInTheDocument();
    expect(screen.getByTestId("open-export")).toHaveFocus();
  });
});
