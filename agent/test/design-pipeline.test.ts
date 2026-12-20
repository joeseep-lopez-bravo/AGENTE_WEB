import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CompletedResponseSchema, ReviewResponseSchema, type CompletedResponse, type ReviewResponse } from "../src/contract/index.js";
import { IcaError, CANCELLED_MESSAGE } from "../src/ica/index.js";
import { resetSamplingMemory } from "../src/design/index.js";
import { ANALYSIS_SYSTEM_PROMPT } from "../src/review/prompt.js";
import { reviewStory } from "../src/review/index.js";
import {
  FULL_ITEMS,
  LOCKED_REFUSES,
  LOCK_ON_THIRD,
  MAIN_FLOW,
  REJECT_PASSWORD,
  SESSION_ACTIVE,
  SESSION_EXPIRED,
  SESSION_LONG_CLASS,
  SESSION_SHORT_CLASS,
  TEST_MODULES,
  analysisReply,
  baseDeps,
  caseFor,
  casesRequest,
  designFromPrompt,
  designReply,
  happyHandler,
  kindOf,
  scriptedClient,
  seeded,
  stageOfTargeted,
  testModule,
  type Handler,
  type ItemSpec,
} from "./design-fixtures.js";

const completed = (response: ReviewResponse): CompletedResponse => {
  expect(response.status).toBe("completed");
  return response as CompletedResponse;
};

beforeEach(() => resetSamplingMemory());
afterEach(() => resetSamplingMemory());

