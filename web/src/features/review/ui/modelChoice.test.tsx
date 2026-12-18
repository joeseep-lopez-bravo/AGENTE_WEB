import { act, render, screen, waitFor, within } from "@testing-library/react";
import { axe } from "vitest-axe";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReviewRequest } from "@contract";
import { App } from "../../../App";
import { createFakeClock } from "../../../test/fakeClock";
import {
  UNVALIDATED_MODEL_HINT,
  createFixtureReviewService,
  createRestModelCatalog,
  createScenarioStore,
  systemClock,
  type ModelCatalog,
  type ModelCatalogService,
  type ReviewService,
} from "../index";
import { captureDownloads } from "../../../test/downloads";
import { NO_MODEL_CATALOG, openInputOptions, renderApp, type AppHarness } from "../../../test/renderApp";

const AXE_OPTIONS = { rules: { "color-contrast": { enabled: false } } };

const CATALOG: ModelCatalog = {
  default: "fixture-model",
  models: [
    { id: "fixture-model", label: "Model A", validated: true },
    { id: "model-b", label: "Model B", validated: true },
    { id: "model-c", label: "Model C", validated: false },
  ],
};

const catalogOf = (catalog: ModelCatalog | null): ModelCatalogService => ({ loadModels: () => Promise.resolve(catalog) });

afterEach(() => {
  vi.restoreAllMocks();
});

/** The fixture service on real timers with no delay, so a whole flow runs through the interface and its requests can be read. */
function recordingService(): { service: ReviewService; review: ReturnType<typeof vi.spyOn> } {
  const service = createFixtureReviewService({ clock: systemClock, delayMs: 0, getScenarioId: createScenarioStore("completed-rich").get });
  return { service, review: vi.spyOn(service, "review") };
}

const reviewModels = (review: { mock: { calls: unknown[][] } }) =>
  review.mock.calls.map(([request]) => (request as ReviewRequest).model);

async function loadExample(harness: AppHarness) {
  await openInputOptions(harness.user);
  await harness.user.click(screen.getByTestId("load-example-discount-rules"));
}

async function reachResult(harness: AppHarness) {
  await loadExample(harness);
  await harness.user.click(screen.getByTestId("submit-review"));
  await screen.findByTestId("result-header");
}

describe("model selector on the input screen (M-06, AC-M7)", () => {
  it("M-09: the development fixtures bring their own fake list, with a model that was not evaluated", async () => {
    render(<App clock={createFakeClock()} autoCases={false} />);
    const select = await screen.findByTestId("input-model");
    const labels = within(select).getAllByRole("option").map((option) => option.textContent ?? "");
    expect(labels).toHaveLength(3);
    expect(labels[0]).toContain("(predeterminado)");
    expect(labels.filter((label) => label.includes("(sin validar)"))).toHaveLength(1);
  });

  it("lists the catalog with the default preselected and marked, and says which models were not evaluated", async () => {
    renderApp({ modelCatalog: catalogOf(CATALOG) });
    const select = await screen.findByTestId("input-model");

    expect(screen.getByLabelText("Modelo")).toBe(select);
    expect(select).toHaveValue("fixture-model");
    expect(within(select).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Model A (predeterminado)",
      "Model B",
      "Model C (sin validar)",
    ]);
    expect(screen.queryByTestId("input-model-hint")).not.toBeInTheDocument();
  });

  it("AC-M7: shows one short line under the select only while a model that was not evaluated is chosen", async () => {
    const { user } = renderApp({ modelCatalog: catalogOf(CATALOG) });
    const select = await screen.findByTestId("input-model");

    await user.selectOptions(select, "model-c");
    expect(screen.getByTestId("input-model-hint")).toHaveTextContent(UNVALIDATED_MODEL_HINT);
    expect(select).toHaveAccessibleDescription(UNVALIDATED_MODEL_HINT);

    await user.selectOptions(select, "model-b");
    expect(screen.queryByTestId("input-model-hint")).not.toBeInTheDocument();
  });

  it("AC-M6: no selector with a null catalog, and the review still runs with the default", async () => {
    const { service, review } = recordingService();
    const harness = renderApp({ service, modelCatalog: NO_MODEL_CATALOG });
    await loadExample(harness);
    expect(screen.queryByTestId("input-model")).not.toBeInTheDocument();
    await harness.user.click(screen.getByTestId("submit-review"));
    await screen.findByTestId("result-header");
    expect(reviewModels(review)).toEqual([undefined]);
  });

  it("AC-M6: no selector when GET /api/models fails, and nothing is blocked", async () => {
    const failing = vi.fn<typeof fetch>(() => Promise.reject(new TypeError("Failed to fetch")));
    const { service } = recordingService();
    const harness = renderApp({ service, modelCatalog: createRestModelCatalog({ fetch: failing }) });
    await waitFor(() => expect(failing).toHaveBeenCalled());
    expect(screen.queryByTestId("input-model")).not.toBeInTheDocument();
    await reachResult(harness);
    expect(screen.queryByTestId("next-model")).not.toBeInTheDocument();
  });

  it("hides the selector when the catalog has a single model", async () => {
    renderApp({ modelCatalog: catalogOf({ default: "fixture-model", models: [CATALOG.models[0]!] }) });
    await waitFor(() => expect(screen.getByTestId("input-title")).toBeInTheDocument());
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId("input-model")).not.toBeInTheDocument();
  });

  it("does not wait for the list: the form is there while it loads", async () => {
    renderApp({ modelCatalog: { loadModels: () => new Promise(() => undefined) } });
    expect(screen.getByTestId("review-form")).toBeInTheDocument();
    expect(screen.queryByTestId("input-model")).not.toBeInTheDocument();
  });

  it("has no detectable accessibility violations with the selector and the hint", async () => {
    const { user, container } = renderApp({ modelCatalog: catalogOf(CATALOG) });
    await user.selectOptions(await screen.findByTestId("input-model"), "model-c");
    expect(await axe(container, AXE_OPTIONS)).toHaveNoViolations();
  });
});

