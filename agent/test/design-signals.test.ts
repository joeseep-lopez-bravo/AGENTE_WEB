import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CompletedResponseSchema, type CompletedResponse, type CoverageItem, type ReviewResponse } from "../src/contract/index.js";
import { IcaError } from "../src/ica/index.js";
import { resetSamplingMemory, temperatureRejectedFor, validateCoverageItems } from "../src/design/index.js";
import { ANALYSIS_STAGE_PROMPT } from "../src/design/prompts.js";
import { techniqueSignals } from "../src/knowledge/index.js";
import { reviewStory } from "../src/review/index.js";
import { baseDeps, analysisReply, designFromPrompt, kindOf, scriptedClient, type Handler, type ItemSpec } from "./design-fixtures.js";

/**
 * Regressions of the real golden run (gpt-6.1-terra): the analysis collapsed to acceptance items although the story states
 * numeric limits, declared gaps on criteria that can be tested, and the repair rate counted the two stages as repairs.
 * Stories are the real examples; the model is a scripted fake, so nothing here calls ICA.
 */

beforeEach(() => resetSamplingMemory());
afterEach(() => resetSamplingMemory());

const example = (name: string) => JSON.parse(readFileSync(new URL(`../examples/${name}.json`, import.meta.url), "utf8")) as Record<string, unknown>;
const casesOf = (name: string) => ({ ...example(name), mode: "cases", casesInput: { closed: true } });
const completed = (response: ReviewResponse): CompletedResponse => {
  expect(response.status).toBe("completed");
  return response as CompletedResponse;
};

const story = { kind: "story" } as const;
const ac = (n: number) => ({ kind: "acceptance_criterion", id: `AC-${n}` }) as const;
const spec = (kind: string, technique: string, sourceRefs: object[], description: string, group?: string): ItemSpec => ({
  kind,
  technique,
  sourceRefs,
  description,
  ...(group === undefined ? {} : { group }),
});

const gap = (sourceRef: object, reason: string) => ({ sourceRef, reason });
const reply = (items: readonly ItemSpec[], extra: Record<string, unknown> = {}) => analysisReply(items, extra);

// ---------------------------------------------------------------------------------------------
// transfer-clear: the analysis collapsed to five acceptance items although the story states limits
// ---------------------------------------------------------------------------------------------

const TRANSFER_COLLAPSED: ItemSpec[] = [
  spec("main_flow", "acceptance_criteria_based", [story, ac(1)], "A customer transfers a valid amount between own accounts"),
  spec("acceptance", "acceptance_criteria_based", [ac(1)], "The amount is greater than 0.00 and at most the available balance"),
  spec("acceptance", "acceptance_criteria_based", [ac(2)], "Source and destination accounts must be different"),
  spec("acceptance", "acceptance_criteria_based", [ac(3)], "Amounts have at most 2 decimal places"),
  spec("acceptance", "acceptance_criteria_based", [ac(4)], "Balances are updated and a confirmation is shown"),
];
const TRANSFER_LIMIT_ITEMS: ItemSpec[] = [
  spec("boundary", "boundary_value_analysis", [ac(1)], "An amount of 0.01 is accepted", "lower limit of the amount"),
  spec("boundary", "boundary_value_analysis", [ac(1)], "An amount of 0.00 is rejected", "lower limit of the amount"),
  spec("partition", "equivalence_partitioning", [ac(1)], "Valid class: an amount within the balance"),
  spec("partition", "equivalence_partitioning", [ac(1)], "Invalid class: an amount above the balance"),
];

