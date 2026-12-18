import {
  buildJsonExport,
  buildMarkdownExport,
  createReviewState,
  setDecision,
  type ExportScope,
  type ReviewDecision,
  type ReviewState,
} from "../features/review";
import type { TestCase } from "@contract";
import { makeCompleted, makeRequest } from "./builders";

export interface SavedExportOptions {
  /** Decision of each test case of `makeCompleted` (TC-001, TC-002, TC-003). Defaults: approved, rejected, pending. */
  readonly decisions?: Readonly<Record<string, ReviewDecision>>;
  /** Anything else to do to the review before exporting, for example an edit. */
  readonly edit?: (review: ReviewState) => ReviewState;
  /** Replaces the test cases of the review (the decisions then name these ids). Only used by the Markdown helper. */
  readonly testCases?: readonly TestCase[];
}

/** The text of a real export of the tool (the same function the Exportar dialog uses), with the given decisions. */
export function makeSavedExport(scope: ExportScope, options: SavedExportOptions = {}): string {
  const response = makeCompleted();
  const decisions = options.decisions ?? { "TC-001": "approved", "TC-002": "rejected" };
  let review = createReviewState(response);
  for (const [id, decision] of Object.entries(decisions)) {
    review = setDecision(review, "testCase", id, decision);
  }
  review = options.edit?.(review) ?? review;
  return buildJsonExport({ request: makeRequest(), response, review, reviewerName: "", exportedAt: new Date(2026, 11, 17), scope });
}

/** The Markdown export of the tool (the same function the Exportar dialog uses), with the given cases and decisions. */
export function makeSavedMarkdown(scope: ExportScope, options: SavedExportOptions = {}): string {
  const response = makeCompleted(options.testCases === undefined ? {} : { testCases: [...options.testCases] });
  const decisions = options.decisions ?? { "TC-001": "approved", "TC-002": "rejected" };
  let review = createReviewState(response);
  for (const [id, decision] of Object.entries(decisions)) {
    review = setDecision(review, "testCase", id, decision);
  }
  review = options.edit?.(review) ?? review;
  return buildMarkdownExport({ request: makeRequest(), response, review, reviewerName: "", exportedAt: new Date(2026, 11, 17), scope });
}

/** The same export with some header fields changed, to build files that are not valid. */
export function withHeader(text: string, change: Record<string, unknown>): string {
  const document = JSON.parse(text) as { header: Record<string, unknown> };
  return JSON.stringify({ ...document, header: { ...document.header, ...change } });
}
