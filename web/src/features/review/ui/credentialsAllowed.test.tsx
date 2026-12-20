import { screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ImproveRequest, ReviewRequest } from "@contract";
import { RESPONSE_FIXTURES } from "../../../fixtures";
import { TEST_DELAY_MS, answerQuestion, openTab, renderApp, submitExample } from "../../../test/renderApp";
import { serviceOf } from "../../../test/services";

afterEach(() => {
  vi.restoreAllMocks();
});

// Product decision: credentials, keys and tokens in the text are test data. The app does not limit them anywhere.
// None of the characters below is special for user-event's keyboard syntax (no braces or brackets).
const SADFACE = 'Usuario vacío: "Epic sadface: Username is required"';
const PASSWORD = "password: secret_sauce";
const BEARER = "Bearer abc.def.ghi";
const API_KEY = "sk-abcdefghijklmnop1234";
const CREDENTIAL_TEXT = `${SADFACE} ${PASSWORD} ${BEARER} ${API_KEY}`;

const analysisBody = () => ({ ...(RESPONSE_FIXTURES.completedRich as object), mode: "analysis", testCases: [] });

describe("credential-like text is not limited (product decision: test data only)", () => {
  it("a context with credentials and messages reaches the service intact and the result opens, with no blocked screen", async () => {
    const review = vi.fn((_request: ReviewRequest) => Promise.resolve(RESPONSE_FIXTURES.completedRich));
    const harness = renderApp({ service: serviceOf(review) });
    const { user } = harness;

    await user.type(screen.getByTestId("input-title"), "Inicio de sesión");
    await user.type(screen.getByTestId("input-story"), `Como usuario quiero entrar. ${CREDENTIAL_TEXT}`);
    await user.type(screen.getByTestId("input-context"), CREDENTIAL_TEXT);
    await user.click(screen.getByTestId("submit-review"));
    await harness.advance(TEST_DELAY_MS);

    await waitFor(() => expect(screen.getByTestId("screen-result")).toBeInTheDocument());
    expect(screen.queryByTestId("screen-blocked")).not.toBeInTheDocument();
    expect(review).toHaveBeenCalledTimes(1);
    const sent = review.mock.calls[0]?.[0];
    expect(sent?.context).toBe(CREDENTIAL_TEXT);
    expect(sent?.story).toContain(PASSWORD);
    expect(sent?.story).toContain(BEARER);
    expect(sent?.story).toContain(API_KEY);
    expect(sent?.story).toContain(SADFACE);
  });

  it("an answer with credentials and messages is sent in the improvement request and nothing blocks the screen", async () => {
    const improve = vi.fn((_request: ImproveRequest) => new Promise<unknown>(() => undefined));
    const harness = renderApp({
      service: {
        review: () => Promise.resolve(analysisBody()),
        improve,
        verify: () => new Promise<unknown>(() => undefined),
      },
    });
    const { user } = harness;
    await submitExample(harness);
    await harness.advance(0);
    await openTab(user, "questions");
    await answerQuestion(user, "question-q-001", CREDENTIAL_TEXT);
    await user.click(screen.getByTestId("questions-propose"));
    await user.click(screen.getByTestId("improve-confirm"));

    await waitFor(() => expect(improve).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("screen-blocked")).not.toBeInTheDocument();
    const answers = (improve.mock.calls[0]?.[0].questions ?? []).map((question) => question.answer ?? "").join("\n");
    expect(answers).toContain(SADFACE);
    expect(answers).toContain(PASSWORD);
    expect(answers).toContain(BEARER);
    expect(answers).toContain(API_KEY);
  });

  it("the input screen does not tell the user to avoid credentials", async () => {
    renderApp();
    expect(screen.getByTestId("input-title")).toBeInTheDocument();
    expect(document.body.textContent ?? "").not.toMatch(/credenciales/i);
  });
});