describe("the analysis collapses to acceptance items although the story states numeric limits (finding 2)", () => {
  it("is repaired once: the repair names the evidence, asks only for boundary items, and keeps every item it had", async () => {
    let repairMessage = "";
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return reply(TRANSFER_COLLAPSED);
      if (kind === "targeted") {
        repairMessage = call.messages[call.messages.length - 1]!.content;
        return reply(TRANSFER_LIMIT_ITEMS);
      }
      return designFromPrompt(call);
    };
    const { client, calls } = scriptedClient(handler);
    const response = completed(await reviewStory(casesOf("transfer-clear"), baseDeps(client)));

    expect(calls.map(kindOf)).toEqual(["analysis", "targeted", "design"]);
    expect(repairMessage).toContain("no boundary item exists");
    expect(repairMessage).not.toContain("partition item");
    expect(repairMessage).toContain('"0.00"');
    expect(repairMessage).toContain("same \"group\"");
    // Nothing the story did not call for: its two everyday state words ("available", "after") are not a state model.
    expect(repairMessage).not.toContain("transition");
    expect(repairMessage).not.toContain("decision-rule");

    const items = response.meta.coverageItems!;
    expect(items.some((entry) => entry.kind === "boundary")).toBe(true);
    expect(items.filter((entry) => entry.kind === "boundary").every((entry) => entry.group === "lower limit of the amount")).toBe(true);
    expect(items.some((entry) => entry.kind === "partition")).toBe(true);
    for (const original of TRANSFER_COLLAPSED) expect(items.map((entry) => entry.description)).toContain(original.description);
    expect(items).toHaveLength(TRANSFER_COLLAPSED.length + TRANSFER_LIMIT_ITEMS.length);
    expect(response.testCases).toHaveLength(items.length);
    expect(response.meta.coverage).toMatchObject({ status: "complete", mainFlowCovered: true });
    expect(CompletedResponseSchema.safeParse(response).success).toBe(true);
  });

  it("stays partial with the failed checks, never silent, when the repair adds nothing", async () => {
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return reply(TRANSFER_COLLAPSED);
      if (kind === "targeted") return reply([]);
      return designFromPrompt(call);
    };
    const { client, calls } = scriptedClient(handler);
    const response = completed(await reviewStory(casesOf("transfer-clear"), baseDeps(client)));

    expect(calls.filter((call) => kindOf(call) === "targeted")).toHaveLength(1);
    expect(response.meta.coverage!.status).toBe("partial");
    const failed = response.meta.coverage!.failedChecks!.join("\n");
    expect(failed).toContain("missing_signal_boundary");
    expect(failed).not.toContain("missing_signal_partition");
    expect(failed).toContain('"0.00"');
    // The design stage still ran for the items there are.
    expect(response.testCases).toHaveLength(TRANSFER_COLLAPSED.length);
  });

  it("does not ask for anything when the first reply already answers the signals", async () => {
    const handler: Handler = (call) => (kindOf(call) === "analysis" ? reply([...TRANSFER_COLLAPSED, ...TRANSFER_LIMIT_ITEMS]) : designFromPrompt(call));
    const { client, calls } = scriptedClient(handler);
    const response = completed(await reviewStory(casesOf("transfer-clear"), baseDeps(client)));
    expect(calls.map(kindOf)).toEqual(["analysis", "design"]);
    expect(response.meta.coverage!.status).toBe("complete");
  });
});

// ---------------------------------------------------------------------------------------------
// login-ambiguous: gaps on criteria that can be tested (finding 3)
// ---------------------------------------------------------------------------------------------

const LOGIN_OVER_GAPPED: ItemSpec[] = [spec("main_flow", "acceptance_criteria_based", [story], "A user signs in")];
const LOGIN_REPAIR_ITEMS: ItemSpec[] = [
  spec("acceptance", "acceptance_criteria_based", [ac(2)], "The account is blocked after failed attempts"),
  spec("transition", "state_transition", [ac(2)], "The account becomes blocked after the failed attempts"),
  spec("transition", "state_transition", [ac(2)], "A blocked account cannot sign in"),
  spec("partition", "equivalence_partitioning", [ac(3)], "Class 1 (valid): a session idle under the limit stays active"),
  spec("partition", "equivalence_partitioning", [ac(3)], "Class 2 (invalid): a session idle over the limit expires"),
  spec("boundary", "boundary_value_analysis", [ac(3)], "Below the limit: active after 29 minutes", "inactivity limit"),
  spec("boundary", "boundary_value_analysis", [ac(3)], "At the limit: expired after 30 minutes", "inactivity limit"),
];