describe("the two-stage cases pipeline (K-06)", () => {
  it("runs the analysis and then the design, and returns the usual cases response (AC-K2)", async () => {
    const { client, calls } = scriptedClient(happyHandler());
    const response = completed(await reviewStory(casesRequest(), baseDeps(client)));

    expect(calls.map(kindOf)).toEqual(["analysis", "design"]);
    expect(response.mode).toBe("cases");
    expect(response.findings).toEqual([]);
    expect(response.questions).toEqual([]);
    expect(CompletedResponseSchema.safeParse(response).success).toBe(true);

    // One case per coverage item, each pointing to its item, with the technique and the risk of the item.
    const items = response.meta.coverageItems!;
    expect(items).toHaveLength(FULL_ITEMS.length);
    expect(response.testCases).toHaveLength(items.length);
    items.forEach((coverageItem, index) => {
      const testCase = response.testCases[index]!;
      expect(testCase.coverageItemId).toBe(coverageItem.id);
      expect(testCase.technique).toBe(coverageItem.technique);
      expect(testCase.riskLevel).toBe(coverageItem.risk);
    });
    expect(response.testCases.map((testCase) => testCase.id)).toEqual(["TC-001", "TC-002", "TC-003", "TC-004", "TC-005", "TC-006", "TC-007", "TC-008"]);
    expect(response.meta.coverage).toEqual({ items: 8, covered: 8, mainFlowCovered: true, status: "complete" });
  });

  it("gives the model the story as data, the items to the design, and the rules of each stage", async () => {
    const { client, calls } = scriptedClient(happyHandler());
    await reviewStory(casesRequest(), baseDeps(client));
    expect(calls[0]!.messages[0]!.content).toContain("TEST ANALYSIS");
    expect(calls[0]!.messages[1]!.content).toContain("<story_input>");
    expect(calls[0]!.messages[1]!.content).toContain("A user can sign in with a valid email and password.");
    expect(calls[1]!.messages[0]!.content).toContain("TEST DESIGN");
    expect(calls[1]!.messages[0]!.content).toContain("EXACTLY ONE test case per coverage item");
    const designData = calls[1]!.messages[1]!.content;
    expect(designData).toContain('"coverageItems"');
    expect(designData).toContain("CI-008");
  });

  it("asks both stages for a low temperature, and the full mode for none (K-08)", async () => {
    const { client, calls } = scriptedClient(happyHandler());
    const response = completed(await reviewStory(casesRequest(), baseDeps(client)));
    expect(calls.map((call) => call.temperature)).toEqual([0.2, 0.2]);
    expect(response.meta.sampling).toEqual({ temperature: 0.2 });

    const off = scriptedClient(happyHandler());
    const noTemperature = completed(await reviewStory(casesRequest(), baseDeps(off.client, { temperature: "off" })));
    expect(off.calls.map((call) => call.temperature)).toEqual([undefined, undefined]);
    expect(noTemperature.meta).not.toHaveProperty("sampling");
  });

  it("adds up the tokens and the attempts of every call (K-12)", async () => {
    const { client } = scriptedClient(happyHandler());
    const response = completed(await reviewStory(casesRequest(), baseDeps(client)));
    expect(response.meta.usage).toEqual({ promptTokens: 200, completionTokens: 100, totalTokens: 300 });
    expect(response.meta.attempts).toBe(2);
    expect(response.meta.latencyMs).toBeGreaterThanOrEqual(0);
    expect(response.meta.model).toBe("fake-model");
  });

  it("counts the repair calls in the usage too", async () => {
    let analysisCalls = 0;
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return analysisReply(FULL_ITEMS.filter((spec) => spec !== MAIN_FLOW));
      if (kind === "targeted") return stageOfTargeted(call) === "analysis" ? (analysisCalls += 1, analysisReply([MAIN_FLOW])) : designReply(FULL_ITEMS);
      return designReply(FULL_ITEMS);
    };
    const { client, calls } = scriptedClient(handler);
    const response = completed(await reviewStory(casesRequest(), baseDeps(client)));
    expect(calls.map(kindOf)).toEqual(["analysis", "targeted", "design"]);
    expect(response.meta.usage?.totalTokens).toBe(450);
    expect(response.meta.attempts).toBe(3);
    expect(analysisCalls).toBe(1);
  });

  it("puts the knowledge the router chose in both stages and records it in the metadata (K-04, K-10)", async () => {
    const { client, calls } = scriptedClient(happyHandler());
    const response = completed(await reviewStory(casesRequest(), baseDeps(client, { knowledgeModules: TEST_MODULES })));
    // The login story has a 30 minute limit, a lockout and a session: boundary values, states and security.
    expect(calls[0]!.messages[0]!.content).toContain("CONTENT-OF-process-and-traceability");
    expect(calls[0]!.messages[0]!.content).toContain("CONTENT-OF-state-transition");
    expect(calls[0]!.messages[0]!.content).toContain("CONTENT-OF-boundary-value-analysis");
    expect(calls[1]!.messages[0]!.content).toContain("CONTENT-OF-test-case-quality");
    // The design stage gets the modules of the techniques of the items, not the review module.
    expect(calls[1]!.messages[0]!.content).toContain("CONTENT-OF-boundary-value-analysis");
    expect(calls[1]!.messages[0]!.content).not.toContain("CONTENT-OF-static-review");
    expect(response.meta.knowledgeModules).toContain("state-transition");
    expect(response.meta.knowledgeModules).toContain("test-case-quality");
    expect(response.meta.knowledgeVersion).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("does not record knowledge when the pack is empty", async () => {
    const { client } = scriptedClient(happyHandler());
    const response = completed(await reviewStory(casesRequest(), baseDeps(client, { knowledgeModules: [] })));
    expect(response.meta).not.toHaveProperty("knowledgeModules");
    expect(response.meta).not.toHaveProperty("knowledgeVersion");
  });

  it("keeps the knowledge inside the budget it was given", async () => {
    const heavy = TEST_MODULES.map((module) => ({ ...module, tokensEstimate: 4000 }));
    const { client } = scriptedClient(happyHandler());
    const response = completed(await reviewStory(casesRequest(), baseDeps(client, { knowledgeModules: heavy, knowledgeBudgetTokens: 8000 })));
    expect(response.meta.knowledgeModules!.length).toBeLessThanOrEqual(4);
  });

  it("canonicalizes the items however the model ordered them, so the ids are stable", async () => {
    const shuffled = [SESSION_EXPIRED, SESSION_LONG_CLASS, LOCKED_REFUSES, MAIN_FLOW, SESSION_ACTIVE, SESSION_SHORT_CLASS, REJECT_PASSWORD, LOCK_ON_THIRD];
    const handler: Handler = (call) => (kindOf(call) === "analysis" ? analysisReply(shuffled) : designReply(FULL_ITEMS));
    const { client, calls } = scriptedClient(handler);
    const response = completed(await reviewStory(casesRequest(), baseDeps(client)));
    expect(calls.map(kindOf)).toEqual(["analysis", "design"]);
    expect(response.meta.coverageItems!.map((item) => item.kind)).toEqual(["main_flow", "negative", "transition", "transition", "partition", "partition", "boundary", "boundary"]);
    expect(response.meta.coverageItems!.map((item) => item.id)).toEqual(["CI-001", "CI-002", "CI-003", "CI-004", "CI-005", "CI-006", "CI-007", "CI-008"]);
    // Items that share a source and a kind are ordered by their own text, not by where the model put them (K-08).
    expect(response.meta.coverageItems!.map((item) => item.description)).toEqual(FULL_ITEMS.map((item) => item.description));
  });

  it("gives the same ids to the same items in two different orders, and to the reverse order too", async () => {
    const run = async (items: ItemSpec[]) => {
      const handler: Handler = (call) => (kindOf(call) === "analysis" ? analysisReply(items) : designFromPrompt(call));
      const { client } = scriptedClient(handler);
      return completed(await reviewStory(casesRequest(), baseDeps(client))).meta.coverageItems!.map((item) => `${item.id} ${item.description}`);
    };
    const forward = await run([...FULL_ITEMS]);
    expect(await run([...FULL_ITEMS].reverse())).toEqual(forward);
    for (let seed = 1; seed <= 10; seed += 1) {
      const random = seeded(seed);
      expect(await run([...FULL_ITEMS].sort(() => random() - 0.5))).toEqual(forward);
    }
  });
});

describe("AC-K1: the login main flow is always there", () => {
  it("across 20 seeded variations of a model that omits it, the result has it or is partial with the failed check", async () => {
    let repaired = 0;
    let partial = 0;
    for (let seed = 1; seed <= 20; seed += 1) {
      const random = seeded(seed);
      const omitsFirst = random() < 0.6;
      const repairsWell = random() < 0.7;
      const handler: Handler = (call) => {
        const kind = kindOf(call);
        if (kind === "analysis") return analysisReply(omitsFirst ? FULL_ITEMS.filter((spec) => spec !== MAIN_FLOW) : FULL_ITEMS);
        if (kind === "targeted" && stageOfTargeted(call) === "analysis") return repairsWell ? analysisReply([MAIN_FLOW]) : analysisReply([]);
        return designFromPrompt(call, (entry) => omitsFirst && !repairsWell && entry.kind === "main_flow");
      };
      const { client } = scriptedClient(handler);
      const response = completed(await reviewStory(casesRequest(), baseDeps(client)));
      const coverage = response.meta.coverage!;
      const hasMainFlowCase = response.testCases.some((testCase) => testCase.type === "positive" && testCase.sourceRefs.some((ref) => ref.kind === "story"));
      if (coverage.status === "complete") {
        expect(hasMainFlowCase, `seed ${seed}`).toBe(true);
        expect(coverage.mainFlowCovered, `seed ${seed}`).toBe(true);
        if (omitsFirst) repaired += 1;
      } else {
        partial += 1;
        expect(coverage.failedChecks?.join(" "), `seed ${seed}`).toContain("main_flow_missing");
        expect(coverage.mainFlowCovered, `seed ${seed}`).toBe(false);
      }
    }
    // The run really exercised both outcomes, so the assertion above is not vacuous.
    expect(repaired).toBeGreaterThan(0);
    expect(partial).toBeGreaterThan(0);
  });
});

describe("AC-K3: validators and the targeted repair", () => {
  it("asks ONLY for the criterion that has no item, keeps the items it had, and completes", async () => {
    let repairMessage = "";
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return analysisReply([MAIN_FLOW, REJECT_PASSWORD, LOCK_ON_THIRD, LOCKED_REFUSES]);
      if (kind === "targeted") {
        repairMessage = call.messages[call.messages.length - 1]!.content;
        return analysisReply([SESSION_SHORT_CLASS, SESSION_LONG_CLASS, SESSION_ACTIVE, SESSION_EXPIRED]);
      }
      return designReply(FULL_ITEMS);
    };
    const { client, calls } = scriptedClient(handler);
    const response = completed(await reviewStory(casesRequest(), baseDeps(client)));

    expect(calls.map(kindOf)).toEqual(["analysis", "targeted", "design"]);
    expect(repairMessage).toContain("AC-3");
    expect(repairMessage).toContain('AC-3: "The session expires after 30 minutes');
    expect(repairMessage).not.toContain("main_flow");
    // The signals of the story (a limit) ask for what AC-3 needs, and nothing about the states it already has.
    expect(repairMessage).toContain("no boundary item exists");
    expect(repairMessage).not.toContain("transition");
    expect(repairMessage).toContain("MISSING coverage items");
    expect(repairMessage).toContain("Do not repeat the items you already returned");
    expect(response.meta.coverage).toMatchObject({ items: 8, covered: 8, status: "complete" });
    // The previous reply is part of the conversation, so the repair does not resend the existing items.
    expect(calls[1]!.messages[calls[1]!.messages.length - 2]!.role).toBe("assistant");
  });

  it("returns partial with the failed check when the repair does not fix it, and never throws", async () => {
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return analysisReply([MAIN_FLOW, REJECT_PASSWORD, LOCK_ON_THIRD, LOCKED_REFUSES]);
      if (kind === "targeted") return analysisReply([]);
      return designReply([MAIN_FLOW, REJECT_PASSWORD, LOCK_ON_THIRD, LOCKED_REFUSES]);
    };
    const { client, calls } = scriptedClient(handler);
    const response = completed(await reviewStory(casesRequest(), baseDeps(client)));
    expect(calls.filter((call) => kindOf(call) === "targeted")).toHaveLength(1);
    expect(response.meta.coverage).toMatchObject({ status: "partial", items: 4, covered: 4, mainFlowCovered: true });
    expect(response.meta.coverage!.failedChecks!.join(" ")).toContain("criterion_uncovered");
    // The response does not claim the criterion is covered: it is declared as a gap.
    expect(response.coverageGaps.map((gap) => gap.sourceRef.id)).toEqual(["AC-3"]);
    expect(CompletedResponseSchema.safeParse(response).success).toBe(true);
  });

  it("asks for the missing pair of an unpaired boundary", async () => {
    let repairMessage = "";
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return analysisReply([MAIN_FLOW, REJECT_PASSWORD, LOCK_ON_THIRD, LOCKED_REFUSES, SESSION_SHORT_CLASS, SESSION_LONG_CLASS, SESSION_ACTIVE]);
      if (kind === "targeted") {
        repairMessage = call.messages[call.messages.length - 1]!.content;
        return analysisReply([SESSION_EXPIRED]);
      }
      return designReply(FULL_ITEMS);
    };
    const { client } = scriptedClient(handler);
    const response = completed(await reviewStory(casesRequest(), baseDeps(client)));
    expect(repairMessage).toContain("boundary comes as a pair");
    expect(repairMessage).toContain("inactivity limit 30 minutes");
    expect(response.meta.coverage!.status).toBe("complete");
  });

  it("repairs a technique minimum, a missing group and a missing main flow in ONE call that lists only those checks", async () => {
    let repairMessage = "";
    const bad: ItemSpec[] = [{ ...MAIN_FLOW, kind: "acceptance", sourceRefs: [{ kind: "acceptance_criterion", id: "AC-1" }] }, LOCK_ON_THIRD, { ...SESSION_ACTIVE, group: undefined as unknown as string }, SESSION_EXPIRED];
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return analysisReply(bad);
      if (kind === "targeted") {
        repairMessage = call.messages[call.messages.length - 1]!.content;
        return analysisReply([MAIN_FLOW]);
      }
      return designFromPrompt(call);
    };
    const { client, calls } = scriptedClient(handler);
    await reviewStory(casesRequest(), baseDeps(client));
    expect(calls.filter((call) => kindOf(call) === "targeted" && stageOfTargeted(call) === "analysis")).toHaveLength(1);
    expect(repairMessage).toContain('kind "main_flow"');
    expect(repairMessage).toContain("state_transition");
    expect(repairMessage).toContain('"group"');
  });

  it("asks only for the case of the item that has none (stage 2)", async () => {
    let repairMessage = "";
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return analysisReply(FULL_ITEMS);
      if (kind === "targeted") {
        repairMessage = call.messages[call.messages.length - 1]!.content;
        return JSON.stringify({ testCases: [caseFor("CI-004", LOCKED_REFUSES)] });
      }
      return designFromPrompt(call, (entry) => entry.description === LOCKED_REFUSES.description);
    };
    // The fourth item (CI-004 in the canonical numbering) is the one left without a case.
    const { client, calls } = scriptedClient(handler);
    const response = completed(await reviewStory(casesRequest(), baseDeps(client)));
    expect(calls.map(kindOf)).toEqual(["analysis", "design", "targeted"]);
    expect(repairMessage).toContain("no test case");
    expect(repairMessage).toContain("CI-004");
    expect(repairMessage).not.toContain("CI-001");
    expect(response.testCases).toHaveLength(8);
    expect(response.meta.coverage).toMatchObject({ covered: 8, status: "complete" });
  });

  it("returns partial when the case is still missing after the repair, and says which item", async () => {
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return analysisReply(FULL_ITEMS);
      if (kind === "targeted") return JSON.stringify({ testCases: [] });
      return designFromPrompt(call, (entry) => entry.description === LOCKED_REFUSES.description);
    };
    const { client } = scriptedClient(handler);
    const response = completed(await reviewStory(casesRequest(), baseDeps(client)));
    expect(response.testCases).toHaveLength(7);
    expect(response.meta.coverage).toMatchObject({ items: 8, covered: 7, status: "partial", mainFlowCovered: true });
    expect(response.meta.coverage!.failedChecks!.join(" ")).toContain("case_missing");
    expect(response.meta.coverage!.failedChecks!.join(" ")).toContain("CI-004");
  });

  it("rewrites a case whose technique does not match its item, with one targeted repair (K-06)", async () => {
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return analysisReply(FULL_ITEMS);
      if (kind === "targeted") return JSON.stringify({ testCases: [caseFor("CI-001", MAIN_FLOW)] });
      return designReply(FULL_ITEMS, {}, {}).replace('"technique":"acceptance_criteria_based"', '"technique":"exploratory"');
    };
    const { client, calls } = scriptedClient(handler);
    const response = completed(await reviewStory(casesRequest(), baseDeps(client)));
    expect(calls.map(kindOf)).toEqual(["analysis", "design", "targeted"]);
    expect(response.testCases[0]!.technique).toBe("acceptance_criteria_based");
    expect(response.meta.coverage!.status).toBe("complete");
  });

  it("drops orphan cases and repeated cases by itself, without asking the model for anything", async () => {
    const extra = [caseFor("CI-099", MAIN_FLOW), { ...caseFor("CI-001", MAIN_FLOW), title: "A second case for the main flow", id: "TC-050" }];
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return analysisReply(FULL_ITEMS);
      const body = JSON.parse(designReply(FULL_ITEMS)) as { testCases: unknown[] };
      return JSON.stringify({ ...body, testCases: [...body.testCases, ...extra] });
    };
    const { client, calls } = scriptedClient(handler);
    const response = completed(await reviewStory(casesRequest(), baseDeps(client)));
    expect(calls.map(kindOf)).toEqual(["analysis", "design"]);
    expect(response.testCases).toHaveLength(8);
    expect(new Set(response.testCases.map((testCase) => testCase.id)).size).toBe(8);
    expect(response.meta.coverage!.status).toBe("complete");
  });

  it("fixes a duplicated item id and a second main flow by itself (K-07, K-08)", async () => {
    const handler: Handler = (call) =>
      kindOf(call) === "analysis"
        ? analysisReply([{ ...MAIN_FLOW, id: "CI-001" }, { ...REJECT_PASSWORD, id: "CI-001" }, { ...LOCK_ON_THIRD, kind: "main_flow", sourceRefs: [{ kind: "acceptance_criterion", id: "AC-2" }] }, LOCKED_REFUSES, SESSION_SHORT_CLASS, SESSION_LONG_CLASS, SESSION_ACTIVE, SESSION_EXPIRED])
        : designReply(FULL_ITEMS);
    const { client, calls } = scriptedClient(handler);
    const response = completed(await reviewStory(casesRequest(), baseDeps(client)));
    expect(calls).toHaveLength(2);
    expect(response.meta.coverageItems!.filter((item) => item.kind === "main_flow")).toHaveLength(1);
    expect(new Set(response.meta.coverageItems!.map((item) => item.id)).size).toBe(8);
  });

  it("goes straight to partial for too many items, without asking the model to remove any", async () => {
    const many: ItemSpec[] = [MAIN_FLOW, ...Array.from({ length: 16 }, (_, index) => ({ ...REJECT_PASSWORD, sourceRefs: [{ kind: "acceptance_criterion", id: `AC-${(index % 3) + 1}` }], description: `extra ${index}` })), LOCK_ON_THIRD, LOCKED_REFUSES, SESSION_SHORT_CLASS, SESSION_LONG_CLASS, SESSION_ACTIVE, SESSION_EXPIRED];
    const handler: Handler = (call) => (kindOf(call) === "analysis" ? analysisReply(many) : designFromPrompt(call));
    const { client, calls } = scriptedClient(handler);
    const response = completed(await reviewStory(casesRequest(), baseDeps(client)));
    expect(calls.filter((call) => kindOf(call) === "targeted" && stageOfTargeted(call) === "analysis")).toHaveLength(0);
    expect(response.meta.coverage!.status).toBe("partial");
    expect(response.meta.coverage!.failedChecks!.join(" ")).toContain("too_many_items");
  });

  it("returns partial, not an error, when the repair call itself fails", async () => {
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return analysisReply(FULL_ITEMS.filter((spec) => spec !== MAIN_FLOW));
      if (kind === "targeted") return new IcaError("timeout", "ICA did not respond.", true);
      return designFromPrompt(call);
    };
    const { client } = scriptedClient(handler);
    const response = completed(await reviewStory(casesRequest(), baseDeps(client)));
    expect(response.meta.coverage!.status).toBe("partial");
    expect(response.meta.coverage!.failedChecks!.join(" ")).toContain("targeted_repair_stage_1");
  });

  it("returns partial when the repaired reply is not usable JSON", async () => {
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return analysisReply(FULL_ITEMS.filter((spec) => spec !== MAIN_FLOW));
      if (kind === "targeted") return "I could not do that, sorry";
      return designFromPrompt(call);
    };
    const { client } = scriptedClient(handler);
    const response = completed(await reviewStory(casesRequest(), baseDeps(client)));
    expect(response.meta.coverage!.status).toBe("partial");
    expect(response.meta.coverage!.mainFlowCovered).toBe(false);
  });
});

