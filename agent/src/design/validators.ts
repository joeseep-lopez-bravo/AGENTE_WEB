import type { CoverageItem, SourceRef, TestCase } from "../contract/index.js";

/**
 * Deterministic validators of the two-stage case design (K-07). They are pure: the coverage items or the cases in, a list
 * of structured failed checks out. They never call a model; the pipeline decides what to do with a failed check (one
 * targeted repair, then a `partial` result). A check is `repairable` when asking the model for MORE pieces can fix it;
 * the ones that are not (too many items) go straight to the failed list.
 */

export type ItemCheckCode =
  | "main_flow_missing"
  | "main_flow_multiple"
  | "criterion_uncovered"
  | "duplicate_item_id"
  | "boundary_without_group"
  | "boundary_unpaired"
  | "technique_minimum"
  | "too_few_items"
  | "too_many_items";

export type CaseCheckCode =
  | "case_missing"
  | "orphan_case"
  | "duplicate_case_id"
  | "duplicate_case_for_item"
  | "technique_mismatch"
  | "source_refs_outside_item";

export interface FailedCheck {
  readonly code: ItemCheckCode | CaseCheckCode;
  /** Plain English: it is shown to the model in the targeted repair and listed in `meta.coverage.failedChecks`. */
  readonly message: string;
  /** The items, criteria or cases the check is about. */
  readonly ids: readonly string[];
  /** True when asking the model for the missing pieces can fix it. */
  readonly repairable: boolean;
  /**
   * True when the pipeline fixes it itself, deterministically, before it validates (a duplicated id, a second main-flow
   * item, an orphan or repeated case). Validators still report them, so the raw model output can be inspected.
   */
  readonly fixedByCode: boolean;
}

// ---------------------------------------------------------------------------------------------
// Bounds and minimums
// ---------------------------------------------------------------------------------------------

/**
 * PROVISIONAL (K-07, open question 2): how many coverage items a story may have. At least one per criterion that can be
 * tested, and at most `ITEMS_PER_CRITERION * max(criteria, 1) + ITEMS_BASE`: four per criterion (a typical decision rule
 * or boundary pair needs two to four) plus three for the main flow and the story-level negatives. To be calibrated with the
 * golden set.
 */
export const ITEMS_PER_CRITERION = 4;
export const ITEMS_BASE = 3;
export const maxCoverageItems = (criteriaCount: number): number => ITEMS_PER_CRITERION * Math.max(criteriaCount, 1) + ITEMS_BASE;

/**
 * The fewest items a technique can have once it is used at all (K-03): a boundary comes as a pair, a partition has at least
 * a valid and an invalid class, a decision table has at least two columns, and a state model has a valid transition
 * and an invalid one. Other techniques have no minimum.
 */
export const TECHNIQUE_MINIMUM_ITEMS: Readonly<Partial<Record<CoverageItem["technique"], number>>> = {
  equivalence_partitioning: 2,
  boundary_value_analysis: 2,
  decision_table: 2,
  state_transition: 2,
};

// ---------------------------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------------------------

export interface ItemValidationContext {
  /** The acceptance criterion ids of the story. */
  readonly criteria: readonly string[];
  /** The criteria the analysis declared untestable as written: they need no item. */
  readonly gaps: readonly SourceRef[];
}

const criterionIdOf = (ref: SourceRef): string | undefined => (ref.kind === "acceptance_criterion" ? ref.id : undefined);

const list = (values: readonly string[]) => values.join(", ");

