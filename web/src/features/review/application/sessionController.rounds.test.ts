import { describe, expect, it, vi } from "vitest";
import { makeRequest } from "../../../test/builders";
import { createFakeClock } from "../../../test/fakeClock";
import { createFixtureReviewService } from "../adapters/fixtureReviewService";
import { createScenarioStore, type ScenarioId } from "../adapters/scenarios";
import { buildClarifiedRequest } from "../domain/clarifications";
import { CLARIFIED_CONTEXT_LIMIT, addCriterion, emptyDraft } from "../domain/input";
import { collectAskedQuestions, summarizeCounts } from "../domain/rounds";
import { initialSessionState } from "./session";
import { createSessionController } from "./sessionController";

const draft = addCriterion({ ...emptyDraft(), title: "T", story: "S", language: "en" }, "Criterion one");

function setup(scenario: ScenarioId, options: { delayMs?: number; maxWaitMs?: number } = {}) {
  const delayMs = options.delayMs ?? 100;
  const clock = createFakeClock();
  const store = createScenarioStore(scenario);
  const service = createFixtureReviewService({ clock, delayMs, getScenarioId: store.get });
  const reviewSpy = vi.spyOn(service, "review");
  const controller = createSessionController({
    service,
    clock,
    initialState: initialSessionState(draft),
    ...(options.maxWaitMs === undefined ? {} : { maxWaitMs: options.maxWaitMs }),
  });
  return { clock, store, controller, reviewSpy, delayMs };
}

async function flush() {
  for (let index = 0; index < 10; index += 1) {
    await Promise.resolve();
  }
}

/** Runs round 1 to a completed result and answers the first question. */
async function completedWithAnswer(scenario: ScenarioId = "completed-rich", options: { delayMs?: number; maxWaitMs?: number } = {}) {
  const ctx = setup(scenario, options);
  ctx.controller.submit();
  ctx.clock.advance(ctx.delayMs);
  await flush();
  ctx.controller.dispatch({ type: "review", action: { type: "set_answer", id: "Q-001", answer: "Use the lower rate." } });
  const state = ctx.controller.getState();
  if (state.phase !== "completed") {
    throw new Error("expected completed");
  }
  const clarified = buildClarifiedRequest(state.request, state.response, state.review);
  if (!clarified.ok) {
    throw new Error(clarified.message);
  }
  return { ...ctx, completed: state, clarified };
}