describe("failures of a stage", () => {
  it("returns the failure envelope naming stage 1 when the analysis is invalid after its repair", async () => {
    const { client, calls } = scriptedClient(() => "not json");
    const response = await reviewStory(casesRequest(), baseDeps(client));
    expect(response).toMatchObject({ status: "failed", error: { code: "invalid_model_output" } });
    expect((response as { error: { message: string } }).error.message).toContain("stage 1");
    expect(calls.map(kindOf)).toEqual(["analysis", "rejected"]);
    expect(ReviewResponseSchema.safeParse(response).success).toBe(true);
  });

  it("returns the failure envelope naming stage 2 when the design is invalid after its repair", async () => {
    const handler: Handler = (call) => (kindOf(call) === "analysis" ? analysisReply(FULL_ITEMS) : "not json");
    const { client } = scriptedClient(handler);
    const response = await reviewStory(casesRequest(), baseDeps(client));
    expect((response as { error: { message: string } }).error.message).toContain("stage 2");
  });

  it("rejects an analysis that cites a criterion that does not exist, and repairs it", async () => {
    let first = true;
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis" && first) {
        first = false;
        return analysisReply([{ ...MAIN_FLOW, sourceRefs: [{ kind: "acceptance_criterion", id: "AC-9" }] }]);
      }
      if (kind === "rejected") return analysisReply(FULL_ITEMS);
      return kind === "analysis" ? analysisReply(FULL_ITEMS) : designReply(FULL_ITEMS);
    };
    const { client, calls } = scriptedClient(handler);
    const response = completed(await reviewStory(casesRequest(), baseDeps(client)));
    expect(calls.map(kindOf)).toEqual(["analysis", "rejected", "design"]);
    expect(calls[1]!.messages[calls[1]!.messages.length - 1]!.content).toContain("AC-9");
    expect(response.meta.coverage!.status).toBe("complete");
  });

  it("keeps the ICA failure envelope of a failed call, as in every other operation", async () => {
    const { client } = scriptedClient(() => new IcaError("ica_unavailable", "ICA responded with HTTP 503.", true, 503));
    expect(await reviewStory(casesRequest(), baseDeps(client))).toMatchObject({ status: "failed", error: { code: "ica_unavailable", retryable: true } });
  });

  it("stops on cancellation without starting another call", async () => {
    const controller = new AbortController();
    const handler: Handler = (call) => {
      if (kindOf(call) === "analysis") {
        controller.abort();
        return analysisReply(FULL_ITEMS.filter((spec) => spec !== MAIN_FLOW));
      }
      return new Error("must not be called");
    };
    const { client, calls } = scriptedClient(handler);
    const response = await reviewStory(casesRequest(), baseDeps(client, { signal: controller.signal }));
    expect(response).toMatchObject({ status: "failed", error: { message: CANCELLED_MESSAGE } });
    expect(calls).toHaveLength(1);
  });

  it("returns an empty, not testable response when the analysis finds nothing to test (a story without criteria)", async () => {
    const request = { ...casesRequest(), acceptanceCriteria: [] };
    const handler: Handler = (call) =>
      kindOf(call) === "analysis"
        ? JSON.stringify({ coverageItems: [], coverageGaps: [{ sourceRef: { kind: "story" }, reason: "No criteria." }], assumptions: [] })
        : new Error("the design must not run without items");
    const { client, calls } = scriptedClient(handler);
    const response = completed(await reviewStory(request, baseDeps(client)));
    expect(response.assessment).toBe("not_testable");
    expect(response.testCases).toEqual([]);
    expect(response.coverageGaps).toHaveLength(1);
    expect(response.meta.coverage).toMatchObject({ items: 0, status: "partial" });
    expect(calls.filter((call) => kindOf(call) === "design")).toHaveLength(0);
  });
});

