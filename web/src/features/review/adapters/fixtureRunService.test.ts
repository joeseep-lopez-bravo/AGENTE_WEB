import { describe, expect, it } from "vitest";
import { createFakeClock } from "../../../test/fakeClock";
import { makeTestCase } from "../../../test/builders";
import { RunSnapshotSchema, type RunSnapshot, type StartRunRequest } from "../domain/execution";
import { createFixtureRunService } from "./fixtureRunService";

const request = (count: number): StartRunRequest => ({
  baseUrl: "https://www.saucedemo.com/",
  cases: Array.from({ length: count }, (_, index) => makeTestCase(`TC-00${index + 1}`)),
  testData: [{ name: "usuario", value: "SENTINEL-VALUE" }],
  headed: true,
  dataAuthorization: { classification: "synthetic" },
});

async function start(count: number) {
  const clock = createFakeClock(0);
  const service = createFixtureRunService({ clock });
  const started = await service.startRun(request(count), new AbortController().signal);
  if (!started.ok) throw new Error("the fixture refused the run");
  const read = async (): Promise<RunSnapshot> => {
    const outcome = await service.getRun(started.runId, new AbortController().signal);
    if (!outcome.ok) throw new Error("not found");
    return outcome.run;
  };
  return { clock, service, runId: started.runId, read };
}

