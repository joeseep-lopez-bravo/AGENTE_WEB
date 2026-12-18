import { describe, expect, it } from "vitest";
import { createFakeClock } from "../../../test/fakeClock";
import { makeTestCase } from "../../../test/builders";
import { RUN_ID, makeCaseProgress, makeFinishedSnapshot, makeRunSnapshot, makeStepProgress, scriptedRunService, type ScriptedRunService } from "../../../test/runService";
import { CONNECTION_LOST_MESSAGE, RUN_FORGOTTEN_MESSAGE, type RunSnapshot, type StepProgress } from "../domain/execution";
import { createModelChoice } from "./modelChoice";
import { createRunController, type RunStartInput } from "./runController";

const SENTINEL = "Zq7-SENTINEL-value";
const input: RunStartInput = {
  baseUrl: "https://www.saucedemo.com/",
  cases: [makeTestCase("TC-001")],
  testData: [{ name: "clave", value: SENTINEL }],
  headed: true,
  dataAuthorization: { classification: "synthetic" },
};

/** Lets the promises of the service settle: nothing here uses real timers. */
const settle = async () => {
  for (let turn = 0; turn < 12; turn += 1) {
    await Promise.resolve();
  }
};

function setup(service: ScriptedRunService) {
  const clock = createFakeClock(0);
  const controller = createRunController({ service, clock });
  const advance = async (ms: number) => {
    clock.advance(ms);
    await settle();
  };
  return { clock, controller, advance };
}

async function running(service: ScriptedRunService) {
  const harness = setup(service);
  harness.controller.openConfig();
  await settle();
  harness.controller.start(input);
  await settle();
  return harness;
}

/** A run whose agent has taken `done` steps so far: steps are appended as it decides them (X-46). */
const withSteps = (done: number): RunSnapshot => {
  const steps: StepProgress[] = Array.from({ length: done }, (_, offset) => makeStepProgress(offset + 1, "ok", { description: `paso ${offset + 1}` }));
  return makeRunSnapshot({ progress: { totalCases: 1, exploration: "ok", pagesExplored: 1, cases: [makeCaseProgress("TC-001", "running", { steps })] } });
};

describe("run controller: opening the form and starting (X-21)", () => {
  it("goes idle -> configuring -> starting -> running, loading the config once", async () => {
    const service = scriptedRunService({ getRun: () => ({ ok: true, run: makeRunSnapshot() }) });
    const { controller } = setup(service);
    expect(controller.getState().phase).toBe("idle");

    controller.openConfig();
    expect(controller.getState()).toMatchObject({ phase: "configuring", config: { status: "loading" } });
    await settle();
    expect(controller.getState().config).toMatchObject({ status: "ready" });

    controller.start(input);
    expect(controller.getState()).toMatchObject({ phase: "starting", view: { runId: null, baseUrl: input.baseUrl } });
    await settle();
    expect(controller.getState()).toMatchObject({ phase: "running", view: { runId: RUN_ID } });

    controller.reset();
    controller.openConfig();
    await settle();
    expect(service.getConfigCalls).toBe(1);
  });

  it("adds the chosen model at the boundary and only then", async () => {
    const service = scriptedRunService();
    const modelChoice = createModelChoice();
    modelChoice.setCatalog({ default: "a", models: [{ id: "a", label: "A", validated: true }, { id: "b", label: "B", validated: true }] });
    modelChoice.select("b");
    const controller = createRunController({ service, clock: createFakeClock(0), modelChoice });
    controller.openConfig();
    controller.start(input);
    await settle();
    expect(service.startRequests[0]).toMatchObject({ model: "b" });
    controller.dispose();
  });

  it.each([
    ["a refusal of the server", { ok: false, kind: "rejected", status: 409, message: "Ya hay una ejecución en curso." } as const, "Ya hay una ejecución en curso."],
    ["a server that cannot be reached", { ok: false, kind: "unreachable" } as const, "No se pudo contactar con el servidor"],
    ["an answer it cannot use", { ok: false, kind: "invalid_response" } as const, "no entiende"],
  ])("goes back to the form with the message for %s, and starts no polling", async (_name, start, text) => {
    const service = scriptedRunService({ start });
    const { controller, clock } = setup(service);
    controller.openConfig();
    controller.start(input);
    await settle();
    expect(controller.getState()).toMatchObject({ phase: "configuring", view: null });
    expect(controller.getState().startError).toContain(text);
    expect(clock.pendingTimers()).toBe(0);
    expect(service.getRunCalls).toHaveLength(0);
  });

  it("does not start a second run while one is going on, or open the form then", async () => {
    const service = scriptedRunService();
    const { controller } = await running(service);
    controller.start(input);
    controller.openConfig();
    await settle();
    expect(service.startRequests).toHaveLength(1);
    expect(controller.getState().phase).toBe("running");
  });
});

