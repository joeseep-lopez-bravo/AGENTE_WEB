import { screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RESPONSE_FIXTURES } from "./fixtures";
import { createRestModelCatalog, createRestReviewService } from "./features/review";
import { renderApp, submitExample } from "./test/renderApp";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const restApp = (fetchImpl: typeof fetch) =>
  renderApp({ service: createRestReviewService({ fetch: fetchImpl }), showScenarioSelector: false });

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the app with the REST review service (phase 4)", () => {
  it("does not show the demonstration notice, because nothing is simulated", () => {
    restApp((async () => jsonResponse({})) as typeof fetch);
    expect(screen.queryByTestId("demo-mode-notice")).not.toBeInTheDocument();
  });

  it("shows the real blocked answer of the server and keeps the notice away", async () => {
    const harness = restApp((async () => jsonResponse(RESPONSE_FIXTURES.blockedAuthorization)) as typeof fetch);
    await submitExample(harness);
    await waitFor(() => expect(screen.getByTestId("screen-blocked")).toBeInTheDocument());
    expect(screen.queryByTestId("demo-mode-notice")).not.toBeInTheDocument();
  });

  it("shows a contract failure answered with HTTP 429 as a retryable failure", async () => {
    const body = {
      status: "failed",
      contractVersion: "0.2.0",
      error: { code: "ica_unavailable", message: "Hay demasiadas revisiones en curso.", retryable: true },
    };
    const harness = restApp((async () => jsonResponse(body, 429)) as typeof fetch);
    await submitExample(harness);
    await waitFor(() => expect(screen.getByTestId("screen-failed")).toBeInTheDocument());
    expect(screen.getByTestId("failed-message")).toHaveTextContent("Hay demasiadas revisiones en curso.");
    expect(screen.getByTestId("retry-review")).toBeInTheDocument();
  });

  it("shows an unreachable server as a failure, never as results", async () => {
    const harness = restApp((async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch);
    await submitExample(harness);
    await waitFor(() => expect(screen.getByTestId("screen-failed")).toBeInTheDocument());
    expect(screen.getByTestId("failed-code")).toHaveTextContent("service_unreachable");
    expect(screen.queryByTestId("screen-result")).not.toBeInTheDocument();
  });

  it("M-03: reads GET /api/models and posts the chosen model in the review body; a 400 about it is the failure screen with its guide", async () => {
    const catalog = {
      default: "model-a",
      models: [
        { id: "model-a", label: "Model A", validated: true },
        { id: "model-b", label: "Model B", validated: false },
      ],
    };
    const rejection = {
      status: "failed",
      contractVersion: "0.2.0",
      error: { code: "input_invalid", message: "El modelo «model-b» no está disponible. Modelos permitidos: model-a.", retryable: false },
    };
    const fetchSpy = vi.fn<typeof fetch>((url) =>
      Promise.resolve(url === "/api/models" ? jsonResponse(catalog) : jsonResponse(rejection, 400)),
    );
    const harness = renderApp({
      service: createRestReviewService({ fetch: fetchSpy }),
      modelCatalog: createRestModelCatalog({ fetch: fetchSpy }),
      showScenarioSelector: false,
    });
    await harness.user.selectOptions(await screen.findByTestId("input-model"), "model-b");
    await submitExample(harness);
    await waitFor(() => expect(screen.getByTestId("screen-failed")).toBeInTheDocument());

    const review = fetchSpy.mock.calls.find(([url]) => url === "/api/review");
    expect(JSON.parse(String(review?.[1]?.body))).toMatchObject({ model: "model-b" });
    expect(screen.getByTestId("failed-action")).toHaveTextContent("QA_AGENT_SELECTABLE_MODELS");
  });
});

describe("fixtures are a development tool", () => {
  it("are used when no service is given in a development run", () => {
    renderApp({ showScenarioSelector: false });
    expect(screen.getByTestId("demo-mode-notice")).toBeInTheDocument();
  });

  it("are not reachable in a production build: the fixture factory does not exist", async () => {
    vi.stubEnv("DEV", false);
    vi.resetModules();
    const { createDevFixtures } = await import("./devFixtures");
    expect(createDevFixtures).toBeNull();
  });
});
