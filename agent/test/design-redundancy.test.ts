import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { CompletedResponse, CoverageItem, ReviewResponse } from "../src/contract/index.js";
import {
  ITEMS_BASE,
  ITEMS_PER_CRITERION,
  ITEMS_PER_CRITERION_WITH_RULES,
  maxCoverageItems,
  pruneRedundantItems,
  validateCoverageItems,
} from "../src/design/index.js";
import { ANALYSIS_STAGE_PROMPT } from "../src/design/prompts.js";
import { storyText, techniqueSignals, type TechniqueSignal } from "../src/knowledge/index.js";
import { reviewStory } from "../src/review/index.js";
import { analysisReply, baseDeps, designFromPrompt, kindOf, scriptedClient, type Handler, type ItemSpec } from "./design-fixtures.js";

/**
 * Calibration round 2 of the real golden run: over-generation (the model filled the item ceiling), the same condition tested
 * by three techniques, a decision signal that never fired for shipping-cost and loan-eligibility, and a repair rate that
 * came from a transition minimum. Stories are the real examples; the model is a scripted fake.
 */

const examples = new Map(
  readdirSync(new URL("../examples/", import.meta.url))
    .filter((name) => name.endsWith(".json"))
    .map((name) => [name.replace(".json", ""), JSON.parse(readFileSync(new URL(`../examples/${name}`, import.meta.url), "utf8")) as Record<string, unknown>] as const),
);
const example = (name: string) => examples.get(name)!;
const casesOf = (name: string) => ({ ...example(name), mode: "cases", casesInput: { closed: true } });
const completed = (response: ReviewResponse): CompletedResponse => {
  expect(response.status).toBe("completed");
  return response as CompletedResponse;
};

const story = { kind: "story" } as const;
const ac = (n: number) => ({ kind: "acceptance_criterion", id: `AC-${n}` }) as const;
const gap = (n: number, reason = "No observable outcome.") => ({ sourceRef: ac(n), reason });
const spec = (kind: string, technique: string, sourceRefs: object[], description: string, group?: string): ItemSpec => ({ kind, technique, sourceRefs, description, ...(group === undefined ? {} : { group }) });

const item = (id: string, kind: CoverageItem["kind"], technique: CoverageItem["technique"], refs: CoverageItem["sourceRefs"], description: string, group?: string): CoverageItem => ({
  id,
  kind,
  technique,
  sourceRefs: refs,
  description,
  risk: "medium",
  ...(group === undefined ? {} : { group }),
});
const none = { gappedCriteria: new Set<string>(), keepTransitions: false };
const codesOf = (result: ReturnType<typeof pruneRedundantItems>) => result.pruned.map((entry) => `${entry.code}:${entry.item.id}`);

// ---------------------------------------------------------------------------------------------
// (a) the smallest sufficient set
// ---------------------------------------------------------------------------------------------

