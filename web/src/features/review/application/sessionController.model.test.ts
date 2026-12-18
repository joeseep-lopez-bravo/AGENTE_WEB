import { describe, expect, it, vi } from "vitest";
import type { ImproveRequest, ReviewRequest, VerifyRequest } from "@contract";
import { createFakeClock } from "../../../test/fakeClock";
import { createFixtureReviewService } from "../adapters/fixtureReviewService";
import { createScenarioStore } from "../adapters/scenarios";
import { buildClarifiedRequest } from "../domain/clarifications";
import { addCriterion, emptyDraft } from "../domain/input";
import type { ModelCatalog } from "../domain/models";
import { createModelChoice } from "./modelChoice";
import { initialSessionState } from "./session";
import { createSessionController } from "./sessionController";

const DELAY_MS = 100;
const draft = addCriterion({ ...emptyDraft(), title: "T", story: "S", language: "en" }, "Criterion one");
const CATALOG: ModelCatalog = {
  default: "model-a",
  models: [
    { id: "model-a", label: "Model A", validated: true },
    { id: "model-b", label: "Model B", validated: true },
    { id: "model-c", label: "Model C", validated: false },
  ],
};

async function flush() {
  for (let index = 0; index < 10; index += 1) {
    await Promise.resolve();
  }
}

function setup(options: { catalog?: ModelCatalog | null } = {}) {
  const clock = createFakeClock();
  const service = createFixtureReviewService({ clock, delayMs: DELAY_MS, getScenarioId: createScenarioStore("completed-rich").get });
  const review = vi.spyOn(service, "review");
  const improve = vi.spyOn(service, "improve");
  const verify = vi.spyOn(service, "verify");
  const modelChoice = createModelChoice();
  modelChoice.setCatalog(options.catalog === undefined ? CATALOG : options.catalog);
  const controller = createSessionController({ service, clock, modelChoice, initialState: initialSessionState(draft) });
  const settle = async () => {
    clock.advance(DELAY_MS);
    await flush();
  };
  const reviewModels = () => review.mock.calls.map(([request]) => (request as ReviewRequest).model);
  return { controller, modelChoice, review, improve, verify, settle, reviewModels };
}

type Setup = ReturnType<typeof setup>;

async function reachAnsweredResult(ctx: Setup) {
  ctx.controller.submit();
  await ctx.settle();
  ctx.controller.dispatch({ type: "review", action: { type: "set_answer", id: "Q-001", answer: "Use the lower rate." } });
}

