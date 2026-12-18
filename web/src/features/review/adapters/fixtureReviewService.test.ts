import { describe, expect, it } from "vitest";
import {
  ImproveResponseSchema,
  ReviewResponseSchema,
  VerifyResponseSchema,
  type CasesInput,
  type ImproveRequest,
  type VerifyRequest,
} from "@contract";
import { createFakeClock } from "../../../test/fakeClock";
import { makeRequest } from "../../../test/builders";
import { createFixtureReviewService } from "./fixtureReviewService";
import { SCENARIOS, SCENARIO_IDS, createScenarioStore, getScenario, isScenarioId, type ScenarioId } from "./scenarios";

const request = makeRequest();

describe("scenario registry (W-29)", () => {
  it("has the required scenarios with unique ids", () => {
    expect(new Set(SCENARIO_IDS).size).toBe(SCENARIO_IDS.length);
    expect([...SCENARIO_IDS]).toEqual(
      expect.arrayContaining([
        "completed-rich",
        "completed-es",
        "not-testable",
        "blocked-credentials",
        "blocked-authorization",
        "failed-retryable",
        "failed-permanent",
        "invalid-contract",
        "completed-unknown-expected",
        "hang",
      ]),
    );
    expect(isScenarioId("hang")).toBe(true);
    expect(isScenarioId("nope")).toBe(false);
  });

  it("holds the active scenario and notifies subscribers", () => {
    const store = createScenarioStore("completed-es");
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    expect(store.get()).toBe("completed-es");
    store.set("hang");
    store.set("hang");
    expect(store.get()).toBe("hang");
    expect(calls).toBe(1);
  });
});

describe("fixture review service", () => {
  it("answers after the simulated delay, not before", async () => {
    const clock = createFakeClock();
    const service = createFixtureReviewService({ clock, delayMs: 3000, getScenarioId: () => "failed-retryable" });
    let settled = false;
    const promise = service
      .review(request, { signal: new AbortController().signal })
      .then((body) => {
        settled = true;
        return body;
      });
    clock.advance(2999);
    await Promise.resolve();
    expect(settled).toBe(false);
    clock.advance(1);
    expect(ReviewResponseSchema.parse(await promise)).toMatchObject({ status: "failed" });
  });

  it("returns an independent copy on every call", async () => {
    const clock = createFakeClock();
    const service = createFixtureReviewService({ clock, delayMs: 0, getScenarioId: () => "completed-es" });
    const first = service.review(request, { signal: new AbortController().signal });
    clock.advance(0);
    const second = service.review(request, { signal: new AbortController().signal });
    clock.advance(0);
    expect(await first).toEqual(await second);
    expect(await first).not.toBe(await second);
  });

  it("reads the scenario at call time", async () => {
    const clock = createFakeClock();
    const store = createScenarioStore("blocked-credentials");
    const service = createFixtureReviewService({ clock, delayMs: 1, getScenarioId: store.get });
    store.set("blocked-authorization");
    const pending = service.review(request, { signal: new AbortController().signal });
    clock.advance(1);
    expect(await pending).toMatchObject({ status: "blocked", reason: "authorization_missing" });
  });

  it("rejects with AbortError when aborted while waiting, and clears its timer", async () => {
    const clock = createFakeClock();
    const controller = new AbortController();
    const service = createFixtureReviewService({ clock, delayMs: 3000, getScenarioId: () => "completed-rich" });
    const pending = service.review(request, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(clock.pendingTimers()).toBe(0);
  });

  it("rejects immediately when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const service = createFixtureReviewService({
      clock: createFakeClock(),
      delayMs: 0,
      getScenarioId: () => "completed-rich",
    });
    await expect(service.review(request, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  });

  it("never settles in the hang scenario, but still honors abort", async () => {
    const clock = createFakeClock();
    const controller = new AbortController();
    const service = createFixtureReviewService({ clock, delayMs: 10, getScenarioId: () => "hang" });
    let settled = false;
    const pending = service.review(request, { signal: controller.signal }).catch(() => undefined).then(() => {
      settled = true;
    });
    clock.advance(10 * 60 * 1000);
    await Promise.resolve();
    expect(settled).toBe(false);
    controller.abort();
    await pending;
    expect(settled).toBe(true);
  });

  it("rejects like a network error in the unreachable scenario", async () => {
    const clock = createFakeClock();
    const service = createFixtureReviewService({ clock, delayMs: 1, getScenarioId: () => "service-unreachable" });
    const pending = service.review(request, { signal: new AbortController().signal });
    clock.advance(1);
    await expect(pending).rejects.toBeInstanceOf(TypeError);
  });

  it("W-33: answers a round-2 request, with a clarifications block in its context, like any other request", async () => {
    const clock = createFakeClock();
    const context = [
      "Existing context.",
      "",
      "Clarifications from the person responsible for the story:",
      "",
      "Answered questions",
      "- Question (AC-1): Is there a minimum order?",
      "  Answer: No minimum.",
    ].join("\n");
    const second = makeRequest({ context });
    const service = createFixtureReviewService({ clock, delayMs: 10, getScenarioId: () => "completed-rich" });
    const first = service.review(request, { signal: new AbortController().signal });
    const again = service.review(second, { signal: new AbortController().signal });
    clock.advance(10);
    const firstBody = ReviewResponseSchema.parse(await first);
    const secondBody = ReviewResponseSchema.parse(await again);
    expect(secondBody).toEqual(firstBody);
    expect(secondBody).toMatchObject({ status: "completed" });
  });

  it("exposes a request for each scenario", () => {
    for (const scenario of SCENARIOS) {
      expect(getScenario(scenario.id).request.title.length).toBeGreaterThan(0);
    }
  });
});