describe("a gap on a criterion that can be tested is repaired, one that cannot is left alone (finding 3)", () => {
  const gaps = [
    gap(ac(1), "«Rápido» no establece un tiempo máximo de respuesta."),
    gap(ac(3), "No se especifica desde qué evento se mide la inactividad."),
    gap(ac(4), "«Nunca» no se puede comprobar y contradice AC-3."),
  ];

  it("flags AC-3 (it states 30 minutes) and not AC-1 ('rápido') or AC-4 ('nunca'), and asks for items and assumptions, not gaps", async () => {
    let repairMessage = "";
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return reply(LOGIN_OVER_GAPPED, { coverageGaps: gaps });
      if (kind === "targeted") {
        repairMessage = call.messages[call.messages.length - 1]!.content;
        return reply(LOGIN_REPAIR_ITEMS, {
          assumptions: [{ id: "A-001", statement: "Inactivity is measured from the last user action.", sourceRef: ac(3) }],
        });
      }
      return designFromPrompt(call);
    };
    const { client, calls } = scriptedClient(handler);
    const response = completed(await reviewStory(casesOf("login-ambiguous"), baseDeps(client)));

    expect(calls.map(kindOf)).toEqual(["analysis", "targeted", "design"]);
    expect(repairMessage).toContain("declared as coverage gaps but state a concrete value");
    // Mechanical: it names the criterion by id and as written, asks for exactly one item citing it, and forbids the gap.
    expect(repairMessage).toContain('AC-3: "La sesión expira después de 30 minutos de inactividad."');
    expect(repairMessage).toContain('(evidence: "30 minutos"');
    expect(repairMessage).toContain("emit exactly ONE new coverage item");
    expect(repairMessage).toContain('"id":"<that id>"');
    expect(repairMessage).toContain("Do NOT return a coverage gap");
    expect(repairMessage).not.toContain('AC-1: "');
    expect(repairMessage).not.toContain('AC-4: "');
    expect(repairMessage).toContain('in "assumptions", not in a gap');

    // AC-3 has its items now and its gap is withdrawn; the two criteria that cannot be measured keep theirs (the golden key).
    const covered = new Set(response.meta.coverageItems!.flatMap((entry) => entry.sourceRefs.map((ref) => ref.id)));
    expect(covered.has("AC-3")).toBe(true);
    expect(response.coverageGaps.map((entry) => entry.sourceRef.id)).toEqual(["AC-1", "AC-4"]);
    expect(response.assumptions.map((entry) => entry.id)).toContain("A-001");
    expect(response.meta.coverage!.status).toBe("complete");
  });

  it("keeps the gap and says so when the repair does not give the criterion an item", async () => {
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return reply(LOGIN_OVER_GAPPED, { coverageGaps: gaps });
      if (kind === "targeted") return reply([]);
      return designFromPrompt(call);
    };
    const { client } = scriptedClient(handler);
    const response = completed(await reviewStory(casesOf("login-ambiguous"), baseDeps(client)));
    expect(response.meta.coverage!.status).toBe("partial");
    expect(response.meta.coverage!.failedChecks!.join("\n")).toContain("criterion_declared_gap_but_testable");
    expect(response.coverageGaps.map((entry) => entry.sourceRef.id)).toContain("AC-3");
  });

  it("leaves alone a gap on a criterion with nothing concrete to check, when the items answer every signal", async () => {
    const complete = [...LOGIN_OVER_GAPPED, ...LOGIN_REPAIR_ITEMS];
    const handler: Handler = (call) => (kindOf(call) === "analysis" ? reply(complete, { coverageGaps: [gaps[0]!, gaps[2]!] }) : designFromPrompt(call));
    const { client, calls } = scriptedClient(handler);
    const response = completed(await reviewStory(casesOf("login-ambiguous"), baseDeps(client)));
    expect(calls.map(kindOf)).toEqual(["analysis", "design"]);
    expect(response.coverageGaps.map((entry) => entry.sourceRef.id)).toEqual(["AC-1", "AC-4"]);
  });

  it("asks for the policy in the prompt: open questions become assumptions, a gap is only for what cannot be checked at all", () => {
    expect(ANALYSIS_STAGE_PROMPT).toContain("put what is missing in \"assumptions\"");
    expect(ANALYSIS_STAGE_PROMPT).toContain("NOT in coverageGaps");
    expect(ANALYSIS_STAGE_PROMPT).toContain("A criterion that states a number, a limit, a rule or a state change is never a gap");
    expect(ANALYSIS_STAGE_PROMPT).toContain("a range, threshold or limit gives boundary items");
  });
});

// ---------------------------------------------------------------------------------------------
// The validators of the signals, on their own
// ---------------------------------------------------------------------------------------------