describe("fixture run service (development scenarios)", () => {
  it("shows an adaptive run that advances with the clock, and every snapshot is valid for the application", async () => {
    const { clock, read } = await start(5);
    const seen: RunSnapshot[] = [await read()];
    for (let second = 0; second < 25; second += 1) {
      clock.advance(1000);
      seen.push(await read());
    }
    expect(seen.every((snapshot) => RunSnapshotSchema.safeParse(snapshot).success)).toBe(true);
    expect(seen[0]).toMatchObject({ status: "running", progress: { exploration: "pending" } });

    const last = seen.at(-1)!;
    expect(last.status).toBe("completed");
    // One passes, one fails its check, one drifts, the budget ends the fourth and blocks the fifth.
    expect(last.progress.cases.map((item) => item.status)).toEqual(["passed", "failed", "blocked", "blocked", "blocked"]);
    expect(last.result?.totals).toEqual({ passed: 1, failed: 1, blocked: 3 });
    expect(last.result).toMatchObject({ budgetExhausted: true, tokenBudget: 60_000, usage: { totalTokens: 78_000 }, modelCalls: 26 });
    expect(last.result!.cases[3]!.reason).toContain("token budget");
    expect(last.result!.cases[4]!.reason).toContain("token budget");

    // The drifting case acts nine times and never gets past the first step; the guard stops it and keeps the trace.
    const drift = last.progress.cases[2]!;
    expect(drift).toMatchObject({ reached: 1, totalSteps: 2 });
    expect(drift.steps).toHaveLength(9);
    expect(drift.steps.every((step) => step.advances === 1 && step.status === "ok")).toBe(true);
    expect(last.result!.cases[2]).toMatchObject({ reached: 1, reason: expect.stringContaining("El agente no avanza hacia el caso") });

    // The passed case recovers a pop-up whose "×" has no role: the click by role fails, Escape changes nothing, the give-up
    // is refused with a note (never an action), and dismiss_overlay closes it. Then it searches and opens a product; an invented check is refused.
    const passed = last.progress.cases[0]!;
    expect(passed.steps.map((step) => step.status)).toEqual(["failed", "ok", "refused", "ok", "ok", "ok", "ok", "refused", "ok"]);
    expect(passed.steps.map((step) => step.advances)).toEqual(["obstacle", "obstacle", "obstacle", "obstacle", 1, 1, 2, 2, 2]);
    expect(passed.steps.map((step) => step.action)).toEqual(["click", "press", "give_up", "dismiss_overlay", "fill", "press", "click", "expect_visible", "expect_text"]);
    expect(passed.steps[0]).toMatchObject({ description: 'Click button "×"', reason: "Intento cerrar la ventana promocional con su botón «×»." });
    expect(passed.steps[3]).toMatchObject({ description: "Dismiss the dialog or overlay", observed: expect.stringContaining("Strategy used") });
    expect(last.result!.cases[0]!.trace[2]).not.toHaveProperty("step");
    expect(last.result!.cases[0]!.trace[2]).toMatchObject({ action: "give_up", status: "refused" });
    expect(passed.steps[6]!.description).toBe('Click link "Auriculares inalámbricos" #0');
    expect(passed.steps[7]!.observed).toContain("not in the case");
    // The searched product is not sold (X-72): the case is failed, with what the page showed.
    expect(last.result!.cases[1]!.failure).toMatchObject({ stepIndex: 4, screenshot: "TC-002-step-4-1.jpg", observed: expect.stringContaining("No encontramos productos") });

    // Every executed step has an image (X-54); a refused decision never ran and has none. Images arrive with the step.
    for (const item of last.progress.cases) {
      for (const step of item.steps) {
        expect(step.screenshot, `${item.caseId} step ${step.index}`).toBe(step.status === "refused" ? undefined : `${item.caseId}-step-${step.index}-1.jpg`);
      }
    }
    expect(last.result!.cases[0]!.trace.map((entry) => entry.screenshot)).toEqual(passed.steps.map((step) => step.screenshot));
    expect(seen.every((snapshot) => snapshot.progress.cases.every((item) => item.steps.every((step) => (step.status === "running" ? step.screenshot === undefined : true))))).toBe(true);

    // Steps appear one by one while the first case runs, each with its reason, and none is invented before it happens.
    const stepCounts = seen.map((snapshot) => snapshot.progress.cases[0]!.steps.length);
    expect(stepCounts).toEqual([...stepCounts].sort((a, b) => a - b));
    expect(new Set(stepCounts).size).toBeGreaterThan(3);
    expect(seen.some((snapshot) => snapshot.progress.cases[0]!.steps.some((step) => step.status === "running"))).toBe(true);
    expect(seen[0]!.progress.cases[0]!.steps).toEqual([]);
    // The reached step grows live and never goes back.
    const reached = seen.map((snapshot) => snapshot.progress.cases[0]!.reached);
    expect(reached).toEqual([...reached].sort((a, b) => a - b));
    expect(Math.max(...reached)).toBe(2);
  });

  it("cancelling freezes the run: the case in progress is blocked and the rest never starts", async () => {
    const { clock, service, runId, read } = await start(5);
    clock.advance(3000);
    const answer = await service.cancelRun(runId, new AbortController().signal);
    expect(answer).toMatchObject({ ok: true, run: { status: "cancelled", result: { status: "cancelled", budgetExhausted: false } } });
    clock.advance(60_000);
    const after = await read();
    expect(after.status).toBe("cancelled");
    expect(after.progress.cases.map((item) => item.status)).toEqual(["blocked", "pending", "pending", "pending", "pending"]);
    expect(after.result!.cases.map((item) => item.verdict)).toEqual(["blocked"]);
    expect(after.result!.cases[0]!.trace.length).toBeGreaterThan(0);
    expect(RunSnapshotSchema.safeParse(after).success).toBe(true);
  });

  it("with fewer than four cases the budget is not reached", async () => {
    const { clock, read } = await start(3);
    clock.advance(30_000);
    const last = await read();
    expect(last.result).toMatchObject({ budgetExhausted: false, totals: { passed: 1, failed: 1, blocked: 1 } });
  });

  it("does not keep the test data values, and answers not_found for an unknown run", async () => {
    const { service, runId, read } = await start(1);
    expect(JSON.stringify(await read())).not.toContain("SENTINEL-VALUE");
    expect(await service.getRun("0".repeat(32), new AbortController().signal)).toEqual({ ok: false, kind: "not_found" });
    expect(runId).toMatch(/^[a-f0-9]{32}$/);
  });
});