function serviceFor(scenario: ScenarioId) {
  const clock = createFakeClock();
  const service = createFixtureReviewService({ clock, delayMs: 1, getScenarioId: () => scenario });
  const settle = async <T>(call: Promise<T>): Promise<T> => {
    clock.advance(1);
    return call;
  };
  return { service, settle };
}

const signal = () => new AbortController().signal;
const esRequest = getScenario("completed-es").request;

describe("fixture review service honors the request mode (CH-20)", () => {
  it("answers an analysis request with the scenario's findings and no test cases", async () => {
    const { service, settle } = serviceFor("completed-rich");
    const body = ReviewResponseSchema.parse(await settle(service.review({ ...request, mode: "analysis" }, { signal: signal() })));
    expect(body).toMatchObject({ status: "completed", mode: "analysis", testCases: [] });
    expect(body.status === "completed" && body.findings.length).toBeGreaterThan(0);
  });

  it("answers a request without mode, or with mode full, as before", async () => {
    const { service, settle } = serviceFor("completed-rich");
    for (const mode of [undefined, "full" as const]) {
      const body = ReviewResponseSchema.parse(await settle(service.review(mode === undefined ? request : { ...request, mode }, { signal: signal() })));
      expect(body.status === "completed" && body.testCases).toHaveLength(17);
      expect(body.status === "completed" && body.mode).toBeUndefined();
    }
  });

  it("keeps a response that breaks the contract broken in analysis mode, and failures as failures", async () => {
    const invalid = serviceFor("invalid-contract");
    expect(ReviewResponseSchema.safeParse(await invalid.settle(invalid.service.review({ ...request, mode: "analysis" }, { signal: signal() }))).success).toBe(false);
    const failed = serviceFor("failed-retryable");
    expect(await failed.settle(failed.service.review({ ...request, mode: "analysis" }, { signal: signal() }))).toMatchObject({ status: "failed" });
  });

  const casesRequest = (input: Partial<CasesInput>) => ({
    ...request,
    mode: "cases" as const,
    casesInput: { closed: false, questions: [], findings: [], assumptions: [], openItems: [], ...input },
  });
  const ids = {
    questions: [{ id: "Q-001", text: "Which rule?", state: "unanswered" as const }],
    assumptions: [{ id: "A-001", statement: "An assumption.", sourceRef: { kind: "story" as const }, decision: "undecided" as const }],
  };

  it("a cases request for a closed story gets no provisional case", async () => {
    const { service, settle } = serviceFor("completed-rich");
    const body = ReviewResponseSchema.parse(await settle(service.review(casesRequest({ ...ids, closed: true }), { signal: signal() })));
    expect(body).toMatchObject({ status: "completed", mode: "cases", findings: [], questions: [] });
    if (body.status !== "completed") return;
    expect(body.testCases.length).toBeGreaterThan(0);
    expect(body.testCases.some((testCase) => testCase.provisional !== undefined || testCase.dependsOn !== undefined)).toBe(false);
  });

  it("a cases request for an open story marks cases provisional, citing ids that exist in the request", async () => {
    const { service, settle } = serviceFor("completed-rich");
    const body = ReviewResponseSchema.parse(await settle(service.review(casesRequest(ids), { signal: signal() })));
    if (body.status !== "completed") throw new Error("expected completed");
    const provisional = body.testCases.filter((testCase) => testCase.provisional === true);
    expect(provisional.length).toBeGreaterThan(0);
    for (const testCase of provisional) {
      expect(testCase.dependsOn?.length).toBeGreaterThan(0);
      for (const id of testCase.dependsOn ?? []) expect(["Q-001", "A-001"]).toContain(id);
    }
  });
});