describe("pruneRedundantItems: what the program removes by itself", () => {
  const pair = (criterion: number, numbers = "30 minutes") => [
    item("B1", "boundary", "boundary_value_analysis", [ac(criterion)], `Just under ${numbers}`, "the limit"),
    item("B2", "boundary", "boundary_value_analysis", [ac(criterion)], `Exactly ${numbers}`, "the limit"),
  ];

  it("removes a partition of the same value the boundary pair already hits (they share a number)", () => {
    const partition = item("P1", "partition", "equivalence_partitioning", [ac(3)], "A session idle for less than 30 minutes stays active");
    const result = pruneRedundantItems([...pair(3), partition], none);
    expect(codesOf(result)).toEqual(["partition_subsumed_by_boundary:P1"]);
    expect(result.items.map((entry) => entry.id)).toEqual(["B1", "B2"]);
  });

  it("removes a partition of an unnamed threshold when neither it nor its boundaries name a number", () => {
    const boundaries = [
      item("B1", "boundary", "boundary_value_analysis", [ac(2)], "The attempt just before the lock threshold", "lock threshold"),
      item("B2", "boundary", "boundary_value_analysis", [ac(2)], "The attempt that reaches the lock threshold", "lock threshold"),
    ];
    const partition = item("P1", "partition", "equivalence_partitioning", [ac(2)], "Fewer failed attempts than the threshold");
    expect(codesOf(pruneRedundantItems([...boundaries, partition], none))).toEqual(["partition_subsumed_by_boundary:P1"]);
  });

  it("keeps a partition of an unordered class: it names no value of the boundary and the boundaries name one", () => {
    const partition = item("P1", "partition", "equivalence_partitioning", [ac(1)], "An executable file type is refused");
    expect(pruneRedundantItems([...pair(1, "5 MB"), partition], none).pruned).toEqual([]);
  });

  it("keeps a partition on a criterion that has no boundary pair, or only half of one", () => {
    const partition = item("P1", "partition", "equivalence_partitioning", [ac(2)], "A value of 30 minutes");
    expect(pruneRedundantItems([...pair(3), partition], none).pruned).toEqual([]);
    const half = item("B1", "boundary", "boundary_value_analysis", [ac(2)], "At 30 minutes", "the limit");
    expect(pruneRedundantItems([half, partition], none).pruned).toEqual([]);
    const ungrouped = [item("B1", "boundary", "boundary_value_analysis", [ac(2)], "At 30 minutes"), item("B2", "boundary", "boundary_value_analysis", [ac(2)], "Over 30 minutes")];
    expect(pruneRedundantItems([...ungrouped, partition], none).pruned).toEqual([]);
  });

  it("removes a lone transition that restates a threshold, and keeps it for a lifecycle or when two transitions share a criterion", () => {
    const transition = item("T1", "transition", "state_transition", [ac(3)], "The session goes from active to expired after 30 minutes");
    expect(codesOf(pruneRedundantItems([...pair(3), transition], none))).toEqual(["lone_transition_restates_threshold:T1"]);
    expect(pruneRedundantItems([...pair(3), transition], { ...none, keepTransitions: true }).pruned).toEqual([]);
    const second = item("T2", "transition", "state_transition", [ac(3)], "An expired session cannot become active again");
    expect(pruneRedundantItems([...pair(3), transition, second], none).pruned).toEqual([]);
    expect(pruneRedundantItems([transition], none).pruned).toEqual([]);
  });

  it("removes an item whose only criteria are declared gaps, keeps one that also cites the story, and never removes the main flow", () => {
    const onlyGapped = item("I1", "acceptance", "acceptance_criteria_based", [ac(4)], "The session never expires");
    const withStory = item("I2", "acceptance", "acceptance_criteria_based", [story, ac(4)], "The user stays signed in");
    const main = item("I0", "main_flow", "acceptance_criteria_based", [ac(4)], "A user signs in");
    const result = pruneRedundantItems([main, onlyGapped, withStory], { gappedCriteria: new Set(["AC-4"]), keepTransitions: false });
    expect(codesOf(result)).toEqual(["gap_criterion:I1"]);
    expect(result.items.map((entry) => entry.id)).toEqual(["I0", "I2"]);
  });
});

