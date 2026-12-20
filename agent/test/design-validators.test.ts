import { describe, expect, it } from "vitest";
import type { CoverageItem, TestCase } from "../src/contract/index.js";
import {
  ITEMS_BASE,
  ITEMS_PER_CRITERION,
  KIND_ORDER,
  canonicalizeItems,
  describeChecks,
  maxCoverageItems,
  normalizeCases,
  remainingChecks,
  repairableChecks,
  validateCases,
  validateCoverageItems,
} from "../src/design/index.js";

const story = { kind: "story" as const };
const ac = (n: number) => ({ kind: "acceptance_criterion" as const, id: `AC-${n}` });
let counter = 0;
const item = (overrides: Partial<CoverageItem> = {}): CoverageItem => {
  counter += 1;
  return {
    id: `CI-${String(counter).padStart(3, "0")}`,
    sourceRefs: [ac(1)],
    technique: "acceptance_criteria_based",
    kind: "acceptance",
    description: "something to cover",
    risk: "medium",
    ...overrides,
  };
};
const mainFlow = (overrides: Partial<CoverageItem> = {}) => item({ kind: "main_flow", sourceRefs: [story, ac(1)], ...overrides });
const codes = (checks: ReadonlyArray<{ code: string }>) => checks.map((check) => check.code);
const CRITERIA = ["AC-1", "AC-2", "AC-3"];
const context = (gaps: Array<{ kind: "acceptance_criterion"; id: string }> = [], criteria = CRITERIA) => ({ criteria, gaps });

/** A complete analysis: the base the failing cases below break one rule at a time. */
const complete = (): CoverageItem[] => [
  mainFlow({ id: "CI-001" }),
  item({ id: "CI-002", sourceRefs: [ac(2)] }),
  item({ id: "CI-003", sourceRefs: [ac(3)] }),
];