export function validateCoverageItems(items: readonly CoverageItem[], context: ItemValidationContext): FailedCheck[] {
  const checks: FailedCheck[] = [];

  const mainFlow = items.filter((item) => item.kind === "main_flow");
  if (mainFlow.length === 0) {
    checks.push({
      code: "main_flow_missing",
      message: 'There is no coverage item of kind "main_flow". Add exactly one item for the primary intent of the story (what the user wants to achieve), citing the story.',
      ids: [],
      repairable: true,
      fixedByCode: false,
    });
  } else if (mainFlow.length > 1) {
    checks.push({
      code: "main_flow_multiple",
      message: `There are ${mainFlow.length} items of kind "main_flow"; only one is allowed.`,
      ids: mainFlow.map((item) => item.id),
      repairable: false,
      fixedByCode: true,
    });
  }

  const seen = new Set<string>();
  const repeatedIds = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) repeatedIds.add(item.id);
    seen.add(item.id);
  }
  if (repeatedIds.size > 0) {
    checks.push({
      code: "duplicate_item_id",
      message: `Coverage item ids must be unique: ${list([...repeatedIds])} are used more than once.`,
      ids: [...repeatedIds],
      repairable: false,
      fixedByCode: true,
    });
  }

  const cited = new Set(items.flatMap((item) => item.sourceRefs.map(criterionIdOf)).filter((id): id is string => id !== undefined));
  const gapped = new Set(context.gaps.map(criterionIdOf).filter((id): id is string => id !== undefined));
  const uncovered = context.criteria.filter((id) => !cited.has(id) && !gapped.has(id));
  if (uncovered.length > 0) {
    checks.push({
      code: "criterion_uncovered",
      message: `These acceptance criteria have no coverage item and no coverage gap: ${list(uncovered)}. Add at least one item for each, or declare a coverage gap with the reason when the criterion cannot be tested as written.`,
      ids: uncovered,
      repairable: true,
      fixedByCode: false,
    });
  }

  const boundary = items.filter((item) => item.kind === "boundary");
  const ungrouped = boundary.filter((item) => item.group === undefined);
  if (ungrouped.length > 0) {
    checks.push({
      code: "boundary_without_group",
      message: `Boundary items must carry a "group" naming the limit they belong to (the same text on both sides of one limit): ${list(ungrouped.map((item) => item.id))}.`,
      ids: ungrouped.map((item) => item.id),
      repairable: true,
      fixedByCode: false,
    });
  }
  const groups = new Map<string, CoverageItem[]>();
  for (const item of boundary) {
    if (item.group !== undefined) groups.set(item.group, [...(groups.get(item.group) ?? []), item]);
  }
  const unpaired = [...groups].filter(([, members]) => members.length < 2);
  if (unpaired.length > 0) {
    checks.push({
      code: "boundary_unpaired",
      message: `A boundary comes as a pair (the value on each side of the limit). These groups have a single item: ${list(unpaired.map(([group]) => `"${group}"`))}. Add the missing item of each pair with the same group.`,
      ids: unpaired.flatMap(([, members]) => members.map((item) => item.id)),
      repairable: true,
      fixedByCode: false,
    });
  }

  for (const [technique, minimum] of Object.entries(TECHNIQUE_MINIMUM_ITEMS) as Array<[CoverageItem["technique"], number]>) {
    const used = items.filter((item) => item.technique === technique);
    if (used.length > 0 && used.length < minimum) {
      checks.push({
        code: "technique_minimum",
        message: `Technique ${technique} needs at least ${minimum} coverage items once it is used (${technique === "decision_table" ? "one per feasible rule" : technique === "state_transition" ? "the valid transitions plus the invalid ones the story implies" : technique === "equivalence_partitioning" ? "one per partition, valid and invalid" : "both sides of each boundary"}), found ${used.length}.`,
        ids: used.map((item) => item.id),
        repairable: true,
        fixedByCode: false,
      });
    }
  }

  const testable = context.criteria.filter((id) => !gapped.has(id)).length;
  const minimum = Math.max(1, testable);
  const maximum = maxCoverageItems(context.criteria.length);
  if (items.length < minimum) {
    checks.push({
      code: "too_few_items",
      message: `There are ${items.length} coverage items for ${testable} testable criteria: at least ${minimum} are needed (one per criterion).`,
      ids: [],
      repairable: true,
      fixedByCode: false,
    });
  } else if (items.length > maximum) {
    checks.push({
      code: "too_many_items",
      message: `There are ${items.length} coverage items; for ${context.criteria.length} criteria the limit is ${maximum}.`,
      ids: [],
      repairable: false,
      fixedByCode: false,
    });
  }

  return checks;
}

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

/** The part of a test case the case validators read. */
export type CaseLike = Pick<TestCase, "id" | "technique" | "sourceRefs"> & { readonly coverageItemId?: string | undefined };