describe("the same condition is not tested three ways (login-ambiguous, real v2 shape)", () => {
  const LOGIN_TRIPLE: ItemSpec[] = [
    spec("main_flow", "acceptance_criteria_based", [story], "Cubrir el inicio de sesión exitoso de un usuario"),
    spec("partition", "equivalence_partitioning", [ac(2)], "Cubrir una cantidad de intentos fallidos inferior al umbral"),
    spec("partition", "equivalence_partitioning", [ac(2)], "Cubrir la cantidad de intentos fallidos que alcanza el umbral"),
    spec("boundary", "boundary_value_analysis", [ac(2)], "Cubrir el intento fallido anterior al umbral de bloqueo", "Umbral de intentos fallidos"),
    spec("boundary", "boundary_value_analysis", [ac(2)], "Cubrir el intento fallido que alcanza el umbral de bloqueo", "Umbral de intentos fallidos"),
    spec("transition", "state_transition", [ac(2)], "Cubrir la transición de la cuenta a bloqueada"),
    spec("negative", "error_guessing", [ac(2)], "Cubrir que una cuenta bloqueada no acceda"),
    spec("partition", "equivalence_partitioning", [ac(3)], "Cubrir una inactividad inferior a 30 minutos"),
    spec("partition", "equivalence_partitioning", [ac(3)], "Cubrir una inactividad superior a 30 minutos"),
    spec("boundary", "boundary_value_analysis", [ac(3)], "Cubrir la sesión exactamente a los 30 minutos", "Límite de 30 minutos"),
    spec("boundary", "boundary_value_analysis", [ac(3)], "Cubrir la sesión justo después de los 30 minutos", "Límite de 30 minutos"),
    spec("transition", "state_transition", [ac(3)], "Cubrir la transición de sesión activa a expirada tras 30 minutos"),
  ];

  it("keeps the main flow, the boundary pairs and the negative: 12 items become 6, and says what it removed", async () => {
    const handler: Handler = (call) => (kindOf(call) === "analysis" ? analysisReply(LOGIN_TRIPLE, { coverageGaps: [gap(1), gap(4)] }) : designFromPrompt(call));
    const { client, calls } = scriptedClient(handler);
    const response = completed(await reviewStory(casesOf("login-ambiguous"), baseDeps(client)));

    expect(calls.map(kindOf)).toEqual(["analysis", "design"]);
    const items = response.meta.coverageItems!;
    expect(items.map((entry) => entry.kind)).toEqual(["main_flow", "boundary", "boundary", "negative", "boundary", "boundary"]);
    expect(response.testCases).toHaveLength(6);
    expect(response.meta.coverage).toMatchObject({ status: "complete", items: 6, covered: 6 });
    const pruned = response.meta.coverage!.pruned!;
    expect(pruned).toHaveLength(6);
    expect(pruned.filter((line) => line.startsWith("partition_subsumed_by_boundary:"))).toHaveLength(4);
    expect(pruned.filter((line) => line.startsWith("lone_transition_restates_threshold:"))).toHaveLength(2);
    expect(response.coverageGaps.map((entry) => entry.sourceRef.id)).toEqual(["AC-1", "AC-4"]);
    expect(response.meta.repairs).toBe(0);
  });

  it("does not remove anything, and says nothing, when the analysis is already minimal", async () => {
    const minimal = LOGIN_TRIPLE.filter((entry) => entry.kind === "main_flow" || entry.kind === "boundary" || entry.kind === "negative");
    const { client } = scriptedClient((call) => (kindOf(call) === "analysis" ? analysisReply(minimal, { coverageGaps: [gap(1), gap(4)] }) : designFromPrompt(call)));
    const response = completed(await reviewStory(casesOf("login-ambiguous"), baseDeps(client)));
    expect(response.meta.coverage).not.toHaveProperty("pruned");
    expect(response.testCases).toHaveLength(minimal.length);
  });

  it("keeps the items of a gapped criterion that states a concrete value: the gap is not trusted to mean 'nothing to test'", async () => {
    const { client } = scriptedClient((call) => (kindOf(call) === "analysis" ? analysisReply(LOGIN_TRIPLE.filter((entry) => entry.kind !== "partition" && entry.kind !== "transition"), { coverageGaps: [gap(1), gap(3), gap(4)] }) : designFromPrompt(call)));
    const response = completed(await reviewStory(casesOf("login-ambiguous"), baseDeps(client)));
    expect(response.meta.coverageItems!.filter((entry) => entry.sourceRefs.some((ref) => ref.id === "AC-3"))).toHaveLength(2);
  });

  it("asks for the smallest sufficient set in the prompt", () => {
    expect(ANALYSIS_STAGE_PROMPT).toContain("The smallest sufficient set");
    expect(ANALYSIS_STAGE_PROMPT).toContain("never cover the same condition with two techniques");
    expect(ANALYSIS_STAGE_PROMPT).toContain("do not add partition items for classes the boundary pairs hit");
    expect(ANALYSIS_STAGE_PROMPT).toContain("never to restate a threshold");
    expect(ANALYSIS_STAGE_PROMPT).toContain("Write NO item for a criterion you declare as a gap");
  });
});

// ---------------------------------------------------------------------------------------------
// (b) the ceiling
// ---------------------------------------------------------------------------------------------