describe("fixture improve and verify (CH-01, CH-05)", () => {
  const improveRequest: ImproveRequest = {
    original: esRequest,
    findings: [],
    questions: [
      { id: "Q-001", text: "¿Cuál es el mínimo?", state: "answered", answer: "No hay mínimo." },
      { id: "Q-002", text: "¿Quién lo aprueba?", state: "unanswered" },
    ],
    assumptions: [],
  };

  it("applies each answer with a trace, and lists what is not answered as an open item", async () => {
    const { service, settle } = serviceFor("completed-es");
    const body = ImproveResponseSchema.parse(await settle(service.improve(improveRequest, { signal: signal() })));
    if (body.status !== "completed") throw new Error("expected completed");
    expect(body.changes.find((change) => change.kind === "answer")).toMatchObject({ sourceId: "Q-001" });
    expect(body.story).toContain("No hay mínimo.");
    expect(body.openItems).toEqual([{ sourceId: "Q-002", text: "¿Quién lo aprueba?" }]);
  });

  it("verifies an answered finding as resolved with a verbatim quote and an unanswered one as still open", async () => {
    const finding = (id: string) => ({
      id,
      severity: "major" as const,
      category: "ambiguity" as const,
      sourceRef: { kind: "story" as const },
      quote: "x",
      explanation: "y",
      question: "z",
    });
    const verifyRequest: VerifyRequest = {
      original: esRequest,
      findings: [
        { finding: finding("F-001"), questionState: "answered" },
        { finding: finding("F-002"), questionState: "unanswered" },
      ],
      improved: { title: "T", story: "Historia mejorada con la respuesta.", acceptanceCriteria: [] },
    };
    const { service, settle } = serviceFor("completed-es");
    const body = VerifyResponseSchema.parse(await settle(service.verify(verifyRequest, { signal: signal() })));
    if (body.status !== "completed") throw new Error("expected completed");
    expect(body.verdicts[0]).toMatchObject({ findingId: "F-001", status: "resolved" });
    expect(verifyRequest.improved.story).toContain(body.verdicts[0]?.quote ?? "\u0000");
    expect(body.verdicts[1]).toEqual({ findingId: "F-002", status: "still_open" });
  });

  it("chain-verify-failed: the improvement works and the verification fails", async () => {
    const { service, settle } = serviceFor("chain-verify-failed");
    expect(ImproveResponseSchema.parse(await settle(service.improve(improveRequest, { signal: signal() })))).toMatchObject({ status: "completed" });
    const verify = { original: esRequest, findings: [], improved: { title: "T", story: "S", acceptanceCriteria: [] } };
    expect(VerifyResponseSchema.parse(await settle(service.verify(verify, { signal: signal() })))).toMatchObject({ status: "failed" });
  });

  it("chain-blocked-answer: the improvement is blocked for credentials", async () => {
    const { service, settle } = serviceFor("chain-blocked-answer");
    expect(await settle(service.improve(improveRequest, { signal: signal() }))).toMatchObject({
      status: "blocked",
      reason: "credentials_detected",
    });
  });

  it("a scenario that fails or never answers does the same for the chain calls", async () => {
    const failed = serviceFor("failed-retryable");
    expect(await failed.settle(failed.service.improve(improveRequest, { signal: signal() }))).toMatchObject({ status: "failed" });
    const controller = new AbortController();
    const hang = serviceFor("hang");
    const pending = hang.service.improve(improveRequest, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("registers the two chain scenarios", () => {
    expect([...SCENARIO_IDS]).toEqual(expect.arrayContaining(["chain-verify-failed", "chain-blocked-answer"]));
  });
});

describe("fixture responses reflect the chosen model (M-09)", () => {
  const modelOf = (body: unknown) => (body as { meta: { model: string } }).meta.model;

  it("answers a review, an improvement and a verification with the model the request names", async () => {
    const { service, settle } = serviceFor("completed-es");
    const improve: ImproveRequest = { original: { ...esRequest, model: "fixture-b" }, findings: [], questions: [], assumptions: [] };
    const verify: VerifyRequest = {
      original: { ...esRequest, model: "fixture-b" },
      findings: [],
      improved: { title: "T", story: "S", acceptanceCriteria: [] },
    };
    expect(modelOf(await settle(service.review({ ...esRequest, model: "fixture-b" }, { signal: signal() })))).toBe("fixture-b");
    expect(modelOf(await settle(service.improve(improve, { signal: signal() })))).toBe("fixture-b");
    expect(modelOf(await settle(service.verify(verify, { signal: signal() })))).toBe("fixture-b");
  });

  it("keeps the scenario's own model when the request names none", async () => {
    const { service, settle } = serviceFor("completed-es");
    const own = getScenario("completed-es").behavior;
    const expected = own.kind === "respond" ? modelOf(own.body) : "";
    expect(modelOf(await settle(service.review(esRequest, { signal: signal() })))).toBe(expected);
  });

  it("leaves a failed or blocked answer as it is", async () => {
    const { service, settle } = serviceFor("blocked-credentials");
    expect(await settle(service.review({ ...esRequest, model: "fixture-b" }, { signal: signal() }))).toMatchObject({ status: "blocked" });
  });
});
