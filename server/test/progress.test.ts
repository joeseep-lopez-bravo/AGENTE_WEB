import { describe, expect, it } from "vitest";
import type { CaseResult, RunEvent } from "@hackaton/qa-agent";
import { applyEvent, initialProgress } from "../src/runs/progress.js";

const testCase = {
  id: "TC-001",
  title: "Search",
  sourceRefs: [{ kind: "story" }],
  technique: "acceptance_criteria_based",
  techniqueRationale: "x",
  type: "positive",
  priority: "high",
  preconditions: [],
  testData: [],
  steps: ["Search", "Check"],
  expectedResult: "Listed",
  missingInformation: [],
  assumptionIds: [],
  reviewStatus: "proposed",
} as never;

describe("progress carries the action names (X-67, X-69)", () => {
  it("keeps the action of a live step, including dismiss_overlay, scroll and a refused give_up note", () => {
    let progress = initialProgress([testCase], false);
    const events: RunEvent[] = [
      { type: "step_started", caseId: "TC-001", index: 1, advances: "obstacle", action: "dismiss_overlay", description: "Dismiss the dialog or overlay", reason: "Cierro el aviso." },
      { type: "step_finished", caseId: "TC-001", index: 1, status: "ok", observed: "Strategy used: Escape closed the dialog." },
      { type: "step_started", caseId: "TC-001", index: 2, advances: "obstacle", action: "give_up", description: "The agent wanted to give up", reason: "No puedo." },
      { type: "step_finished", caseId: "TC-001", index: 2, status: "refused", observed: "Refused (1 of 2): try another way." },
      { type: "step_started", caseId: "TC-001", index: 3, advances: 1, action: "scroll", description: "Scroll down", reason: "Busco más abajo." },
    ];
    for (const event of events) progress = applyEvent(progress, event);
    const steps = progress.cases[0]!.steps;
    expect(steps.map((step) => `${step.action}:${step.status}`)).toEqual(["dismiss_overlay:ok", "give_up:refused", "scroll:running"]);
    expect(steps[1]!.observed).toContain("Refused");
  });

  it("the final trace keeps the action too, and a note has no screenshot", () => {
    const result = {
      caseId: "TC-001",
      title: "Search",
      verdict: "blocked",
      reason: "No pude seguir.",
      trace: [
        { index: 1, advances: "obstacle", action: "give_up", description: "The agent wanted to give up", reason: "No puedo.", status: "refused", durationMs: 0, observed: "Refused (1 of 2)." },
        { index: 2, advances: "obstacle", action: "dismiss_overlay", description: "Dismiss the dialog or overlay", reason: "Cierro.", status: "ok", durationMs: 40, screenshot: "dismiss-1.jpg", step: { action: "dismiss_overlay", advances: "obstacle" } },
      ],
      reached: 0,
      totalSteps: 2,
      durationMs: 100,
    } as unknown as CaseResult;
    const progress = applyEvent(initialProgress([testCase], false), { type: "case_finished", caseId: "TC-001", result });
    const steps = progress.cases[0]!.steps;
    expect(steps.map((step) => step.action)).toEqual(["give_up", "dismiss_overlay"]);
    expect(steps[0]!.screenshot).toBeUndefined();
    expect(steps[1]!.screenshot).toBe("dismiss-1.jpg");
  });
});
