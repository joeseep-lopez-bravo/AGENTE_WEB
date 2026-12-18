import { describe, expect, it, vi } from "vitest";
import { CONTRACT_VERSION, type CompletedResponse, type ReviewRequest } from "@contract";
import { makeAnalysis, makeCompleted, makeImproved, makeRequest, makeTestCase, makeVerify } from "../../../test/builders";
import { createFakeClock } from "../../../test/fakeClock";
import { requestToDraft } from "../domain/input";
import type { ReviewService } from "./ports";
import { initialSessionState, isAutoCasesDue, sessionReducer, type CompletedState, type SessionState } from "./session";
import { createSessionController } from "./sessionController";

const request = makeRequest();

/** A story with nothing open: no questions, no problems and no assumptions. */
const clean = () => makeAnalysis({ findings: [], questions: [], assumptions: [] });

/** What the agent answers to a cases request for the clean story: one case, no assumption. `legacy` is a response with no mode, which carries its cases. */
const casesBody = (legacy = false) => {
  const { mode: _mode, ...rest } = makeCompleted({ mode: "cases", findings: [], questions: [], assumptions: [], testCases: [makeTestCase("TC-001")], coverageGaps: [] });
  return legacy ? rest : { ...rest, mode: "cases" };
};

/** One major problem with its question, so closing needs an answer and a verified improvement. */
const oneProblem = () => makeAnalysis({ findings: makeAnalysis().findings.slice(0, 1), assumptions: [] });

/** Each call hands back a promise the test settles by hand, so the order of calls can be observed. */
function manualService() {
  const pending = {
    review: [] as ((body: unknown) => void)[],
    improve: [] as ((body: unknown) => void)[],
    verify: [] as ((body: unknown) => void)[],
  };
  const call = (kind: keyof typeof pending) =>
    vi.fn((_request: unknown, _options: { signal: AbortSignal }) => new Promise<unknown>((resolve) => pending[kind].push(resolve)));
  const service = { review: call("review"), improve: call("improve"), verify: call("verify") } satisfies ReviewService;
  return { service, pending };
}

async function flush() {
  for (let index = 0; index < 10; index += 1) {
    await Promise.resolve();
  }
}

function setup(options: { autoCases?: boolean; initialState?: SessionState } = {}) {
  const manual = manualService();
  const controller = createSessionController({
    service: manual.service,
    clock: createFakeClock(),
    initialState: options.initialState ?? initialSessionState(requestToDraft(request)),
    autoCases: options.autoCases ?? true,
  });
  return { controller, ...manual };
}

function sentRequest(call: unknown[] | undefined): ReviewRequest {
  return call?.[0] as ReviewRequest;
}

/** A completed analysis in the state `setup` starts from, with the question of `oneProblem` answered. */
function answeredResult(autoCases: boolean): CompletedState {
  const processing = sessionReducer(initialSessionState(requestToDraft(request), autoCases), { type: "submit", now: 0 });
  if (processing.phase !== "processing") throw new Error("expected processing");
  const done = sessionReducer(processing, {
    type: "outcome_received",
    runId: processing.runId,
    outcome: { status: "completed", response: oneProblem() },
  });
  const answered = sessionReducer(done, { type: "review", action: { type: "set_answer", id: "Q-001", answer: "No minimum." } });
  if (answered.phase !== "completed") throw new Error("expected completed");
  return answered;
}

