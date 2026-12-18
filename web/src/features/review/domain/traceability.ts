import type { CompletedResponse, ReviewRequest, SourceRef, TestCase } from "@contract";

export type CoverageStatus = "covered" | "gap_declared" | "uncovered";

export interface TraceRow {
  /** `story` or the criterion id (`AC-1`). Stable key for rendering. */
  readonly key: string;
  readonly kind: "story" | "acceptance_criterion";
  /** `Historia` for the story row, otherwise the criterion id. */
  readonly label: string;
  readonly text: string;
  /** Test cases whose source references point at this row, in response order. */
  readonly testCaseIds: readonly string[];
  /** Reasons of the coverage gaps the agent declared for this row. */
  readonly gapReasons: readonly string[];
  /**
   * `covered`: at least one test case. `gap_declared`: none, but the agent said
   * why. `uncovered`: none and no explanation (the dangerous one).
   */
  readonly status: CoverageStatus;
  /**
   * True when the row must be called out: every criterion without cases, and
   * the story itself when the request has no criteria.
   */
  readonly flagged: boolean;
}

export interface Traceability {
  readonly rows: readonly TraceRow[];
  /** Test cases that reference no row (for example an id missing from the request). */
  readonly unlinkedTestCaseIds: readonly string[];
  /** Declared gaps whose source is not a row (for example the context), so they still have a place to show. */
  readonly unlinkedGaps: readonly { readonly sourceRef: SourceRef; readonly reason: string }[];
  readonly flaggedCount: number;
}

function rowKey(ref: SourceRef): string | null {
  if (ref.kind === "story") {
    return "story";
  }
  if (ref.kind === "acceptance_criterion" && ref.id !== undefined) {
    return ref.id;
  }
  return null;
}

/**
 * Criterion -> test cases -> gaps (W-13). Pass the effective (possibly edited)
 * test cases if source references may have changed; by default the response's.
 */
export function buildTraceability(
  request: ReviewRequest,
  response: CompletedResponse,
  testCases: readonly TestCase[] = response.testCases,
): Traceability {
  const hasCriteria = request.acceptanceCriteria.length > 0;
  const rows = new Map<string, { row: TraceRow; cases: string[]; gaps: string[] }>();

  const addRow = (key: string, kind: TraceRow["kind"], label: string, text: string) => {
    rows.set(key, {
      row: { key, kind, label, text, testCaseIds: [], gapReasons: [], status: "uncovered", flagged: false },
      cases: [],
      gaps: [],
    });
  };

  addRow("story", "story", "Historia", request.story);
  for (const criterion of request.acceptanceCriteria) {
    addRow(criterion.id, "acceptance_criterion", criterion.id, criterion.text);
  }

  const unlinked: string[] = [];
  for (const testCase of testCases) {
    const linkedKeys = new Set<string>();
    for (const ref of testCase.sourceRefs) {
      const key = rowKey(ref);
      if (key !== null && rows.has(key)) {
        linkedKeys.add(key);
      }
    }
    if (linkedKeys.size === 0) {
      unlinked.push(testCase.id);
    }
    for (const key of linkedKeys) {
      rows.get(key)?.cases.push(testCase.id);
    }
  }

  const unlinkedGaps: { sourceRef: SourceRef; reason: string }[] = [];
  for (const gap of response.coverageGaps) {
    const key = rowKey(gap.sourceRef);
    const row = key === null ? undefined : rows.get(key);
    if (row === undefined) {
      unlinkedGaps.push({ sourceRef: gap.sourceRef, reason: gap.reason });
    } else {
      row.gaps.push(gap.reason);
    }
  }

  const finalRows = [...rows.values()].map(({ row, cases, gaps }): TraceRow => {
    const status: CoverageStatus =
      cases.length > 0 ? "covered" : gaps.length > 0 ? "gap_declared" : "uncovered";
    const required = row.kind === "acceptance_criterion" || !hasCriteria;
    return {
      ...row,
      testCaseIds: cases,
      gapReasons: gaps,
      status,
      flagged: required && status !== "covered",
    };
  });

  return {
    rows: finalRows,
    unlinkedTestCaseIds: unlinked,
    unlinkedGaps,
    flaggedCount: finalRows.filter((row) => row.flagged).length,
  };
}
