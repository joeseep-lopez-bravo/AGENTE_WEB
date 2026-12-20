import { describe, expect, it, vi } from "vitest";
import { createFakeClock } from "../../../test/fakeClock";
import { serviceOf } from "../../../test/services";
import { createFixtureReviewService } from "../adapters/fixtureReviewService";
import { createScenarioStore, type ScenarioId } from "../adapters/scenarios";
import { addCriterion, emptyDraft } from "../domain/input";
import { MAX_WAIT_MS, initialSessionState } from "./session";
import { createSessionController } from "./sessionController";
import type { ReviewService } from "./ports";

const draft = addCriterion({ ...emptyDraft(), title: "T", story: "S" }, "Criterion one");

function setup(scenario: ScenarioId, delayMs = 100) {
  const clock = createFakeClock();
  const store = createScenarioStore(scenario);
  const service = createFixtureReviewService({ clock, delayMs, getScenarioId: store.get });
  const reviewSpy = vi.spyOn(service, "review");
  const controller = createSessionController({
    service,
    clock,
    initialState: initialSessionState(draft),
  });
  return { clock, store, controller, reviewSpy };
}

/** Lets promise continuations run without involving real timers. */
async function flush() {
  for (let index = 0; index < 10; index += 1) {
    await Promise.resolve();
  }
}

describe("session controller", () => {
  it("runs a review from submit to completed, and calls the service once", async () => {
    const { clock, controller, reviewSpy } = setup("completed-rich");
    controller.submit();
    controller.submit();
    expect(controller.getState().phase).toBe("processing");
    expect(reviewSpy).toHaveBeenCalledTimes(1);

    clock.advance(100);
    await flush();
    const state = controller.getState();
    expect(state.phase).toBe("completed");
    // CH-25: the first review asks for an analysis, so the result carries no test cases yet.
    expect(reviewSpy.mock.calls[0]?.[0].mode).toBe("analysis");
    expect(state.phase === "completed" && state.response).toMatchObject({ mode: "analysis", testCases: [] });
    expect(clock.pendingTimers()).toBe(0);
  });

  it("notifies subscribers and stops after unsubscribe", async () => {
    const { clock, controller } = setup("blocked-authorization");
    const listener = vi.fn();
    const unsubscribe = controller.subscribe(listener);
    controller.submit();
    expect(listener).toHaveBeenCalledTimes(1);
    clock.advance(100);
    await flush();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(controller.getState().phase).toBe("blocked");
    unsubscribe();
    controller.dispatch({ type: "back_to_input" });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("cancels: aborts the call, clears the timer and keeps the draft (AC-W11)", async () => {
    const { clock, controller } = setup("completed-rich");
    controller.submit();
    controller.cancel();
    expect(controller.getState().phase).toBe("input");
    expect(controller.getState().draft).toBe(draft);
    expect(clock.pendingTimers()).toBe(0);

    clock.advance(10_000);
    await flush();
    expect(controller.getState().phase).toBe("input");
  });

  it("ignores a response that arrives after cancel and resubmit", async () => {
    const { clock, store, controller } = setup("completed-rich", 1000);
    controller.submit();
    clock.advance(500);
    controller.cancel();
    store.set("failed-permanent");
    controller.submit();
    clock.advance(1000);
    await flush();
    expect(controller.getState()).toMatchObject({ phase: "failed", error: { code: "ica_bad_request" } });
  });

  it("stops waiting after 7 minutes and shows a retryable failure (W-08)", async () => {
    const { clock, controller } = setup("hang");
    controller.submit();
    clock.advance(MAX_WAIT_MS - 1);
    await flush();
    expect(controller.getState().phase).toBe("processing");

    clock.advance(1);
    await flush();
    expect(controller.getState()).toMatchObject({ phase: "failed", error: { code: "timeout", retryable: true } });
    expect(clock.pendingTimers()).toBe(0);
  });

  it("retries a retryable failure with the same request (AC-W4)", async () => {
    const { clock, store, controller, reviewSpy } = setup("failed-retryable");
    controller.submit();
    clock.advance(100);
    await flush();
    expect(controller.getState()).toMatchObject({ phase: "failed", error: { retryable: true } });

    store.set("completed-rich");
    controller.retry();
    clock.advance(100);
    await flush();
    expect(controller.getState().phase).toBe("completed");
    expect(reviewSpy).toHaveBeenCalledTimes(2);
    expect(reviewSpy.mock.calls[1]?.[0]).toEqual(reviewSpy.mock.calls[0]?.[0]);
  });

  it("shows a non-conforming response as a failure (AC-W5)", async () => {
    const { clock, controller } = setup("invalid-contract");
    controller.submit();
    clock.advance(100);
    await flush();
    const state = controller.getState();
    expect(state).toMatchObject({ phase: "failed", error: { code: "invalid_response", retryable: false } });
    expect(state).not.toHaveProperty("response");
  });

  it("maps an unreachable service to a retryable failure", async () => {
    const { clock, controller } = setup("service-unreachable");
    controller.submit();
    clock.advance(100);
    await flush();
    expect(controller.getState()).toMatchObject({ phase: "failed", error: { code: "service_unreachable", retryable: true } });
  });

  it("never calls the service for an invalid draft (AC-W2)", () => {
    const clock = createFakeClock();
    const service: ReviewService = serviceOf(vi.fn());
    const controller = createSessionController({ service, clock });
    controller.submit();
    expect(service.review).not.toHaveBeenCalled();
    expect(controller.getState()).toMatchObject({ phase: "input", showErrors: true });
  });

  it("dispose aborts the in-flight call", async () => {
    const { clock, controller } = setup("hang");
    controller.submit();
    controller.dispose();
    expect(clock.pendingTimers()).toBe(0);
  });
});
