import { describe, expect, it, vi } from "vitest";
import { CONTRACT_VERSION, type ImproveRequest, type VerifyRequest } from "@contract";
import { makeAnalysis, makeCompleted, makeImproved, makeRequest, makeVerify } from "../../../test/builders";
import { createFakeClock } from "../../../test/fakeClock";
import { requestToDraft } from "../domain/input";
import type { ReviewService } from "./ports";
import { initialSessionState, sessionReducer, type CompletedState } from "./session";
import { createSessionController } from "./sessionController";

const request = makeRequest();

function answeredResult(): CompletedState {
  const processing = sessionReducer(initialSessionState(requestToDraft(request)), { type: "submit", now: 0 });
  if (processing.phase !== "processing") throw new Error("expected processing");
  const done = sessionReducer(processing, {
    type: "outcome_received",
    runId: processing.runId,
    outcome: { status: "completed", response: makeAnalysis() },
  });
  const answered = sessionReducer(done, { type: "review", action: { type: "set_answer", id: "Q-001", answer: "No minimum." } });
  if (answered.phase !== "completed") throw new Error("expected completed");
  return answered;
}

/** Each call hands back a promise the test settles by hand, so the order of calls can be observed. */
function manualService() {
  const pending = {
    review: [] as ((body: unknown) => void)[],
    improve: [] as ((body: unknown) => void)[],
    verify: [] as ((body: unknown) => void)[],
  };
  const signals: AbortSignal[] = [];
  const call = (kind: keyof typeof pending) =>
    vi.fn((_request: unknown, options: { signal: AbortSignal }) => {
      signals.push(options.signal);
      return new Promise<unknown>((resolve) => pending[kind].push(resolve));
    });
  const service = { review: call("review"), improve: call("improve"), verify: call("verify") } satisfies ReviewService;
  return { service, pending, signals };
}

async function flush() {
  for (let index = 0; index < 10; index += 1) {
    await Promise.resolve();
  }
}

function setup() {
  const clock = createFakeClock();
  const manual = manualService();
  const controller = createSessionController({ service: manual.service, clock, initialState: answeredResult() });
  return { clock, controller, ...manual };
}

describe("improvement run through the controller (CH-11, CH-12)", () => {
  it("calls improve, then verify with the improved story, and ends with the verified result", async () => {
    const { controller, service, pending, clock } = setup();
    controller.startImprovement();
    expect(service.improve).toHaveBeenCalledTimes(1);
    expect(service.verify).not.toHaveBeenCalled();
    const improveRequest = service.improve.mock.calls[0]?.[0] as ImproveRequest;
    expect(improveRequest.questions[0]).toMatchObject({ id: "Q-001", state: "answered", answer: "No minimum." });

    pending.improve[0]?.(makeImproved());
    await flush();
    expect(controller.getState()).toMatchObject({ phase: "processing", job: { kind: "improve", step: "verifying" } });
    expect(service.verify).toHaveBeenCalledTimes(1);
    const verifyRequest = service.verify.mock.calls[0]?.[0] as VerifyRequest;
    expect(verifyRequest.improved.story).toBe(makeImproved().story);
    expect(verifyRequest.findings[0]).toMatchObject({ questionState: "answered" });

    pending.verify[0]?.(makeVerify());
    await flush();
    const state = controller.getState();
    expect(state.phase).toBe("completed");
    expect(state.phase === "completed" && state.chain.improvement?.verification.status).toBe("verified");
    expect(clock.pendingTimers()).toBe(0);
    expect(service.review).not.toHaveBeenCalled();
  });

  it("AC-C6: cancelling during step 1 aborts the call, restores the result and never starts step 2", async () => {
    const { controller, service, pending, signals } = setup();
    const before = controller.getState();
    controller.startImprovement();
    controller.cancel();
    expect(signals[0]?.aborted).toBe(true);
    expect(controller.getState()).toMatchObject({ phase: "completed", review: (before as CompletedState).review });
    pending.improve[0]?.(makeImproved());
    await flush();
    expect(service.verify).not.toHaveBeenCalled();
    expect(controller.getState().phase).toBe("completed");
  });

  it("AC-C5: a failing verification keeps the improved story, flagged as not verified", async () => {
    const { controller, pending } = setup();
    controller.startImprovement();
    pending.improve[0]?.(makeImproved());
    await flush();
    pending.verify[0]?.({
      status: "failed",
      contractVersion: CONTRACT_VERSION,
      error: { code: "ica_unavailable", message: "Model unavailable.", retryable: true },
    });
    await flush();
    const state = controller.getState();
    expect(state.phase === "completed" && state.chain.improvement).toMatchObject({
      improved: { story: makeImproved().story },
      verification: { status: "unverified", error: { code: "ica_unavailable" } },
    });
    controller.retryVerification();
    expect(controller.getState()).toMatchObject({ phase: "processing", job: { kind: "improve", step: "verifying" } });
  });

  it("AC-C4: a blocked improvement shows the block, never reaches step 2 and keeps the result", async () => {
    const { controller, service, pending } = setup();
    controller.startImprovement();
    pending.improve[0]?.({
      status: "blocked",
      contractVersion: CONTRACT_VERSION,
      reason: "credentials_detected",
      requiredValidation: ["Remove the credentials."],
    });
    await flush();
    expect(controller.getState()).toMatchObject({ phase: "blocked", reason: "credentials_detected" });
    expect(service.verify).not.toHaveBeenCalled();
    controller.dispatch({ type: "back_to_input" });
    expect(controller.getState().phase).toBe("completed");
  });

  it("a response that breaks the contract fails the step and keeps nothing from it", async () => {
    const { controller, pending } = setup();
    controller.startImprovement();
    pending.improve[0]?.({ status: "completed", title: "only a title" });
    await flush();
    expect(controller.getState()).toMatchObject({ phase: "failed", error: { code: "invalid_response" } });
  });
});

describe("cases through the controller (CH-27, AC-C12)", () => {
  it("sends nothing on its own: only generateCases calls the agent, once, in cases mode", async () => {
    const { controller, service, pending } = setup();
    controller.startImprovement();
    pending.improve[0]?.(makeImproved());
    await flush();
    pending.verify[0]?.(makeVerify());
    await flush();
    controller.dispatch({ type: "review", action: { type: "set_decision", kind: "finding", id: "F-002", decision: "rejected" } });
    controller.dispatch({ type: "review", action: { type: "set_decision", kind: "finding", id: "F-003", decision: "rejected" } });
    controller.generateCases("closed");
    expect(controller.getState().phase).toBe("completed");
    expect(service.review).not.toHaveBeenCalled();
    controller.dispatch({ type: "review", action: { type: "set_assumption_state", id: "A-001", state: "confirmed" } });
    // The assumption changed after the proposal: the proposal is out of date, so the story is not ready.
    controller.confirmClosure();
    expect(controller.getState()).toMatchObject({ phase: "completed", chain: { confirmedClosure: null } });

    controller.generateCases("provisional");
    expect(service.review).toHaveBeenCalledTimes(1);
    const sent = service.review.mock.calls[0]?.[0] as { mode?: string; casesInput?: { closed: boolean } };
    expect(sent).toMatchObject({ mode: "cases", casesInput: { closed: false } });

    pending.review[0]?.(makeCompleted({ mode: "cases", findings: [], questions: [] }));
    await flush();
    const state = controller.getState();
    expect(state.phase === "completed" && state.chain.cases).toMatchObject({ closed: false });
    expect(state.phase === "completed" && state.response.testCases).toHaveLength(3);
  });
});