describe("what stays as it was in the cases mode", () => {
  it("makes a case with missing information provisional when the story is not closed, and repairs it", async () => {
    let designCalls = 0;
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return analysisReply(FULL_ITEMS);
      designCalls += 1;
      // The first design reply forgets that a case with missing information must be provisional.
      return designReply(FULL_ITEMS, designCalls === 1 ? { missingInformation: ["The lock duration is not stated"] } : {});
    };
    const { client, calls } = scriptedClient(handler);
    const response = completed(await reviewStory(casesRequest({}, { closed: false }), baseDeps(client)));
    expect(calls.map(kindOf)).toEqual(["analysis", "design", "rejected"]);
    expect(calls[2]!.messages[calls[2]!.messages.length - 1]!.content).toContain("provisional");
    expect(response.testCases).toHaveLength(8);
  });

  it("accepts provisional cases that cite existing ids when the story is not closed", async () => {
    const casesInput = { closed: false, questions: [{ id: "Q-001", text: "How long is the lock?", state: "unanswered" }] };
    const handler: Handler = (call) =>
      kindOf(call) === "analysis"
        ? analysisReply(FULL_ITEMS)
        : designReply(FULL_ITEMS, {}, {}).replace(/"coverageItemId":"CI-004"/, '"coverageItemId":"CI-004","provisional":true,"dependsOn":["Q-001"],"missingInformation":["lock duration"]');
    const { client } = scriptedClient(handler);
    const response = completed(await reviewStory(casesRequest({}, casesInput), baseDeps(client)));
    const provisional = response.testCases.filter((testCase) => testCase.provisional === true);
    expect(provisional).toHaveLength(1);
    expect(provisional[0]!.dependsOn).toEqual(["Q-001"]);
  });

  it("refuses a provisional case in a closed story and fails after the repair, as before", async () => {
    const handler: Handler = (call) =>
      kindOf(call) === "analysis"
        ? analysisReply(FULL_ITEMS)
        : designReply(FULL_ITEMS, { provisional: true, dependsOn: ["Q-001"] });
    const { client } = scriptedClient(handler);
    const response = await reviewStory(casesRequest({}, { closed: true, questions: [{ id: "Q-001", text: "Q?", state: "unanswered" }] }), baseDeps(client));
    expect(response).toMatchObject({ status: "failed", error: { code: "invalid_model_output" } });
  });

  it("sends a credential in an answer to both stages intact and answers normally (product decision: test data)", async () => {
    const secret = "sk-abcdef1234567890abcdef";
    const { client, calls } = scriptedClient(happyHandler());
    const response = await reviewStory(casesRequest({}, { questions: [{ id: "Q-001", text: "Key?", state: "answered", answer: `Use ${secret}. Usuario vacío: "Epic sadface: Username is required"` }] }), baseDeps(client));
    expect(response.status).toBe("completed");
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      const sent = call.messages.map((message) => message.content).join("\n");
      expect(sent).toContain(secret);
      expect(sent).toContain("Epic sadface: Username is required");
    }
  });

  it("blocks an unauthorized model and keeps the request model for both stages", async () => {
    const blocked = scriptedClient(happyHandler());
    expect(await reviewStory(casesRequest({ model: "rits/some-model" }), { ...baseDeps(blocked.client), authorizedModels: ["fake-model"] })).toMatchObject({ status: "blocked", reason: "model_not_permitted" });
    expect(blocked.calls).toHaveLength(0);

    const chosen = scriptedClient(happyHandler());
    await reviewStory(casesRequest({ model: "claude-sonnet-5-5" }), baseDeps(chosen.client));
    expect(chosen.calls.map((call) => call.model)).toEqual(["claude-sonnet-5-5", "claude-sonnet-5-5"]);
  });

  it("sends a credential found in the story context or a finding to the model, in both stages, intact", async () => {
    const secret = "sk-ZQ7SENTINEL8841abcdef0123";
    for (const request of [casesRequest({ context: `Use the key ${secret} to log in. password: secret_sauce` }), casesRequest({}, { findings: [{ id: "F-001", severity: "major", category: "ambiguity", sourceRef: { kind: "story" }, quote: "sign in", explanation: `Try ${secret}` }] })]) {
      const { client, calls } = scriptedClient(happyHandler());
      const response = await reviewStory(request, baseDeps(client));
      expect(response.status).toBe("completed");
      expect(calls).toHaveLength(2);
      for (const call of calls) expect(call.messages.map((message) => message.content).join("\n")).toContain(secret);
    }
  });

  it("never lets the text of a rejected model reply, or the repair prompt, carry a secret from the request into a failure", async () => {
    const { client } = scriptedClient(() => "not json");
    const response = await reviewStory(casesRequest(), baseDeps(client));
    expect(JSON.stringify(response)).not.toContain("A user can sign in with a valid email and password.");
  });

  it("keeps the single-call path available (casesPipeline: single)", async () => {
    const single = {
      assessment: "ready",
      findings: [],
      questions: [],
      assumptions: [],
      testCases: [{ ...caseFor("CI-001", MAIN_FLOW), coverageItemId: undefined }],
      coverageGaps: [{ sourceRef: { kind: "acceptance_criterion", id: "AC-2" }, reason: "x" }, { sourceRef: { kind: "acceptance_criterion", id: "AC-3" }, reason: "x" }],
    };
    const { client, calls } = scriptedClient(() => JSON.stringify(single));
    const response = completed(await reviewStory(casesRequest(), baseDeps(client, { casesPipeline: "single" })));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.temperature).toBeUndefined();
    expect(response.meta).not.toHaveProperty("coverage");
  });
});