describe("the item ceiling is a ceiling, calibrated on the single-call baseline", () => {
  it("is 3 per criterion plus 2, and 4 per criterion plus 2 when a decision table applies", () => {
    expect([ITEMS_PER_CRITERION, ITEMS_PER_CRITERION_WITH_RULES, ITEMS_BASE]).toEqual([3, 4, 2]);
    expect([0, 1, 3, 4, 5].map((n) => maxCoverageItems(n))).toEqual([5, 5, 11, 14, 17]);
    expect([0, 1, 3, 4, 5].map((n) => maxCoverageItems(n, true))).toEqual([6, 6, 14, 18, 22]);
  });

  it("does not starve discount-rules, the legitimate decision table: its single-call runs had 15 and 16 cases", () => {
    const signals = techniqueSignals(storyText(example("discount-rules") as never));
    expect(signals.some((signal) => signal.kind === "decision")).toBe(true);
    expect(maxCoverageItems((example("discount-rules").acceptanceCriteria as unknown[]).length, true)).toBeGreaterThanOrEqual(16);
  });

  it("flags too many items (not repairable) and the message says it is not a target; a decision signal raises it", () => {
    const many = Array.from({ length: 15 }, (_, index) => item(`CI-${String(index + 1).padStart(3, "0")}`, index === 0 ? "main_flow" : "acceptance", "acceptance_criteria_based", index === 0 ? [story, ac(1)] : [ac((index % 4) + 1)], `Item ${index}`));
    const context = { criteria: ["AC-1", "AC-2", "AC-3", "AC-4"], gaps: [] };
    const flagged = validateCoverageItems(many, context).find((check) => check.code === "too_many_items")!;
    expect(flagged.repairable).toBe(false);
    expect(flagged.message).toContain("the ceiling is 14");
    expect(flagged.message).toContain("a ceiling, not a target");
    const decision: TechniqueSignal[] = [{ kind: "decision", evidence: ["rule set"] }];
    // With rules the ceiling is 18; the missing decision items are a different check.
    expect(validateCoverageItems(many, { ...context, signals: decision }).map((check) => check.code)).not.toContain("too_many_items");
  });

  it("tells the model the ceiling and that it is not a target", () => {
    expect(ANALYSIS_STAGE_PROMPT).toContain("The ceiling is 3*N + 2 (4*N + 2 when a decision table applies): a ceiling, not a target");
    expect(ANALYSIS_STAGE_PROMPT).toContain("Stop as soon as each criterion is covered");
  });
});

describe("a partition may stand beside boundary pairs (the technique minimum)", () => {
  const criteria = { criteria: ["AC-1"], gaps: [] };
  const main = item("CI-001", "main_flow", "acceptance_criteria_based", [story, ac(1)], "Main");
  const alone = item("CI-002", "partition", "equivalence_partitioning", [ac(1)], "An executable file type is refused");
  const pair = [item("CI-003", "boundary", "boundary_value_analysis", [ac(1)], "At 5 MB", "size"), item("CI-004", "boundary", "boundary_value_analysis", [ac(1)], "Over 5 MB", "size")];

  it("needs two classes when there are no boundaries, and one is enough beside a boundary pair", () => {
    expect(validateCoverageItems([main, alone], criteria).map((check) => check.code)).toContain("technique_minimum");
    expect(validateCoverageItems([main, alone, ...pair], criteria).map((check) => check.code)).not.toContain("technique_minimum");
  });
});

// ---------------------------------------------------------------------------------------------
// (d) the decision signal and the state signal, on every real story
// ---------------------------------------------------------------------------------------------