describe("validateCoverageItems (K-07)", () => {
  it("accepts a complete analysis", () => {
    expect(validateCoverageItems(complete(), context())).toEqual([]);
  });

  it("asks for the main flow when there is none, and says what it is", () => {
    const checks = validateCoverageItems(complete().filter((entry) => entry.kind !== "main_flow"), context());
    expect(codes(checks)).toContain("main_flow_missing");
    const check = checks.find((entry) => entry.code === "main_flow_missing")!;
    expect(check.repairable).toBe(true);
    expect(check.message).toContain("primary intent");
  });

  it("reports a second main flow as something the code fixes", () => {
    const checks = validateCoverageItems([...complete(), mainFlow({ id: "CI-004" })], context());
    expect(checks.find((entry) => entry.code === "main_flow_multiple")).toMatchObject({ ids: ["CI-001", "CI-004"], fixedByCode: true, repairable: false });
  });

  it("reports every criterion that has neither an item nor a gap, and a gap makes it not needed (AC-K3)", () => {
    const without = complete().filter((entry) => entry.id !== "CI-003");
    const checks = validateCoverageItems(without, context());
    expect(checks.find((entry) => entry.code === "criterion_uncovered")).toMatchObject({ ids: ["AC-3"], repairable: true });
    expect(codes(validateCoverageItems(without, context([ac(3)])))).not.toContain("criterion_uncovered");
  });

  it("reports duplicated item ids", () => {
    const checks = validateCoverageItems([...complete(), item({ id: "CI-002", sourceRefs: [ac(2)] })], context());
    expect(checks.find((entry) => entry.code === "duplicate_item_id")).toMatchObject({ ids: ["CI-002"], fixedByCode: true });
  });

  it("wants a group on every boundary item and a pair in every group", () => {
    const ungrouped = [...complete(), item({ kind: "boundary", technique: "boundary_value_analysis", sourceRefs: [ac(3)] })];
    expect(codes(validateCoverageItems(ungrouped, context()))).toContain("boundary_without_group");

    const single = [...complete(), item({ id: "CI-010", kind: "boundary", technique: "boundary_value_analysis", sourceRefs: [ac(3)], group: "limit 30" })];
    const unpaired = validateCoverageItems(single, context()).find((entry) => entry.code === "boundary_unpaired")!;
    expect(unpaired).toMatchObject({ ids: ["CI-010"], repairable: true });
    expect(unpaired.message).toContain('"limit 30"');

    const pair = [...single, item({ id: "CI-011", kind: "boundary", technique: "boundary_value_analysis", sourceRefs: [ac(3)], group: "limit 30" })];
    const pairChecks = codes(validateCoverageItems(pair, context()));
    expect(pairChecks).not.toContain("boundary_unpaired");
    expect(pairChecks).not.toContain("boundary_without_group");
  });

  it("enforces the technique minimums only for techniques that are used", () => {
    expect(codes(validateCoverageItems(complete(), context()))).not.toContain("technique_minimum");
    for (const technique of ["equivalence_partitioning", "decision_table", "state_transition", "boundary_value_analysis"] as const) {
      const checks = validateCoverageItems([...complete(), item({ technique, kind: technique === "decision_table" ? "decision_rule" : "acceptance" })], context());
      const minimum = checks.find((entry) => entry.code === "technique_minimum");
      expect(minimum?.message, technique).toContain(technique);
      expect(minimum?.repairable).toBe(true);
    }
    const twoRules = [...complete(), item({ technique: "decision_table", kind: "decision_rule" }), item({ technique: "decision_table", kind: "decision_rule" })];
    expect(codes(validateCoverageItems(twoRules, context()))).not.toContain("technique_minimum");
  });

  it("keeps the count between one item per testable criterion and a cap derived from the criteria", () => {
    expect(maxCoverageItems(3)).toBe(ITEMS_PER_CRITERION * 3 + ITEMS_BASE);
    expect(maxCoverageItems(0)).toBe(ITEMS_PER_CRITERION + ITEMS_BASE);
    expect(codes(validateCoverageItems([mainFlow()], context()))).toContain("too_few_items");
    // A criterion declared as a gap lowers the minimum.
    expect(codes(validateCoverageItems([mainFlow(), item({ sourceRefs: [ac(2)] })], context([ac(3)])))).not.toContain("too_few_items");
    const many = Array.from({ length: maxCoverageItems(3) + 1 }, (_, index) => item({ id: `CI-${String(index + 1).padStart(3, "0")}`, sourceRefs: [ac((index % 3) + 1)] }));
    const checks = validateCoverageItems([mainFlow({ id: "CI-100" }), ...many], context());
    expect(checks.find((entry) => entry.code === "too_many_items")).toMatchObject({ repairable: false });
  });

  it("separates what the model can fix, what the code fixes and what stays", () => {
    const checks = validateCoverageItems([...complete().filter((entry) => entry.id !== "CI-003"), mainFlow({ id: "CI-009" })], context());
    expect(codes(repairableChecks(checks))).toEqual(["criterion_uncovered"]);
    expect(codes(remainingChecks(checks))).toEqual(["criterion_uncovered"]);
    expect(describeChecks(remainingChecks(checks))[0]).toMatch(/^criterion_uncovered: /);
  });
});

const makeCase = (id: string, coverageItemId: string | undefined, overrides: Partial<TestCase> = {}): TestCase => ({
  id,
  title: `Case ${id}`,
  sourceRefs: [ac(1)],
  technique: "acceptance_criteria_based",
  techniqueRationale: "fits",
  type: "positive",
  priority: "medium",
  preconditions: [],
  testData: [],
  steps: ["step"],
  expectedResult: "ok",
  missingInformation: [],
  assumptionIds: [],
  reviewStatus: "proposed",
  ...(coverageItemId === undefined ? {} : { coverageItemId }),
  ...overrides,
});

