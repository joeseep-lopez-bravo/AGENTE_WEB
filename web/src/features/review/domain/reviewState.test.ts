import { describe, expect, it } from "vitest";
import {
  NO_FINDING_FILTER,
  NO_TEST_CASE_FILTER,
  applyBulkDecision,
  applyReviewAction,
  countDecisions,
  createReviewState,
  effectiveTestCase,
  filterFindings,
  filterTestCases,
  getFindingReview,
  getTestCaseReview,
  isEdited,
  previewTestCaseEdit,
  setComment,
  setDecision,
} from "./reviewState";
import { makeCompleted } from "../../../test/builders";

const response = makeCompleted();

describe("review state defaults (AC-W7)", () => {
  it("starts every finding and test case pending with no comment", () => {
    const state = createReviewState(response);
    expect(countDecisions(state, "finding")).toEqual({ pending: 3, approved: 0, rejected: 0, total: 3 });
    expect(countDecisions(state, "testCase")).toEqual({ pending: 3, approved: 0, rejected: 0, total: 3 });
    expect(getFindingReview(state, "F-001")).toEqual({ decision: "pending", comment: "" });
    expect(getTestCaseReview(state, "TC-001")).toEqual({ decision: "pending", comment: "", edited: null });
  });

  it("does not modify the agent's response", () => {
    const before = JSON.stringify(response);
    let state = createReviewState(response);
    state = setDecision(state, "testCase", "TC-001", "approved");
    state = applyReviewAction(state, response, {
      type: "edit_test_case",
      id: "TC-002",
      patch: { title: "Edited" },
    });
    expect(JSON.stringify(response)).toBe(before);
    expect(response.testCases[0]?.reviewStatus).toBe("proposed");
  });
});

describe("decisions and comments", () => {
  it("changes only the targeted item and updates the counts", () => {
    const initial = createReviewState(response);
    let state = setDecision(initial, "testCase", "TC-001", "approved");
    state = setDecision(state, "finding", "F-002", "rejected");
    state = setComment(state, "finding", "F-002", "Not relevant.");

    expect(countDecisions(state, "testCase")).toEqual({ pending: 2, approved: 1, rejected: 0, total: 3 });
    expect(countDecisions(state, "finding")).toEqual({ pending: 2, approved: 0, rejected: 1, total: 3 });
    expect(getFindingReview(state, "F-002")).toEqual({ decision: "rejected", comment: "Not relevant." });
    expect(getTestCaseReview(state, "TC-002")).toEqual(getTestCaseReview(initial, "TC-002"));
    expect(initial).toEqual(createReviewState(response));
  });

  it("ignores unknown ids", () => {
    const state = createReviewState(response);
    expect(setDecision(state, "testCase", "TC-999", "approved")).toBe(state);
    expect(setComment(state, "finding", "F-999", "x")).toBe(state);
  });

  it("keeps finding and test case decisions separate", () => {
    const state = setDecision(createReviewState(response), "finding", "F-001", "approved");
    expect(countDecisions(state, "testCase").approved).toBe(0);
  });
});

describe("bulk actions (W-17, AC-W8)", () => {
  it("applies only to the explicitly selected ids", () => {
    const state = applyBulkDecision(createReviewState(response), "testCase", ["TC-001", "TC-003"], "approved");
    expect(getTestCaseReview(state, "TC-001").decision).toBe("approved");
    expect(getTestCaseReview(state, "TC-002").decision).toBe("pending");
    expect(getTestCaseReview(state, "TC-003").decision).toBe("approved");
    expect(countDecisions(state, "finding").approved).toBe(0);
  });

  it("does nothing on an empty selection", () => {
    const state = createReviewState(response);
    expect(applyBulkDecision(state, "testCase", [], "approved")).toBe(state);
  });

  it("skips ids that do not exist", () => {
    const state = applyBulkDecision(createReviewState(response), "testCase", ["TC-001", "TC-404"], "rejected");
    expect(countDecisions(state, "testCase")).toEqual({ pending: 2, approved: 0, rejected: 1, total: 3 });
  });
});

describe("filters (W-10, W-16)", () => {
  const state = setDecision(createReviewState(response), "finding", "F-001", "approved");

  it("returns everything with no filter", () => {
    expect(filterFindings(response.findings, state, NO_FINDING_FILTER)).toHaveLength(3);
    expect(filterTestCases(response.testCases, state, NO_TEST_CASE_FILTER)).toHaveLength(3);
  });

  it("filters findings by severity, category and decision, combined with AND", () => {
    const ids = (filter: Partial<typeof NO_FINDING_FILTER>) =>
      filterFindings(response.findings, state, { ...NO_FINDING_FILTER, ...filter }).map((f) => f.id);
    expect(ids({ severity: "blocker" })).toEqual(["F-003"]);
    expect(ids({ category: "incomplete" })).toEqual(["F-002"]);
    expect(ids({ decision: "approved" })).toEqual(["F-001"]);
    expect(ids({ decision: "pending" })).toEqual(["F-002", "F-003"]);
    expect(ids({ severity: "major", category: "incomplete" })).toEqual([]);
  });

  it("filters test cases by decision, priority and type", () => {
    const withApproval = setDecision(state, "testCase", "TC-002", "approved");
    const ids = (filter: Partial<typeof NO_TEST_CASE_FILTER>) =>
      filterTestCases(response.testCases, withApproval, { ...NO_TEST_CASE_FILTER, ...filter }).map((t) => t.id);
    expect(ids({ decision: "approved" })).toEqual(["TC-002"]);
    expect(ids({ priority: "low" })).toEqual(["TC-003"]);
    expect(ids({ type: "negative" })).toEqual(["TC-002"]);
  });
});

describe("editing a test case (W-18)", () => {
  const original = response.testCases[0]!;

  it("keeps the original and marks the item as edited", () => {
    let state = createReviewState(response);
    state = applyReviewAction(state, response, {
      type: "edit_test_case",
      id: "TC-001",
      patch: { title: "Edited title" },
    });
    expect(isEdited(state, "TC-001")).toBe(true);
    expect(effectiveTestCase(original, state).title).toBe("Edited title");
    expect(original.title).toBe("Case TC-001");

    state = applyReviewAction(state, response, { type: "revert_test_case_edit", id: "TC-001" });
    expect(isEdited(state, "TC-001")).toBe(false);
    expect(effectiveTestCase(original, state)).toBe(original);
  });

  it("rejects an edit that breaks the contract", () => {
    expect(previewTestCaseEdit(original, { steps: [] }).ok).toBe(false);
    expect(previewTestCaseEdit(original, { expectedResult: null }).ok).toBe(false);
    const state = createReviewState(response);
    expect(
      applyReviewAction(state, response, { type: "edit_test_case", id: "TC-001", patch: { steps: [] } }),
    ).toBe(state);
  });
});
