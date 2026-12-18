import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RESPONSE_FIXTURES } from "../../../fixtures";
import { renderApp, runToResult, submitExample } from "../../../test/renderApp";
import { sequenceService } from "../../../test/services";

describe("blocked and failed states (W-14, W-15)", () => {
  it("AC-W3: credentials blocked shows the reason, the required validation and that nothing was sent", async () => {
    const harness = renderApp({ scenario: "blocked-credentials" });
    await runToResult(harness);

    expect(screen.getByTestId("screen-blocked")).toBeInTheDocument();
    expect(screen.getByTestId("blocked-heading")).toHaveFocus();
    expect(screen.getByTestId("blocked-reason")).toHaveTextContent("Se detectaron posibles credenciales");
    expect(screen.getByTestId("blocked-required-validation")).toHaveTextContent("Possible credentials were found");
    expect(screen.getByTestId("blocked-nothing-sent")).toHaveTextContent("No se envió nada al modelo");
    expect(screen.getByTestId("blocked-nothing-sent")).toHaveTextContent("no hay resultados");
    expect(screen.queryByTestId("screen-result")).not.toBeInTheDocument();
    expect(screen.queryByTestId("view-findings")).not.toBeInTheDocument();
    expect(screen.queryByTestId("view-test-cases")).not.toBeInTheDocument();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(screen.queryByTestId("proposal-label")).not.toBeInTheDocument();
    expect(screen.getByTestId("live-region")).toHaveTextContent("bloqueada");
  });

  it("AC-W3: authorization blocked uses its own reason and offers going back with the draft intact", async () => {
    const harness = renderApp({ scenario: "blocked-authorization" });
    await runToResult(harness);

    expect(screen.getByTestId("blocked-reason")).toHaveTextContent("Falta la autorización");
    expect(screen.getByTestId("blocked-nothing-sent")).toBeInTheDocument();
    await harness.user.click(screen.getByTestId("back-to-input"));

    expect(screen.getByTestId("screen-input")).toBeInTheDocument();
    expect(screen.getByTestId("input-title")).not.toHaveValue("");
    expect(screen.getByTestId("criterion-1-text")).toBeInTheDocument();
    expect(screen.getByTestId("input-heading")).toHaveFocus();
  });

  it("AC-W4: a retryable failure shows code and message, and retry resubmits the identical request", async () => {
    const { service, review, calls } = sequenceService(
      RESPONSE_FIXTURES.failedRetryable,
      RESPONSE_FIXTURES.completedRich,
    );
    const harness = renderApp({ service });
    await submitExample(harness);
    await waitFor(() => expect(screen.getByTestId("screen-failed")).toBeInTheDocument());

    expect(screen.getByTestId("failed-heading")).toHaveFocus();
    expect(screen.getByTestId("failed-code")).toHaveTextContent("timeout");
    expect(screen.getByTestId("failed-message")).toHaveTextContent("The model did not answer within the allowed time.");
    expect(screen.queryByTestId("screen-result")).not.toBeInTheDocument();

    await harness.user.click(screen.getByTestId("retry-review"));
    await waitFor(() => expect(screen.getByTestId("screen-result")).toBeInTheDocument());

    expect(review).toHaveBeenCalledTimes(2);
    expect(calls[1]).toEqual(calls[0]);
  });

  it("AC-W4: a non-retryable failure has no retry action but allows going back", async () => {
    const harness = renderApp({ scenario: "failed-permanent" });
    await runToResult(harness);

    expect(screen.getByTestId("screen-failed")).toBeInTheDocument();
    expect(screen.getByTestId("failed-code")).toHaveTextContent("ica_bad_request");
    expect(screen.queryByTestId("retry-review")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /reintentar/i })).not.toBeInTheDocument();
    await harness.user.click(screen.getByTestId("back-to-input"));
    expect(screen.getByTestId("screen-input")).toBeInTheDocument();
  });

  it("an unreachable service is a retryable failure", async () => {
    const harness = renderApp({ scenario: "service-unreachable" });
    await runToResult(harness);
    expect(screen.getByTestId("failed-code")).toHaveTextContent("service_unreachable");
    expect(screen.getByTestId("retry-review")).toBeInTheDocument();
  });

  it("CH-40, CH-41: a failure says where it happened, who detected it and what to do", async () => {
    const harness = renderApp({ scenario: "service-unreachable" });
    await runToResult(harness);
    expect(screen.getByTestId("failed-step")).toHaveTextContent("Revisión de la historia (ronda 1)");
    expect(screen.getByTestId("failed-origin")).toHaveTextContent("no pudo contactar con el servidor");
    expect(screen.getByTestId("failed-action")).toHaveTextContent("npm start");
  });

  it("AC-W5: a response that violates the contract is a failure and none of its content is rendered", async () => {
    const harness = renderApp({ scenario: "invalid-contract" });
    await runToResult(harness);

    expect(screen.getByTestId("screen-failed")).toBeInTheDocument();
    expect(screen.getByTestId("failed-code")).toHaveTextContent("invalid_response");
    expect(screen.queryByTestId("retry-review")).not.toBeInTheDocument();
    expect(screen.queryByTestId("screen-result")).not.toBeInTheDocument();
    expect(screen.queryByTestId("proposal-label")).not.toBeInTheDocument();

    const raw = JSON.stringify(RESPONSE_FIXTURES.invalidContract) as string;
    const parsed = JSON.parse(raw) as { findings?: { explanation: string }[]; testCases?: { title: string }[] };
    const main = screen.getByTestId("app-main");
    for (const text of [
      ...(parsed.findings ?? []).map((item) => item.explanation),
      ...(parsed.testCases ?? []).map((item) => item.title),
    ]) {
      expect(within(main).queryByText(text)).not.toBeInTheDocument();
    }
  });
});
