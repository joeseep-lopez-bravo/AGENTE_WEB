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