describe("validateCoverageItems with the technique signals", () => {
  const item = (id: string, kind: CoverageItem["kind"], technique: CoverageItem["technique"], refs: CoverageItem["sourceRefs"] = [ac(1)]): CoverageItem => ({
    id,
    sourceRefs: refs,
    technique,
    kind,
    description: `Item ${id}`,
    risk: "medium",
  });
  const main = item("CI-001", "main_flow", "acceptance_criteria_based", [story, ac(1)]);
  const codes = (checks: ReturnType<typeof validateCoverageItems>) => checks.map((check) => check.code);
  const base = { criteria: ["AC-1"], gaps: [] };

  it("requires decision-rule items when the story combines conditions, and names the evidence", () => {
    const signals = techniqueSignals("Si el cliente es gold y el cupón es válido, se aplica el descuento.");
    const checks = validateCoverageItems([main], { ...base, signals });
    expect(codes(checks)).toContain("missing_signal_decision");
    const message = checks.find((check) => check.code === "missing_signal_decision")!.message;
    expect(message).toContain("decision-rule");
    expect(message).toContain("evidence:");
    expect(checks.find((check) => check.code === "missing_signal_decision")).toMatchObject({ repairable: true, fixedByCode: false });
    expect(codes(validateCoverageItems([main, item("CI-002", "decision_rule", "decision_table"), item("CI-003", "decision_rule", "decision_table")], { ...base, signals }))).not.toContain("missing_signal_decision");
  });

  it("requires transition items when the story has states, and accepts them by kind or by technique", () => {
    const signals = techniqueSignals("The account status changes when it is deactivated and reactivated.");
    expect(codes(validateCoverageItems([main], { ...base, signals }))).toContain("missing_signal_transition");
    expect(codes(validateCoverageItems([main, item("CI-002", "transition", "state_transition"), item("CI-003", "negative", "state_transition")], { ...base, signals }))).not.toContain("missing_signal_transition");
  });

  it("requires a boundary item for a numeric limit, and no partition item: a boundary-only set no longer fails", () => {
    const signals = techniqueSignals("The amount is at most 5000 per day.");
    expect(codes(validateCoverageItems([main], { ...base, signals }))).toEqual(["missing_signal_boundary"]);
    const onlyBoundary = validateCoverageItems([main, { ...item("CI-002", "boundary", "boundary_value_analysis"), group: "daily limit" }, { ...item("CI-003", "boundary", "boundary_value_analysis"), group: "daily limit" }], { ...base, signals });
    expect(codes(onlyBoundary)).toEqual([]);
  });

  it("does not repair a reply that has boundary items and no partition items, although the story states limits", async () => {
    const items = [...TRANSFER_COLLAPSED, ...TRANSFER_LIMIT_ITEMS.filter((entry) => entry.kind === "boundary")];
    const { client, calls } = scriptedClient((call) => (kindOf(call) === "analysis" ? reply(items) : designFromPrompt(call)));
    const response = completed(await reviewStory(casesOf("transfer-clear"), baseDeps(client)));
    expect(calls.map(kindOf)).toEqual(["analysis", "design"]);
    expect(response.meta.coverage!.status).toBe("complete");
    expect(response.meta.repairs).toBe(0);
  });

  it("lists at most four evidence words, without repeats", () => {
    const signals = techniqueSignals("At least 1 day, at most 2 days, between 3 and 4 days, no more than 5 days, up to 6 days, 7 days.");
    const message = validateCoverageItems([main], { ...base, signals }).find((check) => check.code === "missing_signal_boundary")!.message;
    const evidence = message.slice(message.indexOf("evidence:") + "evidence:".length, message.indexOf(")")).split(",").map((word) => word.trim());
    expect(evidence.length).toBe(4);
    expect(new Set(evidence).size).toBe(4);
  });

  it("requires nothing when there are no signals, and the checks stay in the failed list of a partial result", () => {
    expect(codes(validateCoverageItems([main], { ...base, signals: [] }))).toEqual([]);
    expect(codes(validateCoverageItems([main], base))).toEqual([]);
  });

  it("flags a criterion that is a gap, has no item and states a concrete value; not when it has an item or states nothing", () => {
    const criterionSignals = new Map([
      ["AC-1", techniqueSignals("The session expires after 30 minutes.")],
      ["AC-2", techniqueSignals("The system must be fast.")],
    ]);
    const context = { criteria: ["AC-1", "AC-2"], gaps: [ac(1), ac(2)], criterionSignals };
    const storyOnly = item("CI-001", "main_flow", "acceptance_criteria_based", [story]);
    const flagged = validateCoverageItems([storyOnly], context).find((check) => check.code === "criterion_declared_gap_but_testable");
    expect(flagged?.ids).toEqual(["AC-1"]);
    expect(flagged?.repairable).toBe(true);
    expect(codes(validateCoverageItems([storyOnly, item("CI-002", "acceptance", "acceptance_criteria_based", [ac(1)])], context))).not.toContain("criterion_declared_gap_but_testable");
  });
});

// ---------------------------------------------------------------------------------------------
// repairs, counted apart from the stages (finding 4)
// ---------------------------------------------------------------------------------------------