describe("W-33, W-35: session controller rounds", () => {
  it("W-33: round 2 uses the same service with the clarified request and the same timers", async () => {
    const { clock, controller, reviewSpy, clarified, completed } = await completedWithAnswer();
    expect(reviewSpy).toHaveBeenCalledTimes(1);

    controller.startNextRound(clarified.request);
    expect(controller.getState()).toMatchObject({ phase: "processing", round: 2 });
    expect(reviewSpy).toHaveBeenCalledTimes(2);
    expect(reviewSpy.mock.calls[1]?.[0]).toEqual({
      ...clarified.request,
      mode: "analysis",
      round: 2,
      askedQuestions: collectAskedQuestions([], completed.response),
    });
    expect(reviewSpy.mock.calls[1]?.[0].context).toContain("Use the lower rate.");
    expect(clock.pendingTimers()).toBeGreaterThan(0);

    clock.advance(100);
    await flush();
    const state = controller.getState();
    expect(state).toMatchObject({ phase: "completed", round: 2 });
    expect(state.phase === "completed" && state.previousCounts).toEqual(
      summarizeCounts(completed.request, completed.response),
    );
    expect(clock.pendingTimers()).toBe(0);
  });

  it("W-35: a second start while processing does not call the service again", async () => {
    const { controller, reviewSpy, clarified } = await completedWithAnswer();
    controller.startNextRound(clarified.request);
    controller.startNextRound(clarified.request);
    expect(reviewSpy).toHaveBeenCalledTimes(2);
  });

  it("AC-W16: never calls the service for a request over the technical context limit", async () => {
    const { controller, reviewSpy } = await completedWithAnswer();
    controller.startNextRound(makeRequest({ context: "x".repeat(CLARIFIED_CONTEXT_LIMIT + 1) }));
    expect(controller.getState().phase).toBe("completed");
    expect(reviewSpy).toHaveBeenCalledTimes(1);
  });

  it("W-35: cancelling the round aborts the call and brings back the previous result", async () => {
    const { clock, controller, clarified, completed } = await completedWithAnswer("completed-rich", { delayMs: 1000 });
    controller.startNextRound(clarified.request);
    clock.advance(500);
    controller.cancel();
    const state = controller.getState();
    expect(state.phase).toBe("completed");
    expect(state.phase === "completed" && state.review).toBe(completed.review);
    expect(state).toMatchObject({ round: 1 });
    expect(clock.pendingTimers()).toBe(0);

    clock.advance(10_000);
    await flush();
    expect(controller.getState()).toBe(state);
  });

  it("W-35: a failed round retries with the same request; cancelling the retry brings back the previous result", async () => {
    const { clock, store, controller, reviewSpy, clarified, completed } = await completedWithAnswer();
    store.set("failed-retryable");
    controller.startNextRound(clarified.request);
    clock.advance(100);
    await flush();
    expect(controller.getState()).toMatchObject({ phase: "failed", round: 2 });

    store.set("completed-es");
    controller.retry();
    expect(reviewSpy).toHaveBeenCalledTimes(3);
    expect(reviewSpy.mock.calls[2]?.[0]).toEqual({
      ...clarified.request,
      mode: "analysis",
      round: 2,
      askedQuestions: collectAskedQuestions([], completed.response),
    });
    controller.cancel();
    const state = controller.getState();
    expect(state.phase === "completed" && state.review).toBe(completed.review);
    expect(clock.pendingTimers()).toBe(0);
  });

  it("W-35: from a failed round the user can go back to the previous result", async () => {
    const { clock, store, controller, clarified, completed } = await completedWithAnswer();
    store.set("failed-permanent");
    controller.startNextRound(clarified.request);
    clock.advance(100);
    await flush();
    expect(controller.getState()).toMatchObject({ phase: "failed", round: 2, error: { retryable: false } });

    controller.dispatch({ type: "back_to_input" });
    const state = controller.getState();
    expect(state).toMatchObject({ phase: "completed", round: 1 });
    expect(state.phase === "completed" && state.review).toBe(completed.review);
  });

  it("W-08: the hard stop also applies to a round", async () => {
    const { clock, store, controller, clarified } = await completedWithAnswer("completed-rich", { maxWaitMs: 5000 });
    store.set("hang");
    controller.startNextRound(clarified.request);
    clock.advance(5000);
    await flush();
    expect(controller.getState()).toMatchObject({ phase: "failed", round: 2, error: { code: "timeout", retryable: true } });
    expect(clock.pendingTimers()).toBe(0);
  });

  it("W-35: a stale response of a cancelled round does not overwrite a newer one", async () => {
    const { clock, store, controller, clarified } = await completedWithAnswer("completed-rich", { delayMs: 1000 });
    controller.startNextRound(clarified.request);
    clock.advance(500);
    controller.cancel();
    store.set("failed-permanent");
    controller.startNextRound(clarified.request);
    clock.advance(1000);
    await flush();
    expect(controller.getState()).toMatchObject({ phase: "failed", round: 2, error: { code: "ica_bad_request" } });
  });

  it("W-35: new review resets the round to 1", async () => {
    const { clock, controller, clarified } = await completedWithAnswer();
    controller.startNextRound(clarified.request);
    clock.advance(100);
    await flush();
    expect(controller.getState()).toMatchObject({ phase: "completed", round: 2 });

    controller.newReview();
    expect(controller.getState()).toMatchObject({ phase: "input", round: 1, previousCounts: null });
  });
});