describe("validateCases (K-06, K-07)", () => {
  const items = canonicalizeItems(complete(), CRITERIA);
  const cases = () => items.map((entry, index) => makeCase(`TC-00${index + 1}`, entry.id, { technique: entry.technique, sourceRefs: entry.sourceRefs }));

  it("accepts exactly one case per item", () => {
    expect(validateCases(cases(), items)).toEqual([]);
  });

  it("reports the items without a case and asks for them (AC-K3)", () => {
    const checks = validateCases(cases().slice(0, 2), items);
    expect(checks.find((entry) => entry.code === "case_missing")).toMatchObject({ ids: ["CI-003"], repairable: true });
  });

  it("reports a case without an item, or with an unknown one, as an orphan the code drops", () => {
    const checks = validateCases([...cases(), makeCase("TC-009", undefined), makeCase("TC-010", "CI-099")], items);
    expect(checks.find((entry) => entry.code === "orphan_case")).toMatchObject({ ids: ["TC-009", "TC-010"], fixedByCode: true, repairable: false });
  });

  it("reports duplicated case ids and a second case for one item", () => {
    const list = cases();
    const checks = validateCases([...list, makeCase("TC-001", items[1]!.id, { technique: items[1]!.technique, sourceRefs: items[1]!.sourceRefs })], items);
    expect(checks.find((entry) => entry.code === "duplicate_case_id")?.ids).toEqual(["TC-001"]);
    expect(checks.find((entry) => entry.code === "duplicate_case_for_item")?.ids).toEqual([items[1]!.id]);
  });

  it("reports a case whose technique differs from its item's, and refs outside the item's", () => {
    const list = cases();
    list[0] = { ...list[0]!, technique: "exploratory" };
    list[1] = { ...list[1]!, sourceRefs: [ac(3)] };
    const checks = validateCases(list, items);
    expect(checks.find((entry) => entry.code === "technique_mismatch")).toMatchObject({ ids: [items[0]!.id], repairable: true });
    expect(checks.find((entry) => entry.code === "source_refs_outside_item")).toMatchObject({ ids: [items[1]!.id], repairable: true });
  });

  it("allows a case to cite a subset of the refs of its item", () => {
    const list = cases();
    list[0] = { ...list[0]!, sourceRefs: [story] };
    expect(validateCases(list, items)).toEqual([]);
  });
});

describe("canonicalizeItems (K-08)", () => {
  it("orders by source (the story, then the criteria in story order), then by kind, and renumbers", () => {
    const shuffled = [
      item({ id: "CI-050", sourceRefs: [ac(3)], kind: "negative", technique: "error_guessing" }),
      item({ id: "CI-051", sourceRefs: [ac(2)], kind: "acceptance" }),
      item({ id: "CI-052", sourceRefs: [ac(3)], kind: "boundary", technique: "boundary_value_analysis", group: "g" }),
      mainFlow({ id: "CI-053" }),
    ];
    const result = canonicalizeItems(shuffled, CRITERIA);
    expect(result.map((entry) => entry.id)).toEqual(["CI-001", "CI-002", "CI-003", "CI-004"]);
    expect(result.map((entry) => entry.kind)).toEqual(["main_flow", "acceptance", "boundary", "negative"]);
    expect(KIND_ORDER[0]).toBe("main_flow");
  });

  it("gives the same ids to the same items however the model ordered them", () => {
    const base = complete();
    const reversed = [...base].reverse();
    expect(canonicalizeItems(reversed, CRITERIA).map((entry) => [entry.id, entry.description, entry.kind])).toEqual(
      canonicalizeItems(base, CRITERIA).map((entry) => [entry.id, entry.description, entry.kind]),
    );
  });

  it("keeps the main flow that cites the story and turns the others into acceptance items", () => {
    const result = canonicalizeItems([item({ kind: "main_flow", sourceRefs: [ac(2)] }), mainFlow(), item({ sourceRefs: [ac(3)] })], CRITERIA);
    expect(result.filter((entry) => entry.kind === "main_flow")).toHaveLength(1);
    expect(result[0]!.sourceRefs).toContainEqual(story);
  });

  it("is stable among items of the same source and kind, and ignores nothing", () => {
    const a = item({ sourceRefs: [ac(1)], description: "first" });
    const b = item({ sourceRefs: [ac(1)], description: "second" });
    expect(canonicalizeItems([a, b], CRITERIA).map((entry) => entry.description)).toEqual(["first", "second"]);
  });
});

describe("normalizeCases", () => {
  const items = canonicalizeItems(complete(), CRITERIA);
  it("drops orphans, keeps the first case of an item, follows the item order, renumbers and sets the risk", () => {
    const raw = [
      makeCase("TC-007", items[2]!.id),
      makeCase("TC-003", items[0]!.id),
      makeCase("TC-004", items[0]!.id, { title: "second case of the same item" }),
      makeCase("TC-005", "CI-099"),
      makeCase("TC-006", undefined),
    ];
    const result = normalizeCases(raw, items);
    expect(result.map((testCase) => [testCase.id, testCase.coverageItemId])).toEqual([
      ["TC-001", items[0]!.id],
      ["TC-002", items[2]!.id],
    ]);
    expect(result[0]!.title).toBe("Case TC-003");
    expect(result.every((testCase) => testCase.riskLevel !== undefined)).toBe(true);
  });
});