describe("the chosen model reaches every step (M-07, AC-M4)", () => {
  it("sends no model at all when none was chosen or the default is chosen", async () => {
    const ctx = setup();
    await reachAnsweredResult(ctx);
    ctx.controller.startImprovement();
    await ctx.settle();
    await ctx.settle();
    ctx.modelChoice.select("model-a");
    ctx.controller.generateCases("provisional");
    await ctx.settle();

    for (const [request] of ctx.review.mock.calls) {
      expect("model" in (request as ReviewRequest)).toBe(false);
    }
    expect("model" in (ctx.improve.mock.calls[0]?.[0] as ImproveRequest).original).toBe(false);
    expect("model" in (ctx.verify.mock.calls[0]?.[0] as VerifyRequest).original).toBe(false);
  });

  it("sends no model when there is no catalog, whatever was selected", async () => {
    const ctx = setup({ catalog: null });
    ctx.modelChoice.select("model-b");
    ctx.controller.submit();
    expect(ctx.reviewModels()).toEqual([undefined]);
  });

  it("carries the model in the first review, round 2, the improved story, improve, verify and cases", async () => {
    const ctx = setup();
    ctx.modelChoice.select("model-b");

    ctx.controller.submit();
    expect(ctx.reviewModels()).toEqual(["model-b"]);
    await ctx.settle();
    ctx.controller.dispatch({ type: "review", action: { type: "set_answer", id: "Q-001", answer: "Use the lower rate." } });
    const completed = ctx.controller.getState();
    if (completed.phase !== "completed") throw new Error("expected completed");
    const clarified = buildClarifiedRequest(completed.request, completed.response, completed.review);
    if (!clarified.ok) throw new Error(clarified.message);

    ctx.controller.startNextRound(clarified.request);
    expect(ctx.reviewModels()).toEqual(["model-b", "model-b"]);
    await ctx.settle();
    ctx.controller.dispatch({ type: "review", action: { type: "set_answer", id: "Q-001", answer: "Use the lower rate." } });

    ctx.controller.startImprovement();
    expect((ctx.improve.mock.calls[0]?.[0] as ImproveRequest).original.model).toBe("model-b");
    await ctx.settle();
    expect((ctx.verify.mock.calls[0]?.[0] as VerifyRequest).original.model).toBe("model-b");
    await ctx.settle();

    ctx.controller.reviewImprovedStory();
    expect(ctx.reviewModels()).toEqual(["model-b", "model-b", "model-b"]);
    await ctx.settle();

    ctx.controller.generateCases("provisional");
    expect(ctx.reviewModels()).toEqual(["model-b", "model-b", "model-b", "model-b"]);
    expect(ctx.review.mock.calls[3]?.[0]).toMatchObject({ mode: "cases" });
    await ctx.settle();
    expect(ctx.controller.getState().phase).toBe("completed");
  });

  it("keeps the request of the session free of the model: it lives at the service boundary", async () => {
    const ctx = setup();
    ctx.modelChoice.select("model-b");
    ctx.controller.submit();
    await ctx.settle();
    const state = ctx.controller.getState();
    expect(state.phase === "completed" && "model" in state.request).toBe(false);
  });

  it("keeps the choice through 'Nueva revisión'", async () => {
    const ctx = setup();
    ctx.modelChoice.select("model-b");
    ctx.controller.submit();
    await ctx.settle();
    ctx.controller.newReview();
    expect(ctx.controller.getState().phase).toBe("input");
    expect(ctx.modelChoice.getState().selected).toBe("model-b");

    ctx.controller.dispatch({ type: "draft_changed", draft });
    ctx.controller.submit();
    expect(ctx.reviewModels()).toEqual(["model-b", "model-b"]);
  });
});

describe("changing the model in a result (M-07, AC-M5)", () => {
  it("applies to the next step only: earlier results keep the model that produced them", async () => {
    const ctx = setup();
    ctx.modelChoice.select("model-b");
    await reachAnsweredResult(ctx);
    ctx.controller.startImprovement();
    await ctx.settle();
    await ctx.settle();
    const improved = ctx.controller.getState();
    if (improved.phase !== "completed") throw new Error("expected completed");
    expect(improved.response.meta.model).toBe("model-b");
    expect(improved.chain.improvement?.improved.meta.model).toBe("model-b");
    expect(improved.chain.improvement?.verification).toMatchObject({ status: "verified", meta: { model: "model-b" } });

    ctx.modelChoice.select("model-c");
    expect(ctx.controller.getState()).toBe(improved);

    ctx.controller.generateCases("provisional");
    expect(ctx.reviewModels().at(-1)).toBe("model-c");
    await ctx.settle();
    const withCases = ctx.controller.getState();
    if (withCases.phase !== "completed") throw new Error("expected completed");
    expect(withCases.chain.cases?.meta.model).toBe("model-c");
    expect(withCases.response.meta.model).toBe("model-b");
    expect(withCases.chain.improvement?.improved.meta.model).toBe("model-b");
  });

  it("uses the model of the moment for a retry", async () => {
    const ctx = setup();
    ctx.modelChoice.select("model-b");
    ctx.controller.submit();
    ctx.modelChoice.select("model-c");
    ctx.controller.cancel();
    ctx.controller.submit();
    expect(ctx.reviewModels()).toEqual(["model-b", "model-c"]);
  });
});