describe("the model across the steps through the interface (M-07, M-08, AC-M4, AC-M5)", () => {
  it("AC-M4: sends the model chosen on the input screen and the result says which model answered", async () => {
    const { service, review } = recordingService();
    const harness = renderApp({ service, modelCatalog: catalogOf(CATALOG) });
    await harness.user.selectOptions(await screen.findByTestId("input-model"), "model-b");
    await reachResult(harness);

    expect(reviewModels(review)).toEqual(["model-b"]);
    await harness.user.click(screen.getByTestId("technical-details-toggle"));
    expect(screen.getByTestId("meta")).toHaveTextContent("Modelo que respondió: Model B.");
    expect(screen.getByTestId("next-model")).toHaveValue("model-b");
  });

  it("shows the id of the model that answered when the list does not have it, and no next-steps select without a list", async () => {
    const harness = renderApp({ service: recordingService().service });
    await reachResult(harness);
    await harness.user.click(screen.getByTestId("technical-details-toggle"));
    expect(screen.getByTestId("meta")).toHaveTextContent("Modelo que respondió: gpt-6.1-terra.");
    expect(screen.queryByTestId("next-model")).not.toBeInTheDocument();
  });

  it("offers the same options and labels for the next steps, and the hint for a model not evaluated", async () => {
    const harness = renderApp({ service: recordingService().service, modelCatalog: catalogOf(CATALOG) });
    await reachResult(harness);
    await harness.user.click(screen.getByTestId("technical-details-toggle"));
    const select = screen.getByTestId("next-model");

    expect(screen.getByLabelText("Modelo para los próximos pasos")).toBe(select);
    expect(within(select).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Model A (predeterminado)",
      "Model B",
      "Model C (sin validar)",
    ]);
    await harness.user.selectOptions(select, "model-c");
    expect(screen.getByTestId("next-model-hint")).toHaveTextContent(UNVALIDATED_MODEL_HINT);
  });

  it("AC-M5: a change in the result applies to the next step only; the earlier result keeps its model", async () => {
    const { service, review } = recordingService();
    const harness = renderApp({ service, modelCatalog: catalogOf(CATALOG) });
    const { user } = harness;
    await user.selectOptions(await screen.findByTestId("input-model"), "model-b");
    await reachResult(harness);
    await user.click(screen.getByTestId("technical-details-toggle"));
    await user.selectOptions(screen.getByTestId("next-model"), "model-c");
    expect(screen.getByTestId("meta")).toHaveTextContent("Modelo que respondió: Model B.");

    await user.click(screen.getByTestId("tab-test-cases"));
    await user.click(screen.getByTestId("generate-provisional"));
    await user.click(screen.getByTestId("provisional-confirm"));
    await waitFor(() => expect(review).toHaveBeenCalledTimes(2));
    await screen.findByTestId("result-header");

    expect(reviewModels(review)).toEqual(["model-b", "model-c"]);
    await user.click(screen.getByTestId("technical-details-toggle"));
    expect(screen.getByTestId("meta")).toHaveTextContent("Modelo que respondió: Model B.");
    expect(screen.getByTestId("meta-stages")).toHaveTextContent("Modelo de los casos: Model C.");
  });

  it("keeps the choice after 'Nueva revisión'", async () => {
    const harness = renderApp({ service: recordingService().service, modelCatalog: catalogOf(CATALOG) });
    const { user } = harness;
    await user.selectOptions(await screen.findByTestId("input-model"), "model-b");
    await reachResult(harness);
    await user.click(screen.getByTestId("new-review"));
    await user.click(screen.getByTestId("new-review-confirm"));

    expect(await screen.findByTestId("input-model")).toHaveValue("model-b");
  });

  it("has no detectable accessibility violations with the details open", async () => {
    const harness = renderApp({ service: recordingService().service, modelCatalog: catalogOf(CATALOG) });
    await reachResult(harness);
    await harness.user.click(screen.getByTestId("technical-details-toggle"));
    await harness.user.selectOptions(screen.getByTestId("next-model"), "model-c");
    expect(await axe(harness.container, AXE_OPTIONS)).toHaveNoViolations();
  });
});

describe("the export names the model of each stage (M-08)", () => {
  it("writes the models of the analysis and of the cases in Markdown and JSON", async () => {
    const capture = captureDownloads();
    const { service } = recordingService();
    const harness = renderApp({ service, modelCatalog: catalogOf(CATALOG) });
    const { user } = harness;
    await user.selectOptions(await screen.findByTestId("input-model"), "model-b");
    await reachResult(harness);
    await user.click(screen.getByTestId("technical-details-toggle"));
    await user.selectOptions(screen.getByTestId("next-model"), "model-c");
    await user.click(screen.getByTestId("tab-test-cases"));
    await user.click(screen.getByTestId("generate-provisional"));
    await user.click(screen.getByTestId("provisional-confirm"));
    await screen.findByTestId("result-header");

    await user.click(screen.getByTestId("open-export"));
    await user.click(screen.getByTestId("export-markdown"));
    await user.click(screen.getByTestId("export-json"));
    const markdown = await capture.blobs[0]!.text();
    const json = JSON.parse(await capture.blobs[1]!.text()) as { header: { model: string; models: Record<string, string> } };

    expect(markdown).toContain("- Modelo: model-b");
    expect(markdown).toContain("- Modelo de los casos: model-c");
    expect(json.header.model).toBe("model-b");
    expect(json.header.models).toEqual({ analysis: "model-b", cases: "model-c" });
  });
});
