import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MAX_WAIT_MS, type ReviewService } from "../../../features/review";
import { TEST_DELAY_MS, renderApp, submitExample } from "../../../test/renderApp";
import { serviceOf } from "../../../test/services";

describe("processing (W-06..W-08)", () => {
  it("AC-W1: submitting locks the form, shows elapsed time and the expected range, and allows no second submit", async () => {
    const review = vi.fn<ReviewService["review"]>(() => new Promise<unknown>(() => undefined));
    const harness = renderApp({ service: serviceOf(review) });
    await submitExample(harness);

    expect(screen.getByTestId("screen-processing")).toBeInTheDocument();
    expect(screen.queryByTestId("screen-input")).not.toBeInTheDocument();
    expect(screen.queryByTestId("input-story")).not.toBeInTheDocument();
    expect(screen.queryByTestId("submit-review")).not.toBeInTheDocument();
    expect(screen.getByTestId("submitted-summary")).toHaveTextContent("As a shopper");
    expect(screen.getByTestId("expected-wait")).toHaveTextContent("Se espera entre 30 y 70 segundos");
    expect(screen.getByTestId("expected-range")).toHaveTextContent("30 a 70 segundos");
    expect(screen.getByTestId("elapsed-time")).toHaveTextContent("0:00");

    await harness.advance(5000);
    expect(screen.getByTestId("elapsed-time")).toHaveTextContent("0:05");

    // Enter in the page cannot resubmit either: there is no form any more.
    await harness.user.keyboard("{Enter}");
    expect(review).toHaveBeenCalledTimes(1);
  });

  it("moves focus to the processing heading and announces the start and milestones, not every second", async () => {
    const review = vi.fn<ReviewService["review"]>(() => new Promise<unknown>(() => undefined));
    const harness = renderApp({ service: serviceOf(review) });
    await submitExample(harness);

    expect(screen.getByTestId("processing-heading")).toHaveFocus();
    const live = screen.getByTestId("live-region");
    expect(live).toHaveAttribute("aria-live", "polite");
    // The screen mounts after the previous one finished leaving; its announcement follows on the next frame.
    await waitFor(() => expect(live).toHaveTextContent("Revisión en curso. Se espera entre 30 y 70 segundos."));

    await harness.advance(10_000);
    expect(live).toHaveTextContent("Revisión en curso. Se espera entre 30 y 70 segundos.");

    await harness.advance(20_000);
    expect(live).toHaveTextContent("Han pasado 30 segundos");

    await harness.advance(40_000);
    expect(live).toHaveTextContent("Han pasado 70 segundos");
  });

  it("AC-W11: cancelling returns to the input with the data intact and says the request may still finish", async () => {
    const harness = renderApp({ scenario: "hang" });
    await submitExample(harness);
    expect(screen.getByTestId("screen-processing")).toBeInTheDocument();
    expect(screen.getByTestId("processing-status")).toBeInTheDocument();
    expect(screen.getByText(/puede seguir ejecutándose en el servidor/)).toBeInTheDocument();

    await harness.user.click(screen.getByTestId("cancel-review"));

    expect(screen.getByTestId("screen-input")).toBeInTheDocument();
    expect((screen.getByTestId("input-story") as HTMLTextAreaElement).value).toContain("As a shopper");
    expect(screen.getByTestId("criterion-4-text")).toBeInTheDocument();
    expect(screen.getByTestId("input-title")).not.toHaveValue("");
    expect(screen.getByTestId("input-heading")).toHaveFocus();

    // A late answer after cancelling is ignored.
    await harness.advance(TEST_DELAY_MS * 10);
    expect(screen.getByTestId("screen-input")).toBeInTheDocument();
  });

  it("W-08: stops waiting after 7 minutes and shows a retryable failed state, never an endless spinner", async () => {
    const harness = renderApp({ scenario: "hang" });
    await submitExample(harness);

    await harness.advance(MAX_WAIT_MS - 1000);
    expect(screen.getByTestId("screen-processing")).toBeInTheDocument();
    expect(screen.getByTestId("elapsed-time")).toHaveTextContent("6:59");

    await harness.advance(1000);
    expect(screen.queryByTestId("screen-processing")).not.toBeInTheDocument();
    expect(screen.getByTestId("screen-failed")).toBeInTheDocument();
    expect(screen.getByTestId("failed-code")).toHaveTextContent("timeout");
    expect(screen.getByTestId("retry-review")).toBeInTheDocument();
    expect(screen.getByTestId("live-region")).toHaveTextContent("La revisión falló");
  });

  it("W-06: a result arriving after the delay replaces the processing state", async () => {
    const harness = renderApp({ scenario: "completed-es" });
    await submitExample(harness, "login-ambiguous");
    await act(async () => {
      harness.clock.advance(TEST_DELAY_MS - 1);
    });
    expect(screen.getByTestId("screen-processing")).toBeInTheDocument();
    await harness.advance(1);
    expect(screen.getByTestId("screen-result")).toBeInTheDocument();
    expect(screen.getByTestId("result-heading")).toHaveFocus();
  });
});
