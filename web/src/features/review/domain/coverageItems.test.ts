import { describe, expect, it } from "vitest";
import type { CoverageItem, ResponseMeta } from "@contract";
import {
  MAIN_FLOW_COVERED_TEXT,
  MAIN_FLOW_MISSING_TEXT,
  buildCoverageOverview,
  coverageMetaOf,
  describeCoverageCheck,
  describeCoverageChecks,
} from "./coverageItems";
import { makeTestCase } from "../../../test/builders";

const story = { kind: "story" } as const;
const ac1 = { kind: "acceptance_criterion", id: "AC-1" } as const;

const item = (id: string, overrides: Partial<CoverageItem> = {}): CoverageItem => ({
  id,
  sourceRefs: [ac1],
  technique: "equivalence_partitioning",
  kind: "partition",
  description: `Item ${id}`,
  risk: "medium",
  ...overrides,
});

const MAIN: CoverageItem = item("CI-001", { kind: "main_flow", technique: "acceptance_criteria_based", sourceRefs: [story, ac1], risk: "high" });
const meta = (extra: Partial<ResponseMeta> = {}): ResponseMeta => ({ model: "m", attempts: 1, ...extra });

describe("describeCoverageCheck (K-11): the check codes of the validators, in plain Spanish", () => {
  const KNOWN = [
    "main_flow_missing",
    "main_flow_multiple",
    "criterion_uncovered",
    "duplicate_item_id",
    "boundary_without_group",
    "boundary_unpaired",
    "technique_minimum",
    "too_few_items",
    "too_many_items",
    "case_missing",
    "orphan_case",
    "duplicate_case_id",
    "duplicate_case_for_item",
    "technique_mismatch",
    "source_refs_outside_item",
    "criterion_declared_gap_but_testable",
    "missing_signal_boundary",
    "missing_signal_decision",
    "missing_signal_transition",
  ] as const;

  it.each(KNOWN)("has its own sentence for %s, and the sentence does not repeat the agent's English", (code) => {
    const sentence = describeCoverageCheck(`${code}: The agent's own English text, with CI-004 in it.`);
    expect(sentence).not.toBe(describeCoverageCheck("never_heard_of_it: x"));
    expect(sentence).not.toContain("agent's own English");
    expect(sentence).not.toContain(code);
    expect(sentence.endsWith(".")).toBe(true);
  });

  it("names the stage whose automatic repair did not finish", () => {
    expect(describeCoverageCheck("targeted_repair_stage_1: model said no")).toContain("análisis de pruebas (etapa 1)");
    expect(describeCoverageCheck("targeted_repair_stage_2: model said no")).toContain("diseño de los casos (etapa 2)");
  });

  it("uses one generic sentence for a code it does not know, a malformed entry or an empty one, and never echoes the text", () => {
    const generic = describeCoverageCheck("something_new: SECRET-AGENT-TEXT");
    expect(generic).toContain("no reconoce");
    for (const odd of ["SECRET-AGENT-TEXT without a code", "", ": no code", "UPPER_CASE: x", "has space: x", `${"a".repeat(200)}: too long a code`]) {
      expect(describeCoverageCheck(odd)).toBe(generic);
    }
    expect(generic).not.toContain("SECRET");
  });

  it("says each sentence once and keeps the order of the first appearance", () => {
    expect(describeCoverageChecks(["case_missing: a", "main_flow_missing: b", "case_missing: c", "x_y: z", "other_one: z"])).toEqual([
      describeCoverageCheck("case_missing: a"),
      describeCoverageCheck("main_flow_missing: b"),
      describeCoverageCheck("x_y: z"),
    ]);
  });
});