describe("CH-48, AC-C18: the cases start by themselves after a review round", () => {
  it("asks for the cases of a closed story as soon as a round arrives with nothing open, announced as automatic", async () => {
    const { controller, service, pending } = setup();
    controller.submit();
    pending.review[0]?.(clean());
    await flush();

    expect(service.review).toHaveBeenCalledTimes(2);
    expect(sentRequest(service.review.mock.calls[1])).toMatchObject({ mode: "cases", casesInput: { closed: true } });
    const state = controller.getState();
    expect(state).toMatchObject({
      phase: "processing",
      job: { kind: "cases", casesKind: "closed", closedBy: "auto" },
      resumeTo: { phase: "completed", autoCasesAttempted: true },
    });
  });

  it("records the closure as automatic and closed once the cases arrive, and never asks again", async () => {
    const { controller, service, pending } = setup();
    controller.submit();
    pending.review[0]?.(clean());
    await flush();
    pending.review[1]?.(casesBody());
    await flush();

    const state = controller.getState();
    expect(state.phase === "completed" && state.chain.cases).toMatchObject({ closed: true, closedBy: "auto" });
    expect(state.phase === "completed" && state.chain.confirmedClosure).not.toBeNull();
    expect(state.phase === "completed" && state.response.testCases).toHaveLength(1);
    expect(service.review).toHaveBeenCalledTimes(2);
    expect(isAutoCasesDue(state)).toBe(false);
  });

  it("does nothing when the story still has something open", async () => {
    const { controller, service, pending } = setup();
    controller.submit();
    pending.review[0]?.(makeAnalysis());
    await flush();
    expect(controller.getState().phase).toBe("completed");
    expect(service.review).toHaveBeenCalledTimes(1);
  });

  it("does nothing with the setting off, and the story stays ready for the person to close", async () => {
    const { controller, service, pending } = setup({ autoCases: false });
    controller.submit();
    pending.review[0]?.(clean());
    await flush();
    expect(controller.getState()).toMatchObject({ phase: "completed", chain: { cases: null } });
    expect(service.review).toHaveBeenCalledTimes(1);
  });

  it("does nothing when the story is not testable", async () => {
    const { controller, service, pending } = setup();
    controller.submit();
    pending.review[0]?.(makeAnalysis({ findings: [], questions: [], assumptions: [], assessment: "not_testable" }));
    await flush();
    expect(controller.getState().phase).toBe("completed");
    expect(service.review).toHaveBeenCalledTimes(1);
  });

  it("does nothing when the response already carries cases", async () => {
    const { controller, service, pending } = setup();
    controller.submit();
    pending.review[0]?.(casesBody(true));
    await flush();
    expect(controller.getState().phase).toBe("completed");
    expect(service.review).toHaveBeenCalledTimes(1);
  });

  it("starts after a next round too, with the request of the cases built on the new round", async () => {
    const { controller, service, pending } = setup();
    controller.submit();
    pending.review[0]?.(makeAnalysis());
    await flush();
    const state = controller.getState();
    if (state.phase !== "completed") throw new Error("expected completed");
    controller.startNextRound({ ...state.request, context: "Round one answered." });
    pending.review[1]?.(clean());
    await flush();
    expect(sentRequest(service.review.mock.calls[2])).toMatchObject({ mode: "cases", context: "Round one answered." });
    expect(controller.getState()).toMatchObject({ phase: "processing", round: 2, job: { closedBy: "auto" } });
  });
});

describe("CH-48: after a verification", () => {
  it("starts when the verified improvement leaves nothing open", async () => {
    const { controller, service, pending } = setup({ initialState: answeredResult(true) });
    controller.startImprovement();
    pending.improve[0]?.(makeImproved());
    await flush();
    pending.verify[0]?.(makeVerify());
    await flush();

    expect(service.review).toHaveBeenCalledTimes(1);
    expect(sentRequest(service.review.mock.calls[0])).toMatchObject({ mode: "cases", casesInput: { closed: true } });
    expect(controller.getState()).toMatchObject({
      phase: "processing",
      job: { kind: "cases", closedBy: "auto" },
      resumeTo: { autoCasesAttempted: true, chain: { improvement: { verification: { status: "verified" } } } },
    });
  });

  it("does not start while the verification leaves the problem open", async () => {
    const { controller, service, pending } = setup({ initialState: answeredResult(true) });
    controller.startImprovement();
    pending.improve[0]?.(makeImproved());
    await flush();
    pending.verify[0]?.(makeVerify({ verdicts: [{ findingId: "F-001", status: "still_open", quote: "no minimum" }] }));
    await flush();
    expect(controller.getState().phase).toBe("completed");
    expect(service.review).not.toHaveBeenCalled();
  });

  it("does not start when the verification fails, even if the story could close", async () => {
    const { controller, service, pending } = setup({ initialState: answeredResult(true) });
    controller.dispatch({ type: "review", action: { type: "set_decision", kind: "finding", id: "F-001", decision: "rejected" } });
    controller.startImprovement();
    pending.improve[0]?.(makeImproved());
    await flush();
    pending.verify[0]?.({
      status: "failed",
      contractVersion: CONTRACT_VERSION,
      error: { code: "ica_unavailable", message: "Model unavailable.", retryable: true },
    });
    await flush();
    expect(controller.getState().phase).toBe("completed");
    expect(service.review).not.toHaveBeenCalled();
  });
});