describe("run controller: polling (X-19, AC-X11)", () => {
  it("polls once a second and shows each step as soon as the server reports it", async () => {
    const service = scriptedRunService({ getRun: (call) => ({ ok: true, run: withSteps(Math.min(call - 1, 3)) }) });
    const { controller, advance } = await running(service);
    const done = () => controller.getState().view?.run?.progress.cases[0]?.steps.filter((step) => step.status === "ok").length;

    expect(service.getRunCalls).toHaveLength(1);
    expect(done()).toBe(0);
    await advance(999);
    expect(service.getRunCalls).toHaveLength(1);
    await advance(1);
    expect(done()).toBe(1);
    await advance(1000);
    expect(done()).toBe(2);
    await advance(1000);
    expect(done()).toBe(3);
    expect(service.getRunCalls).toHaveLength(4);
    controller.dispose();
  });

  it("stops polling when the run ends", async () => {
    const service = scriptedRunService({ getRun: (call) => ({ ok: true, run: call < 3 ? makeRunSnapshot() : makeFinishedSnapshot() }) });
    const { controller, advance, clock } = await running(service);
    await advance(1000);
    await advance(1000);
    expect(controller.getState()).toMatchObject({ phase: "finished", view: { run: { status: "completed" } } });
    expect(clock.pendingTimers()).toBe(0);
    await advance(10_000);
    expect(service.getRunCalls).toHaveLength(3);
  });

  it("stops at once when the controller is disposed, aborting the call in flight", async () => {
    const signals: AbortSignal[] = [];
    const service = scriptedRunService();
    (service.getRun as unknown as { mockImplementation: (fn: (id: string, signal: AbortSignal) => Promise<never>) => void }).mockImplementation(
      (_id, signal) => {
        signals.push(signal);
        return new Promise<never>(() => undefined);
      },
    );
    const { controller, clock } = await running(service);
    expect(signals).toHaveLength(1);
    controller.dispose();
    expect(signals[0]!.aborted).toBe(true);
    expect(clock.pendingTimers()).toBe(0);
  });

  it("ignores a late answer from a poll that was stopped", async () => {
    let release: (outcome: { ok: true; run: RunSnapshot }) => void = () => undefined;
    const service = scriptedRunService();
    (service.getRun as unknown as { mockImplementation: (fn: () => Promise<unknown>) => void }).mockImplementation(
      () => new Promise((resolve) => (release = resolve as typeof release)),
    );
    const { controller } = await running(service);
    controller.reset();
    release({ ok: true, run: makeFinishedSnapshot() });
    await settle();
    expect(controller.getState().phase).toBe("idle");
  });
});

describe("run controller: a connection that fails", () => {
  it("says the connection was lost after 3 failed polls in a row, stops, and resumes the same run on retry", async () => {
    const script: Array<"fail" | "ok"> = ["fail", "fail", "fail", "ok"];
    const service = scriptedRunService({
      getRun: (call) => (script[call - 1] === "ok" ? { ok: true, run: makeRunSnapshot({ durationMs: 4000 }) } : { ok: false, kind: "unreachable" }),
    });
    const { controller, advance, clock } = await running(service);
    await advance(1000);
    expect(controller.getState().view).toMatchObject({ connection: "ok", failedPolls: 2 });
    await advance(1000);
    expect(controller.getState().view).toMatchObject({ connection: "lost", failedPolls: 3 });
    expect(controller.getState().phase).toBe("running");
    expect(clock.pendingTimers()).toBe(0);
    await advance(10_000);
    expect(service.getRunCalls).toHaveLength(3);
    expect(CONNECTION_LOST_MESSAGE).toContain("Perdí la conexión con el servidor");

    controller.retryConnection();
    await settle();
    expect(service.getRunCalls).toEqual([RUN_ID, RUN_ID, RUN_ID, RUN_ID]);
    expect(controller.getState().view).toMatchObject({ connection: "ok", failedPolls: 0, run: { durationMs: 4000 } });
    expect(clock.pendingTimers()).toBe(1);
    controller.dispose();
  });

  it("counts only failures in a row: a good answer clears the count", async () => {
    const script: Array<"fail" | "ok"> = ["fail", "fail", "ok", "fail", "fail", "ok"];
    const service = scriptedRunService({
      getRun: (call) => (script[call - 1] === "ok" ? { ok: true, run: makeRunSnapshot() } : { ok: false, kind: "invalid_response" }),
    });
    const { controller, advance } = await running(service);
    for (let second = 0; second < 5; second += 1) {
      await advance(1000);
    }
    expect(controller.getState().view?.connection).toBe("ok");
    controller.dispose();
  });

  it("ends the run with a message when the server no longer knows it", async () => {
    const service = scriptedRunService({ getRun: (call) => (call === 1 ? { ok: true, run: withSteps(1) } : { ok: false, kind: "not_found" }) });
    const { controller, advance, clock } = await running(service);
    await advance(1000);
    expect(controller.getState()).toMatchObject({ phase: "finished", view: { problem: RUN_FORGOTTEN_MESSAGE } });
    // What was already on screen stays.
    expect(controller.getState().view?.run?.progress.cases[0]?.steps[0]?.status).toBe("ok");
    expect(clock.pendingTimers()).toBe(0);
  });
});

