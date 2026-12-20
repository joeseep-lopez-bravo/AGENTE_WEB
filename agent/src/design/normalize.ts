import type { CoverageItem, CoverageItemKind, SourceRef, TestCase } from "../contract/index.js";

/**
 * The deterministic fixes the pipeline applies itself, so a model never has to be asked for them (K-08): the canonical
 * order of the coverage items and their ids, and the one-case-per-item shape of the test cases. Pure functions.
 */

/** Within one source, the kinds come in this order (K-08). */
export const KIND_ORDER: readonly CoverageItemKind[] = ["main_flow", "acceptance", "partition", "boundary", "decision_rule", "transition", "negative"];

/**
 * Where a source sits in the story: the story first, then the criteria in the order the story lists them, then the
 * context. A criterion the story does not list goes last of the criteria.
 */
export function sourceOrder(ref: SourceRef, criteria: readonly string[]): number {
  if (ref.kind === "story") return 0;
  if (ref.kind === "context") return criteria.length + 2;
  const index = ref.id === undefined ? -1 : criteria.indexOf(ref.id);
  return index === -1 ? criteria.length + 1 : index + 1;
}

const itemId = (position: number) => `CI-${String(position).padStart(3, "0")}`;

/**
 * Puts the items in canonical order (source order, then kind, then the limit they belong to, then their description) and
 * gives them the ids CI-001, CI-002... in that order, so the same analysis always has the same ids, whatever order the
 * model listed them in. Only items that are identical in all of those keep the order the model gave. A second `main_flow`
 * item is kept as an `acceptance` item (the first one, preferring the one that cites the story, stays the main flow).
 * Returns new objects.
 */
export function canonicalizeItems(items: readonly CoverageItem[], criteria: readonly string[]): CoverageItem[] {
  const mainFlows = items.filter((item) => item.kind === "main_flow");
  const keeper = mainFlows.find((item) => item.sourceRefs.some((ref) => ref.kind === "story")) ?? mainFlows[0];
  const adjusted = items.map((item): CoverageItem => (item.kind === "main_flow" && item !== keeper ? { ...item, kind: "acceptance" } : item));

  const keyed = adjusted.map((item, index) => ({
    item,
    index,
    source: Math.min(...item.sourceRefs.map((ref) => sourceOrder(ref, criteria))),
    kind: KIND_ORDER.indexOf(item.kind),
  }));
  const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  keyed.sort(
    (a, b) =>
      a.source - b.source ||
      a.kind - b.kind ||
      compareText(a.item.group ?? "", b.item.group ?? "") ||
      compareText(a.item.description, b.item.description) ||
      a.index - b.index,
  );
  return keyed.map(({ item }, position) => ({ ...item, id: itemId(position + 1) }));
}

/** The next free item number after the items that exist, for pieces the model adds later. */
export const nextItemNumber = (items: readonly CoverageItem[]): number =>
  items.reduce((highest, item) => Math.max(highest, Number(item.id.slice(3))), 0) + 1;

// ---------------------------------------------------------------------------------------------
// The smallest sufficient set: redundant items the code removes itself
// ---------------------------------------------------------------------------------------------

export type PruneCode = "gap_criterion" | "partition_subsumed_by_boundary" | "lone_transition_restates_threshold";

export interface PrunedItem {
  readonly code: PruneCode;
  readonly item: CoverageItem;
}

export interface PruneContext {
  /** The criteria the analysis itself declared as coverage gaps. */
  readonly gappedCriteria: ReadonlySet<string>;
  /** True when the story's states are a lifecycle (a required state signal): then no transition item is removed. */
  readonly keepTransitions: boolean;
}

const criteriaOf = (item: CoverageItem): string[] =>
  item.sourceRefs.flatMap((ref) => (ref.kind === "acceptance_criterion" && ref.id !== undefined ? [ref.id] : []));

const NUMBER = /\d+(?:[.,]\d+)?/g;
const numbersOf = (item: CoverageItem): string[] => `${item.description} ${item.group ?? ""}`.match(NUMBER) ?? [];