describe("the analysis (review) knowledge (K-09)", () => {
  const analysisRequest = { ...casesRequest(), mode: "analysis", casesInput: undefined };
  const analysisOutput = JSON.stringify({ assessment: "ready", findings: [], coverageGaps: [] });

  it("leaves the analysis prompt exactly as it was when there is no knowledge", async () => {
    const { client, calls } = scriptedClient(() => analysisOutput);
    await reviewStory(analysisRequest, baseDeps(client, { knowledgeModules: [] }));
    expect(calls[0]!.messages[0]!.content).toBe(ANALYSIS_SYSTEM_PROMPT);
  });

  it("adds only the static review and acceptance criteria modules, and asks for the two checks", async () => {
    const { client, calls } = scriptedClient(() => analysisOutput);
    await reviewStory(analysisRequest, baseDeps(client, { knowledgeModules: TEST_MODULES }));
    const system = calls[0]!.messages[0]!.content;
    expect(system.startsWith(ANALYSIS_SYSTEM_PROMPT)).toBe(true);
    expect(system).toContain("CONTENT-OF-static-review");
    expect(system).toContain("CONTENT-OF-acceptance-criteria");
    expect(system).not.toContain("CONTENT-OF-boundary-value-analysis");
    expect(system).not.toContain("CONTENT-OF-test-case-quality");
    expect(system).toContain("identifiable primary intent");
    expect(system).toContain("testable as written");
    expect(calls[0]!.temperature).toBeUndefined();
  });

  it("does not touch the full mode prompt", async () => {
    const { client, calls } = scriptedClient(() => JSON.stringify({ assessment: "ready", findings: [], questions: [], assumptions: [], testCases: [], coverageGaps: [] }));
    await reviewStory({ ...casesRequest(), mode: undefined, casesInput: undefined }, baseDeps(client, { knowledgeModules: TEST_MODULES }));
    expect(calls[0]!.messages[0]!.content).not.toContain("CONTENT-OF");
    expect(calls[0]!.temperature).toBeUndefined();
  });
});

describe("modules a test passes in", () => {
  it("uses a module list given as a parameter and ignores the real pack", async () => {
    const { client, calls } = scriptedClient(happyHandler());
    await reviewStory(casesRequest(), baseDeps(client, { knowledgeModules: [testModule("process-and-traceability")] }));
    expect(calls[0]!.messages[0]!.content).toContain("CONTENT-OF-process-and-traceability");
    expect(calls[0]!.messages[0]!.content).not.toContain("CONTENT-OF-boundary-value-analysis");
  });
});