describe("buildCoverageOverview (K-11)", () => {
  it("is null for a response without coverage items and without failed checks: the single-call modes show nothing new", () => {
    expect(buildCoverageOverview(meta(), [makeTestCase("TC-001")])).toBeNull();
    expect(buildCoverageOverview(meta({ coverageItems: [] }), [])).toBeNull();
    expect(buildCoverageOverview(meta({ coverage: { items: 0, covered: 0, mainFlowCovered: false, status: "complete" } }), [])).toBeNull();
  });

  it("lists each item with the cases that cover it, in the order of the response, and counts the covered ones", () => {
    const overview = buildCoverageOverview(
      meta({ coverageItems: [MAIN, item("CI-002"), item("CI-003")], coverage: { items: 3, covered: 3, mainFlowCovered: true, status: "complete" } }),
      [makeTestCase("TC-001", { coverageItemId: "CI-001" }), makeTestCase("TC-002", { coverageItemId: "CI-002" }), makeTestCase("TC-003", { coverageItemId: "CI-002" }), makeTestCase("TC-004")],
    )!;
    expect(overview.rows.map((row) => [row.item.id, row.testCaseIds])).toEqual([
      ["CI-001", ["TC-001"]],
      ["CI-002", ["TC-002", "TC-003"]],
      ["CI-003", []],
    ]);
    expect(overview.itemCount).toBe(3);
    expect(overview.coveredCount).toBe(2);
    expect(overview.status).toBe("complete");
  });

  it("computes the main flow from the cases that exist now, not from what the agent claimed", () => {
    const claimed = meta({ coverageItems: [MAIN, item("CI-002")], coverage: { items: 2, covered: 2, mainFlowCovered: true, status: "complete" } });
    expect(buildCoverageOverview(claimed, [makeTestCase("TC-001", { coverageItemId: "CI-001" })])!.mainFlow).toBe("covered");
    expect(buildCoverageOverview(claimed, [makeTestCase("TC-002", { coverageItemId: "CI-002" })])!.mainFlow).toBe("missing");
    expect(MAIN_FLOW_COVERED_TEXT).toBe("Flujo principal cubierto");
    expect(MAIN_FLOW_MISSING_TEXT).toBe("Falta el flujo principal");
  });

  it("says the main flow is missing when no item represents it at all", () => {
    const overview = buildCoverageOverview(meta({ coverageItems: [item("CI-002")] }), [makeTestCase("TC-001", { coverageItemId: "CI-002" })])!;
    expect(overview.mainFlow).toBe("missing");
    expect(overview.status).toBe("unknown");
  });

  it("carries a partial result with its checks as written and as sentences, even when there are no items", () => {
    const checks = ["main_flow_missing: the main flow is missing", "targeted_repair_stage_1: nope", "main_flow_missing: again"];
    const overview = buildCoverageOverview(meta({ coverage: { items: 0, covered: 0, mainFlowCovered: false, status: "partial", failedChecks: checks } }), [])!;
    expect(overview.status).toBe("partial");
    expect(overview.failedChecks).toEqual(checks);
    expect(overview.problems).toHaveLength(2);
    expect(overview.rows).toEqual([]);
  });

  it("keeps the knowledge the agent used, when it says so", () => {
    const overview = buildCoverageOverview(meta({ coverageItems: [MAIN], knowledgeVersion: "1.0.0", knowledgeModules: ["acceptance-criteria"] }), [])!;
    expect(overview.knowledgeVersion).toBe("1.0.0");
    expect(overview.knowledgeModules).toEqual(["acceptance-criteria"]);
    expect(buildCoverageOverview(meta({ coverageItems: [MAIN] }), [])!.knowledgeModules).toEqual([]);
  });
});

describe("coverageMetaOf", () => {
  it("prefers the meta of the cases response, because the merged response keeps the analysis' own", () => {
    const analysis = { meta: meta() };
    const casesMeta = meta({ coverageItems: [MAIN] });
    expect(coverageMetaOf(analysis, casesMeta)).toBe(casesMeta);
    expect(coverageMetaOf(analysis, undefined)).toBe(analysis.meta);
  });
});