describe("run controller: cancel (X-15)", () => {
  it("stops the polling, asks the server to cancel and finishes with the partial result", async () => {
    const cancelled = makeRunSnapshot({ status: "cancelled", finishedAt: "2026-12-17T12:00:03.000Z" });
    const service = scriptedRunService({ cancel: { ok: true, run: cancelled } });
    const { controller, advance, clock } = await running(service);
    controller.cancel();
    expect(controller.getState().view?.cancelling).toBe(true);
    await settle();
    expect(service.cancelCalls).toEqual([RUN_ID]);
    expect(controller.getState()).toMatchObject({ phase: "finished", view: { cancelling: false, run: { status: "cancelled" } } });
    expect(clock.pendingTimers()).toBe(0);
    await advance(5000);
    expect(service.getRunCalls).toHaveLength(1);
  });

  it("keeps polling when the server answered before the browser finished closing", async () => {
    const service = scriptedRunService({
      cancel: { ok: true, run: makeRunSnapshot() },
      getRun: (call) => ({ ok: true, run: call < 2 ? makeRunSnapshot() : makeRunSnapshot({ status: "cancelled" }) }),
    });
    const { controller, advance } = await running(service);
    controller.cancel();
    await settle();
    expect(controller.getState()).toMatchObject({ phase: "running", view: { cancelling: true } });
    await advance(1000);
    expect(controller.getState()).toMatchObject({ phase: "finished", view: { run: { status: "cancelled" } } });
  });

  it("says the connection was lost when the cancel did not reach the server, and lets the person retry", async () => {
    const service = scriptedRunService({ cancel: { ok: false, kind: "unreachable" } });
    const { controller } = await running(service);
    controller.cancel();
    await settle();
    expect(controller.getState()).toMatchObject({ phase: "running", view: { connection: "lost", cancelling: false } });
    controller.cancel();
    await settle();
    expect(service.cancelCalls).toHaveLength(2);
    controller.dispose();
  });

  it("forgets the run on reset, cancelling it on the server as a best effort", async () => {
    const service = scriptedRunService();
    const { controller, clock } = await running(service);
    controller.reset();
    expect(controller.getState()).toMatchObject({ phase: "idle", view: null });
    await settle();
    expect(service.cancelCalls).toEqual([RUN_ID]);
    expect(clock.pendingTimers()).toBe(0);
  });
});

describe("run controller: test data never stays (X-27)", () => {
  it("sends the values in the one start request and keeps them in no state at any point", async () => {
    const service = scriptedRunService({ getRun: (call) => ({ ok: true, run: call < 3 ? makeRunSnapshot() : makeFinishedSnapshot() }) });
    const { controller, advance } = setup(service);
    const snapshots: string[] = [];
    controller.subscribe(() => snapshots.push(JSON.stringify(controller.getState())));
    controller.openConfig();
    controller.start(input);
    await settle();
    await advance(1000);
    await advance(1000);

    expect(service.startRequests).toHaveLength(1);
    expect(service.startRequests[0]!.testData).toEqual([{ name: "clave", value: SENTINEL }]);
    expect(snapshots.length).toBeGreaterThan(3);
    expect(snapshots.join("\n")).not.toContain(SENTINEL);
    expect(JSON.stringify(controller.getState())).not.toContain(SENTINEL);

    // A refused start keeps nothing either.
    const refused = scriptedRunService({ start: { ok: false, kind: "rejected", status: 400, message: "No." } });
    const other = setup(refused).controller;
    other.openConfig();
    other.start(input);
    await settle();
    expect(JSON.stringify(other.getState())).not.toContain(SENTINEL);
  });
});
