import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { answerQuestion, generateProvisionalCases, openInputOptions, openTab, renderApp, runToResult } from "../../../test/renderApp";
import { serviceOf } from "../../../test/services";
import type { ReviewService } from "../index";

describe("demo mode notice", () => {
  it("tells the user that reviews are examples while the fixture service is in use", () => {
    renderApp({ showScenarioSelector: false });
    const notice = screen.getByTestId("demo-mode-notice");
    expect(notice).toHaveTextContent(/Modo demostración/);
    expect(notice).toHaveTextContent(/no analiza/i);
  });

  it("does not show the notice when a real service is provided", () => {
    const real: ReviewService = serviceOf(() => new Promise(() => undefined));
    renderApp({ service: real, showScenarioSelector: false });
    expect(screen.queryByTestId("demo-mode-notice")).not.toBeInTheDocument();
  });

  it("shows the notice together with every state, so a result is never mistaken for a real analysis", async () => {
    const harness = renderApp({ showScenarioSelector: false });
    await openInputOptions(harness.user);
    await harness.user.click(screen.getByTestId("load-example-discount-rules"));
    await harness.user.click(screen.getByTestId("submit-review"));
    await harness.advance(3000);
    expect(screen.getByTestId("demo-mode-notice")).toBeInTheDocument();
  });

  it("keeps the notice while the chain runs and once its results exist: the improved story and the cases are examples too", async () => {
    const harness = renderApp({ showScenarioSelector: false });
    await runToResult(harness);
    await openTab(harness.user, "questions");
    await answerQuestion(harness.user, "question-q-001", "No hay mínimo.");
    await harness.user.click(screen.getByTestId("questions-propose"));
    await harness.user.click(screen.getByTestId("improve-confirm"));
    expect(screen.getByTestId("screen-processing")).toBeInTheDocument();
    expect(screen.getByTestId("demo-mode-notice")).toBeInTheDocument();
    await harness.advance(3000);
    await harness.advance(3000);
    expect(screen.getByTestId("view-improved")).toBeInTheDocument();
    expect(screen.getByTestId("demo-mode-notice")).toBeInTheDocument();
    await generateProvisionalCases(harness);
    expect(screen.getByTestId("demo-mode-notice")).toBeInTheDocument();
  });
});
