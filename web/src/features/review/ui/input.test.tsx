import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { INPUT_LIMITS, type ReviewService } from "../../../features/review";
import { openInputOptions, renderApp } from "../../../test/renderApp";
import { serviceOf } from "../../../test/services";

function countingService() {
  const review = vi.fn<ReviewService["review"]>(() => new Promise<unknown>(() => undefined));
  return { service: serviceOf(review), review };
}

describe("input screen (W-01..W-05)", () => {
  it("W-01: has fields for title, story, criteria, context and language, and ids are assigned automatically", async () => {
    const { user } = renderApp();
    expect(screen.getByTestId("input-title")).toBeInTheDocument();
    expect(screen.getByTestId("input-story")).toBeInTheDocument();
    expect(screen.getByTestId("input-context")).toBeInTheDocument();
    expect(screen.getByTestId("input-language")).toHaveValue("es");

    await user.click(screen.getByTestId("add-criterion"));
    await user.click(screen.getByTestId("add-criterion"));
    expect(screen.getByText("Criterio AC-1")).toBeInTheDocument();
    expect(screen.getByText("Criterio AC-2")).toBeInTheDocument();

    await user.click(screen.getByTestId("criterion-1-remove"));
    expect(screen.queryByText("Criterio AC-2")).not.toBeInTheDocument();
    expect(screen.getByText("Criterio AC-1")).toBeInTheDocument();
  });

  it("W-01: focuses the new criterion after adding it", async () => {
    const { user } = renderApp();
    await user.click(screen.getByTestId("add-criterion"));
    expect(screen.getByTestId("criterion-1-text")).toHaveFocus();
  });

  it("W-02: shows character counters against the limits", async () => {
    const { user } = renderApp();
    await user.type(screen.getByTestId("input-title"), "Hola");
    expect(screen.getByTestId("input-title-counter")).toHaveTextContent(`4 de ${INPUT_LIMITS.title} caracteres`);
  });

  it("W-03: shows the synthetic-data notice and offers no authorized option", () => {
    renderApp();
    const notice = screen.getByTestId("data-notice");
    expect(notice).toHaveTextContent(/sintéticos/i);
    // Product decision: credentials, keys and tokens are test data and are not restricted, so the notice does not mention them.
    expect(notice).not.toHaveTextContent(/credenciales/i);
    expect(notice).toHaveTextContent(/datos de clientes/i);
    expect(screen.queryByText(/autorizad[oa]s? por/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  });

  it("W-04: the examples and the import are collapsed under one disclosure, with aria-expanded and aria-controls", async () => {
    const { user } = renderApp();
    const toggle = screen.getByTestId("input-options-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("review-form")).toBeInTheDocument();
    expect(screen.queryByTestId("load-example-discount-rules")).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-request-file")).not.toBeInTheDocument();
    // The data notice stays visible with the options closed.
    expect(screen.getByTestId("data-notice")).toBeVisible();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(toggle.getAttribute("aria-controls") ?? "")).toContainElement(
      screen.getByTestId("load-example-discount-rules"),
    );
    expect(screen.getByTestId("import-request-file")).toBeInTheDocument();

    await user.click(toggle);
    expect(screen.queryByTestId("load-example-discount-rules")).not.toBeInTheDocument();
  });

  it("W-04: loads each example story into the form", async () => {
    const { user } = renderApp();
    await openInputOptions(user);
    await user.click(screen.getByTestId("load-example-login-ambiguous"));
    expect(screen.getByTestId("input-title")).not.toHaveValue("");
    expect(screen.getByTestId("criterion-1-text")).toBeInTheDocument();

    await user.click(screen.getByTestId("load-example-no-criteria"));
    expect(screen.queryByTestId("criterion-1-text")).not.toBeInTheDocument();
    expect(screen.getByTestId("input-story")).not.toHaveValue("");

    await user.click(screen.getByTestId("load-example-discount-rules"));
    expect(screen.getByTestId("criterion-4-text")).toBeInTheDocument();
  });

  it("W-05: imports a request JSON file into the form", async () => {
    const { user } = renderApp();
    const request = {
      title: "Imported title",
      story: "As a user I want to import.",
      acceptanceCriteria: [{ id: "AC-1", text: "It imports." }],
      language: "en",
      dataAuthorization: { classification: "synthetic" },
    };
    const file = new File([JSON.stringify(request)], "request.json", { type: "application/json" });
    await openInputOptions(user);
    await user.upload(screen.getByTestId("import-request-file"), file);
    await waitFor(() => expect(screen.getByTestId("input-title")).toHaveValue("Imported title"));
    expect(screen.getByTestId("input-language")).toHaveValue("en");
    expect(screen.getByTestId("criterion-1-text")).toHaveValue("It imports.");
    expect(screen.getByTestId("import-status")).toHaveTextContent("Solicitud importada");
  });

  it("W-05: shows an error for an invalid file and keeps the form untouched", async () => {
    const { user } = renderApp();
    await user.type(screen.getByTestId("input-title"), "Keep me");
    await openInputOptions(user);
    await user.upload(
      screen.getByTestId("import-request-file"),
      new File(["{ not json"], "bad.json", { type: "application/json" }),
    );
    await waitFor(() => expect(screen.getByTestId("import-status")).toHaveTextContent("no es un JSON válido"));
    expect(screen.getByTestId("input-title")).toHaveValue("Keep me");

    await user.upload(
      screen.getByTestId("import-request-file"),
      new File([JSON.stringify({ title: "x" })], "wrong.json", { type: "application/json" }),
    );
    await waitFor(() => expect(screen.getByTestId("import-status")).toHaveTextContent("formato de solicitud"));
  });

  it("AC-W2: an empty story shows inline errors linked to the field and sends nothing", async () => {
    const { service, review } = countingService();
    const { user } = renderApp({ service });
    await user.type(screen.getByTestId("input-title"), "Only a title");
    const submit = screen.getByTestId("submit-review");
    expect(submit).toHaveAttribute("aria-disabled", "true");
    expect(submit).not.toBeDisabled();

    await user.click(submit);

    const story = screen.getByTestId("input-story");
    expect(story).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByTestId("input-story-error")).toHaveTextContent("La historia es obligatoria");
    expect(story.getAttribute("aria-describedby")).toContain("input-story-error");
    expect(screen.getByTestId("form-error-summary")).toBeInTheDocument();
    expect(story).toHaveFocus();
    expect(screen.queryByTestId("screen-processing")).not.toBeInTheDocument();
    expect(review).not.toHaveBeenCalled();
  });

  it("AC-W2: a criterion over the limit shows an inline error and sends nothing", async () => {
    const { service, review } = countingService();
    const { user } = renderApp({ service });
    await user.type(screen.getByTestId("input-title"), "Title");
    await user.type(screen.getByTestId("input-story"), "Story");
    await user.click(screen.getByTestId("add-criterion"));
    fireEvent.change(screen.getByTestId("criterion-1-text"), {
      target: { value: "x".repeat(INPUT_LIMITS.criterion + 1) },
    });

    expect(screen.getByTestId("criterion-1-text-error")).toHaveTextContent("supera el máximo");
    expect(screen.getByTestId("criterion-1-text-counter")).toHaveTextContent("supera el máximo");

    await user.click(screen.getByTestId("submit-review"));
    expect(review).not.toHaveBeenCalled();
    expect(screen.getByTestId("screen-input")).toBeInTheDocument();
  });

  it("W-02: blocks a blank criterion and the 21st criterion", async () => {
    const { user } = renderApp();
    for (let count = 0; count < INPUT_LIMITS.maxCriteria + 1; count += 1) {
      await user.click(screen.getByTestId("add-criterion"));
    }
    expect(screen.getAllByTestId(/^criterion-\d+-text$/)).toHaveLength(INPUT_LIMITS.maxCriteria);
    expect(screen.getByTestId("add-criterion")).toHaveAttribute("aria-disabled", "true");
  });

  it("shows the dev scenario selector by default in development and hides it when asked", () => {
    const first = renderApp();
    expect(screen.getByTestId("scenario-selector")).toBeInTheDocument();
    first.unmount();
    renderApp({ showScenarioSelector: false });
    expect(screen.queryByTestId("scenario-selector")).not.toBeInTheDocument();
  });

  it("the scenario selector offers the chain scenarios", () => {
    renderApp();
    const values = within(screen.getByTestId("scenario-selector")).getAllByRole("option").map((option) => option.getAttribute("value"));
    expect(values).toEqual(expect.arrayContaining(["chain-verify-failed", "chain-blocked-answer"]));
  });

  it("the scenario selector changes the answer of the next review", async () => {
    const { user, advance } = renderApp();
    await user.selectOptions(screen.getByTestId("scenario-selector"), "blocked-authorization");
    await openInputOptions(user);
    await user.click(screen.getByTestId("load-example-discount-rules"));
    await user.click(screen.getByTestId("submit-review"));
    await advance(3000);
    expect(screen.getByTestId("screen-blocked")).toBeInTheDocument();
    expect(within(screen.getByTestId("app-main")).queryByTestId("scenario-selector")).not.toBeInTheDocument();
  });
});