describe("meta.repairs counts only the calls that fixed a reply (finding 4)", () => {
  it("is 0 when the two stages need no repair, although attempts is 2", async () => {
    const handler: Handler = (call) => (kindOf(call) === "analysis" ? reply([...TRANSFER_COLLAPSED, ...TRANSFER_LIMIT_ITEMS]) : designFromPrompt(call));
    const { client } = scriptedClient(handler);
    const response = completed(await reviewStory(casesOf("transfer-clear"), baseDeps(client)));
    expect(response.meta.attempts).toBe(2);
    expect(response.meta.repairs).toBe(0);
  });

  it("is 1 for a targeted repair", async () => {
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return reply(TRANSFER_COLLAPSED);
      return kind === "targeted" ? reply(TRANSFER_LIMIT_ITEMS) : designFromPrompt(call);
    };
    const { client } = scriptedClient(handler);
    const response = completed(await reviewStory(casesOf("transfer-clear"), baseDeps(client)));
    expect(response.meta.attempts).toBe(3);
    expect(response.meta.repairs).toBe(1);
  });

  it("adds the repair of an invalid reply to the targeted one, and counts a targeted repair whose call failed", async () => {
    let analysisCalls = 0;
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return (analysisCalls += 1) === 1 ? "not json" : reply(TRANSFER_COLLAPSED);
      if (kind === "rejected") return reply(TRANSFER_COLLAPSED);
      if (kind === "targeted") return new IcaError("timeout", "ICA did not respond.", true);
      return designFromPrompt(call);
    };
    const { client } = scriptedClient(handler);
    const response = completed(await reviewStory(casesOf("transfer-clear"), baseDeps(client)));
    // One repair of the invalid first reply, plus the targeted repair that was attempted (and failed).
    expect(response.meta.repairs).toBe(2);
    expect(response.meta.coverage!.status).toBe("partial");
  });
});

// ---------------------------------------------------------------------------------------------
// ica_bad_request: "Security scan failed - configuration error" (finding 5)
// ---------------------------------------------------------------------------------------------

describe("an HTTP 400 from ICA that is not about the temperature (finding 5)", () => {
  const scan = new IcaError("ica_bad_request", "ICA responded with HTTP 400: Security scan failed - configuration error", false, 400);

  it("is not retried without the temperature, does not mark the model as refusing it, and names the stage that failed", async () => {
    const handler: Handler = (call) => (kindOf(call) === "analysis" ? reply([...TRANSFER_COLLAPSED, ...TRANSFER_LIMIT_ITEMS]) : scan);
    const { client, calls } = scriptedClient(handler);
    const response = await reviewStory(casesOf("transfer-clear"), baseDeps(client));

    expect(response).toMatchObject({ status: "failed", error: { code: "ica_bad_request", retryable: false } });
    expect((response as { error: { message: string } }).error.message).toContain("test design (stage 2)");
    expect((response as { error: { message: string } }).error.message).toContain("Security scan failed");
    // One call per stage, both with the temperature: there is no second attempt of the refused one.
    expect(calls.map((call) => call.temperature)).toEqual([0.2, 0.2]);
    expect(temperatureRejectedFor("fake-model")).toBe(false);
  });

  it("names stage 1 when the first call is the one refused", async () => {
    const { client, calls } = scriptedClient(() => scan);
    const response = await reviewStory(casesOf("transfer-clear"), baseDeps(client));
    expect(response).toMatchObject({ status: "failed", error: { code: "ica_bad_request" } });
    expect((response as { error: { message: string } }).error.message).toContain("test analysis (stage 1)");
    expect(calls).toHaveLength(1);
  });

  it("keeps a cancellation as it was, without a stage in its message", async () => {
    const controller = new AbortController();
    controller.abort();
    const { client } = scriptedClient(() => reply(TRANSFER_COLLAPSED));
    const response = await reviewStory(casesOf("transfer-clear"), { ...baseDeps(client), signal: controller.signal });
    expect(response.status).toBe("failed");
    expect((response as { error: { message: string } }).error.message).not.toContain("(stage");
  });
});

// ---------------------------------------------------------------------------------------------
// Order independence (finding d)
// ---------------------------------------------------------------------------------------------

describe("the same items in any order give the same ids", () => {
  it("is stable for a story whose items tie on source and kind", async () => {
    const items = [...TRANSFER_COLLAPSED, ...TRANSFER_LIMIT_ITEMS];
    const run = async (list: ItemSpec[]) => {
      const { client } = scriptedClient((call) => (kindOf(call) === "analysis" ? reply(list) : designFromPrompt(call)));
      return completed(await reviewStory(casesOf("transfer-clear"), baseDeps(client))).meta.coverageItems!.map((entry) => `${entry.id}|${entry.kind}|${entry.description}`);
    };
    const forward = await run(items);
    expect(await run([...items].reverse())).toEqual(forward);
    expect(await run([...items.slice(5), ...items.slice(0, 5)])).toEqual(forward);
  });
});