/**
 * Removes what a professional would not write (ISTQB CTFL 4.0, 4.2): one rule is covered by the smallest set of items that
 * is sufficient, and the pesticide paradox is not an excuse to test the same condition three ways. Deterministic and
 * conservative: it only removes an item when the analysis itself already holds what makes it redundant.
 * - `gap_criterion`: every criterion the item cites was declared a coverage gap by the same analysis (nothing to test).
 * - `partition_subsumed_by_boundary`: a partition whose criteria have a boundary pair and that talks about the same value
 *   (it shares a number with a boundary item) or, when neither names a number, about the same criteria. The boundary
 *   values of an ordered variable already hit its classes. A partition of an unordered class (an invalid type) shares no
 *   number with the boundaries and stays.
 * - `lone_transition_restates_threshold`: a transition item that no other transition shares a criterion with, on criteria
 *   that already have a boundary pair: it restates the threshold ("expires after 30 minutes") as a state change. Not done
 *   when the story is a real lifecycle (`keepTransitions`).
 * Main-flow items are never removed. Returns the items that stay (not renumbered) and what was removed.
 */
export function pruneRedundantItems(items: readonly CoverageItem[], context: PruneContext): { items: CoverageItem[]; pruned: PrunedItem[] } {
  const pruned: PrunedItem[] = [];
  const removable = (item: CoverageItem) => item.kind !== "main_flow";

  const afterGaps = items.filter((item) => {
    const criteria = criteriaOf(item);
    const onlyGapped = removable(item) && criteria.length > 0 && criteria.length === item.sourceRefs.length && criteria.every((id) => context.gappedCriteria.has(id));
    if (onlyGapped) pruned.push({ code: "gap_criterion", item });
    return !onlyGapped;
  });

  // A boundary item is "paired" when another boundary item shares its group: the two sides of one limit.
  const groupSize = new Map<string, number>();
  for (const item of afterGaps) if (item.kind === "boundary" && item.group !== undefined) groupSize.set(item.group, (groupSize.get(item.group) ?? 0) + 1);
  const paired = afterGaps.filter((item) => item.kind === "boundary" && item.group !== undefined && (groupSize.get(item.group) ?? 0) >= 2);

  const subsumed = (partition: CoverageItem): boolean => {
    const criteria = criteriaOf(partition);
    const peers = paired.filter((boundary) => criteriaOf(boundary).some((id) => criteria.includes(id)));
    if (criteria.length === 0 || peers.length === 0) return false;
    const mine = numbersOf(partition);
    const theirs = new Set(peers.flatMap(numbersOf));
    if (mine.some((value) => theirs.has(value))) return true;
    const peerCriteria = new Set(peers.flatMap(criteriaOf));
    return mine.length === 0 && theirs.size === 0 && criteria.every((id) => peerCriteria.has(id));
  };

  const boundaryCriteria = new Set(paired.flatMap(criteriaOf));
  const transitions = afterGaps.filter((item) => item.technique === "state_transition");
  const restatesThreshold = (item: CoverageItem): boolean => {
    const criteria = criteriaOf(item);
    if (context.keepTransitions || criteria.length === 0 || !criteria.every((id) => boundaryCriteria.has(id))) return false;
    return !transitions.some((other) => other !== item && criteriaOf(other).some((id) => criteria.includes(id)));
  };

  const kept = afterGaps.filter((item) => {
    if (!removable(item)) return true;
    if (item.kind === "partition" && subsumed(item)) {
      pruned.push({ code: "partition_subsumed_by_boundary", item });
      return false;
    }
    if (item.technique === "state_transition" && restatesThreshold(item)) {
      pruned.push({ code: "lone_transition_restates_threshold", item });
      return false;
    }
    return true;
  });
  return { items: kept, pruned };
}

/**
 * Brings the cases to the shape K-06 asks for: the orphans (no item, or an unknown one) are dropped, only the first case of
 * an item is kept, the cases follow the order of the items and take the ids TC-001, TC-002..., and each carries the
 * risk of its item. Returns new objects.
 */
export function normalizeCases(cases: readonly TestCase[], items: readonly CoverageItem[]): TestCase[] {
  const firstPerItem = new Map<string, TestCase>();
  for (const testCase of cases) {
    if (testCase.coverageItemId !== undefined && items.some((item) => item.id === testCase.coverageItemId) && !firstPerItem.has(testCase.coverageItemId)) {
      firstPerItem.set(testCase.coverageItemId, testCase);
    }
  }
  return items.flatMap((item): TestCase[] => {
    const testCase = firstPerItem.get(item.id);
    return testCase === undefined ? [] : [testCase];
  }).map((testCase, position) => {
    const item = items.find((candidate) => candidate.id === testCase.coverageItemId)!;
    return { ...testCase, id: `TC-${String(position + 1).padStart(3, "0")}`, riskLevel: item.risk };
  });
}