describe("CH-48: at most once per result", () => {
  async function startedAutomatically() {
    const harness = setup();
    harness.controller.submit();
    harness.pending.review[0]?.(clean());
    await flush();
    return harness;
  }

  it("a cancel returns to the result and does not start again, even if the late answer arrives", async () => {
    const { controller, service, pending } = await startedAutomatically();
    controller.cancel();
    const state = controller.getState();
    expect(state).toMatchObject({ phase: "completed", autoCasesAttempted: true, chain: { cases: null, confirmedClosure: null } });
    pending.review[1]?.(casesBody());
    await flush();
    expect(controller.getState()).toBe(state);
    expect(service.review).toHaveBeenCalledTimes(2);
    expect(isAutoCasesDue(state)).toBe(false);
  });

  it("the person can still close by hand after a cancel", async () => {
    const { controller, service } = await startedAutomatically();
    controller.cancel();
    controller.confirmClosure();
    controller.generateCases("closed");
    expect(service.review).toHaveBeenCalledTimes(3);
    expect(controller.getState()).toMatchObject({ phase: "processing", job: { closedBy: "manual" } });
  });

  it("a failed generation shows the failure and is never retried by itself; Reintentar is the person's", async () => {
    const { controller, service, pending } = await startedAutomatically();
    pending.review[1]?.({
      status: "failed",
      contractVersion: CONTRACT_VERSION,
      error: { code: "ica_unavailable", message: "Model unavailable.", retryable: true },
    });
    await flush();
    expect(controller.getState()).toMatchObject({ phase: "failed", job: { closedBy: "auto" } });
    expect(service.review).toHaveBeenCalledTimes(2);

    controller.dispatch({ type: "back_to_input" });
    expect(controller.getState()).toMatchObject({ phase: "completed", autoCasesAttempted: true });
    expect(service.review).toHaveBeenCalledTimes(2);
  });

  it("a person's retry repeats the automatic run", async () => {
    const { controller, service, pending } = await startedAutomatically();
    pending.review[1]?.({
      status: "failed",
      contractVersion: CONTRACT_VERSION,
      error: { code: "ica_unavailable", message: "Model unavailable.", retryable: true },
    });
    await flush();
    controller.retry();
    expect(service.review).toHaveBeenCalledTimes(3);
    expect(controller.getState()).toMatchObject({ phase: "processing", job: { kind: "cases", closedBy: "auto" } });
  });

  it("a blocked generation is never retried", async () => {
    const { controller, service, pending } = await startedAutomatically();
    pending.review[1]?.({
      status: "blocked",
      contractVersion: CONTRACT_VERSION,
      reason: "credentials_detected",
      requiredValidation: ["Remove the credentials."],
    });
    await flush();
    expect(controller.getState()).toMatchObject({ phase: "blocked" });
    controller.dispatch({ type: "back_to_input" });
    expect(controller.getState()).toMatchObject({ phase: "completed", autoCasesAttempted: true });
    expect(service.review).toHaveBeenCalledTimes(2);
  });

  it("a new verification is a new result: it may start again after an earlier cancel", async () => {
    const { controller, service, pending } = setup({ initialState: answeredResult(true) });
    controller.startImprovement();
    pending.improve[0]?.(makeImproved());
    await flush();
    pending.verify[0]?.(makeVerify());
    await flush();
    controller.cancel();
    expect(service.review).toHaveBeenCalledTimes(1);
    controller.startImprovement();
    pending.improve[1]?.(makeImproved());
    await flush();
    pending.verify[1]?.(makeVerify());
    await flush();
    expect(service.review).toHaveBeenCalledTimes(2);
  });
});

describe("CH-48: only an outcome starts it", () => {
  it("answering the last question makes the story ready but starts nothing", () => {
    const processing = sessionReducer(initialSessionState(requestToDraft(request), true), { type: "submit", now: 0 });
    if (processing.phase !== "processing") throw new Error("expected processing");
    const response: CompletedResponse = makeAnalysis({ findings: [], assumptions: [] });
    const { controller, service } = setup({
      initialState: sessionReducer(processing, { type: "outcome_received", runId: processing.runId, outcome: { status: "completed", response } }),
    });
    expect(isAutoCasesDue(controller.getState())).toBe(false);
    controller.dispatch({ type: "review", action: { type: "set_answer", id: "Q-001", answer: "No minimum." } });
    expect(isAutoCasesDue(controller.getState())).toBe(true);
    expect(controller.getState().phase).toBe("completed");
    expect(service.review).not.toHaveBeenCalled();
  });

  it("turning the setting on over a ready result starts nothing either", async () => {
    const { controller, service, pending } = setup({ autoCases: false });
    controller.submit();
    pending.review[0]?.(clean());
    await flush();
    controller.setAutoCases(true);
    expect(controller.getState().phase).toBe("completed");
    expect(service.review).toHaveBeenCalledTimes(1);
  });
});

describe("CH-48: the setting lives in the session", () => {
  it("is off in the controller unless asked, and survives rounds, cancels and a new review", async () => {
    const off = createSessionController({ service: manualService().service, clock: createFakeClock() });
    expect(off.getState().autoCases).toBe(false);

    const { controller, pending } = setup();
    controller.setAutoCases(false);
    controller.submit();
    expect(controller.getState().autoCases).toBe(false);
    controller.cancel();
    expect(controller.getState().autoCases).toBe(false);
    controller.submit();
    pending.review[1]?.(makeAnalysis());
    await flush();
    expect(controller.getState()).toMatchObject({ phase: "completed", autoCases: false });
    controller.newReview();
    expect(controller.getState()).toMatchObject({ phase: "input", autoCases: false });
  });

  it("a change made while another run is in progress is the one the result returns with", async () => {
    const { controller, pending } = setup({ initialState: answeredResult(true) });
    controller.startImprovement();
    controller.setAutoCases(false);
    expect(controller.getState()).toMatchObject({ phase: "processing", autoCases: false, resumeTo: { autoCases: false } });
    pending.improve[0]?.(makeImproved());
    await flush();
    pending.verify[0]?.(makeVerify());
    await flush();
    expect(controller.getState()).toMatchObject({ phase: "completed", autoCases: false });
  });
});