describe("the decision signal fires for rule sets and only for them (the real stories)", () => {
  const kindsOf = (name: string) => techniqueSignals(storyText(example(name) as never)).map((signal) => signal.kind);

  it.each(["shipping-cost", "loan-eligibility", "discount-rules", "sms-notification"])("%s has a decision signal", (name) => {
    expect(kindsOf(name)).toContain("decision");
  });

  it.each(["search-filter", "weekly-report", "no-criteria", "age-verification", "file-upload", "transfer-clear", "admin-deactivate", "login-ambiguous", "injection-attempt", "seat-booking"])("%s has none (no false positive)", (name) => {
    expect(kindsOf(name)).not.toContain("decision");
  });

  it("names the evidence of a rule set, so the repair says why", () => {
    const evidence = techniqueSignals(storyText(example("shipping-cost") as never)).find((signal) => signal.kind === "decision")!.evidence.join(" ");
    expect(evidence).toContain("rule set: 3 lines with a number and an outcome");
  });

  it("needs three rules with two different outcomes: three limits with the same outcome are independent validations", () => {
    const rules = (outcomes: string[]) => outcomes.map((outcome, index) => `AC-${index + 1} A value over ${index + 5} is ${outcome}.`).join("\n");
    expect(techniqueSignals(rules(["rejected", "rejected", "rejected"])).map((signal) => signal.kind)).not.toContain("decision");
    expect(techniqueSignals(rules(["rejected", "approved"])).map((signal) => signal.kind)).not.toContain("decision");
    expect(techniqueSignals(rules(["rejected", "approved", "rejected"])).map((signal) => signal.kind)).toContain("decision");
  });

  it("makes the analysis repair a rule set that has no decision-rule item, asking for decision rules and nothing else", async () => {
    const items = [
      spec("main_flow", "acceptance_criteria_based", [story], "A shopper sees the shipping cost"),
      spec("boundary", "boundary_value_analysis", [ac(1)], "An order of exactly 50.00", "free standard shipping"),
      spec("boundary", "boundary_value_analysis", [ac(1)], "An order just over 50.00", "free standard shipping"),
      spec("acceptance", "acceptance_criteria_based", [ac(2)], "Express shipping costs 9.99"),
      spec("acceptance", "acceptance_criteria_based", [ac(3)], "Express over 50.00 costs 4.99"),
      spec("acceptance", "acceptance_criteria_based", [ac(4)], "The cost is shown before confirming"),
    ];
    const rules = [spec("decision_rule", "decision_table", [ac(1), ac(2), ac(3)], "Standard, order over 50.00: free"), spec("decision_rule", "decision_table", [ac(1), ac(2), ac(3)], "Express, order over 50.00: 4.99")];
    let repairMessage = "";
    const { client, calls } = scriptedClient((call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return analysisReply(items);
      if (kind === "targeted") {
        repairMessage = call.messages[call.messages.length - 1]!.content;
        return analysisReply(rules);
      }
      return designFromPrompt(call);
    });
    const response = completed(await reviewStory(casesOf("shipping-cost"), baseDeps(client)));
    expect(calls.map(kindOf)).toEqual(["analysis", "targeted", "design"]);
    expect(repairMessage).toContain("no decision-rule item exists");
    expect(repairMessage).toContain("rule set");
    expect(response.meta.coverageItems!.filter((entry) => entry.kind === "decision_rule")).toHaveLength(2);
    expect(response.meta.coverage!.status).toBe("complete");
  });
});

describe("the state signal does not ask for transitions for a threshold (injection-attempt, login-ambiguous)", () => {
  const required = (name: string) => techniqueSignals(storyText(example(name) as never)).some((signal) => signal.kind === "state");

  it.each(["admin-deactivate", "seat-booking"])("%s is a lifecycle: transitions are required", (name) => {
    expect(required(name)).toBe(true);
  });

  it.each(["injection-attempt", "login-ambiguous", "transfer-clear", "loan-eligibility", "sms-notification", "age-verification"])("%s is not", (name) => {
    expect(required(name)).toBe(false);
  });

  it("does not repair a lone transition on an expiry story: it is removed, and the technique minimum no longer fires", async () => {
    const items = [
      spec("main_flow", "acceptance_criteria_based", [story], "A user recovers access"),
      spec("acceptance", "acceptance_criteria_based", [ac(1)], "The link is sent to the registered email"),
      spec("boundary", "boundary_value_analysis", [ac(2)], "The link just before 24 hours", "24-hour expiry"),
      spec("boundary", "boundary_value_analysis", [ac(2)], "The link at 24 hours", "24-hour expiry"),
      spec("transition", "state_transition", [ac(2)], "The link goes from valid to expired after 24 hours"),
    ];
    const { client, calls } = scriptedClient((call) => (kindOf(call) === "analysis" ? analysisReply(items, { coverageGaps: [gap(3)] }) : designFromPrompt(call)));
    const response = completed(await reviewStory(casesOf("injection-attempt"), baseDeps(client)));
    expect(calls.map(kindOf)).toEqual(["analysis", "design"]);
    expect(response.meta.coverage!.status).toBe("complete");
    expect(response.meta.repairs).toBe(0);
    expect(response.meta.coverageItems!.some((entry) => entry.technique === "state_transition")).toBe(false);
  });
});