const sameRef = (a: SourceRef, b: SourceRef) => a.kind === b.kind && (a.id ?? "") === (b.id ?? "");

export function validateCases(cases: readonly CaseLike[], items: readonly CoverageItem[]): FailedCheck[] {
  const checks: FailedCheck[] = [];
  const byId = new Map(items.map((item) => [item.id, item] as const));

  const orphans = cases.filter((testCase) => testCase.coverageItemId === undefined || !byId.has(testCase.coverageItemId));
  if (orphans.length > 0) {
    checks.push({
      code: "orphan_case",
      message: `These cases do not belong to any coverage item (missing or unknown coverageItemId): ${list(orphans.map((testCase) => testCase.id))}.`,
      ids: orphans.map((testCase) => testCase.id),
      repairable: false,
      fixedByCode: true,
    });
  }

  const caseIds = new Set<string>();
  const repeatedCaseIds = new Set<string>();
  for (const testCase of cases) {
    if (caseIds.has(testCase.id)) repeatedCaseIds.add(testCase.id);
    caseIds.add(testCase.id);
  }
  if (repeatedCaseIds.size > 0) {
    checks.push({
      code: "duplicate_case_id",
      message: `Test case ids must be unique: ${list([...repeatedCaseIds])} are used more than once.`,
      ids: [...repeatedCaseIds],
      repairable: false,
      fixedByCode: true,
    });
  }

  const perItem = new Map<string, CaseLike[]>();
  for (const testCase of cases) {
    if (testCase.coverageItemId !== undefined && byId.has(testCase.coverageItemId)) {
      perItem.set(testCase.coverageItemId, [...(perItem.get(testCase.coverageItemId) ?? []), testCase]);
    }
  }
  const repeated = [...perItem].filter(([, members]) => members.length > 1).map(([id]) => id);
  if (repeated.length > 0) {
    checks.push({
      code: "duplicate_case_for_item",
      message: `Exactly one test case per coverage item: these items have more than one: ${list(repeated)}.`,
      ids: repeated,
      repairable: false,
      fixedByCode: true,
    });
  }

  const missing = items.filter((item) => !perItem.has(item.id)).map((item) => item.id);
  if (missing.length > 0) {
    checks.push({
      code: "case_missing",
      message: `These coverage items have no test case: ${list(missing)}. Write exactly one test case for each, with its coverageItemId.`,
      ids: missing,
      repairable: true,
      fixedByCode: false,
    });
  }

  const mismatched = [...perItem].filter(([id, members]) => members[0]!.technique !== byId.get(id)!.technique).map(([id]) => id);
  if (mismatched.length > 0) {
    checks.push({
      code: "technique_mismatch",
      message: `The technique of the test case must equal the technique of its coverage item. Rewrite the case of: ${list(mismatched.map((id) => `${id} (technique ${byId.get(id)!.technique})`))}.`,
      ids: mismatched,
      repairable: true,
      fixedByCode: false,
    });
  }

  const outside = [...perItem]
    .filter(([id, members]) => members[0]!.sourceRefs.some((ref) => !byId.get(id)!.sourceRefs.some((allowed) => sameRef(allowed, ref))))
    .map(([id]) => id);
  if (outside.length > 0) {
    checks.push({
      code: "source_refs_outside_item",
      message: `The sourceRefs of a test case must be among the sourceRefs of its coverage item. Rewrite the case of: ${list(outside)}.`,
      ids: outside,
      repairable: true,
      fixedByCode: false,
    });
  }

  return checks;
}

// ---------------------------------------------------------------------------------------------
// Helpers for the pipeline
// ---------------------------------------------------------------------------------------------

/** What is left to ask the model for: the checks it can fix. */
export const repairableChecks = (checks: readonly FailedCheck[]): FailedCheck[] => checks.filter((check) => check.repairable && !check.fixedByCode);

/** What stays a problem after the deterministic fixes: everything the code does not fix. */
export const remainingChecks = (checks: readonly FailedCheck[]): FailedCheck[] => checks.filter((check) => !check.fixedByCode);

/** One line per failed check, for `meta.coverage.failedChecks`: the code and the message. */
export const describeChecks = (checks: readonly FailedCheck[]): string[] => checks.map((check) => `${check.code}: ${check.message}`);
