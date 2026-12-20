import { describe, expect, it } from "vitest";
import { makeCompleted } from "../../../test/builders";
import {
  applyReviewAction,
  countAssumptions,
  countQuestions,
  createReviewState,
  getAssumptionReview,
  getQuestionReview,
  getQuestionStatus,
  hasReviewDecisions,
  setComment,
  reviewProgress,
  setAssumptionCorrection,
  setAssumptionState,
  setDecision,
  setQuestionAnswer,
  setQuestionNotApplicable,
} from "./reviewState";

const response = makeCompleted({
  questions: [
    { id: "Q-001", text: "Is there a minimum order?", sourceRef: { kind: "acceptance_criterion", id: "AC-1" } },
    { id: "Q-002", text: "What is the rounding rule?", sourceRef: { kind: "story" } },
    { id: "Q-003", text: "Who owns the coupon catalog?", sourceRef: { kind: "story" } },
  ],
  assumptions: [
    { id: "A-001", statement: "Discounts are rounded to cents.", sourceRef: { kind: "story" } },
    { id: "A-002", statement: "Coupons stack with member discounts.", sourceRef: { kind: "story" } },
  ],
  findings: [],
  testCases: [],
});

describe("W-31, W-36: defaults", () => {
  it("W-31: every question starts pending and every assumption unreviewed", () => {
    const state = createReviewState(response);
    expect(countQuestions(state)).toEqual({ pending: 3, answered: 0, notApplicable: 0, total: 3, discarded: 0 });
    expect(countAssumptions(state)).toEqual({ unreviewed: 2, confirmed: 0, incorrect: 0, total: 2 });
    expect(getQuestionReview(state, "Q-001")).toEqual({ answer: "", notApplicable: false });
    expect(getAssumptionReview(state, "A-001")).toEqual({ state: "unreviewed", correction: "" });
  });

  it("W-31: includes the finding questions that the agent did not list", () => {
    const state = createReviewState(makeCompleted());
    expect(Object.keys(state.questions)).toEqual(["Q-001", "Q-F-003"]);
  });

  it("CH-44: includes a blocker or major finding with no question, and not a minor one", () => {
    const state = createReviewState(makeCompleted());
    expect(getQuestionReview(state, "Q-F-003")).toEqual({ answer: "", notApplicable: false });
    expect(state.questions["Q-F-002"]).toBeUndefined();
  });
});

describe("AC-W13: answering a question", () => {
  it("AC-W13: typing an answer makes the question answered and keeps the text in the state", () => {
    const state = setQuestionAnswer(createReviewState(response), "Q-001", "No minimum.");
    expect(getQuestionStatus(state, "Q-001")).toBe("answered");
    expect(getQuestionReview(state, "Q-001").answer).toBe("No minimum.");
    expect(countQuestions(state)).toEqual({ pending: 2, answered: 1, notApplicable: 0, total: 3, discarded: 0 });
  });

  it("AC-W13: clearing the text or typing only blanks returns the question to pending", () => {
    let state = setQuestionAnswer(createReviewState(response), "Q-001", "No minimum.");
    state = setQuestionAnswer(state, "Q-001", "   ");
    expect(getQuestionStatus(state, "Q-001")).toBe("pending");
  });

  it("W-31: not applicable is explicit, keeps the text and can be undone", () => {
    let state = setQuestionAnswer(createReviewState(response), "Q-001", "No minimum.");
    state = setQuestionNotApplicable(state, "Q-001", true);
    expect(getQuestionStatus(state, "Q-001")).toBe("not_applicable");
    expect(countQuestions(state)).toEqual({ pending: 2, answered: 0, notApplicable: 1, total: 3, discarded: 0 });
    state = setQuestionNotApplicable(state, "Q-001", false);
    expect(getQuestionStatus(state, "Q-001")).toBe("answered");
    expect(getQuestionReview(state, "Q-001").answer).toBe("No minimum.");
  });

  it("W-31: a question marked not applicable without text goes back to pending when undone", () => {
    let state = setQuestionNotApplicable(createReviewState(response), "Q-002", true);
    state = setQuestionNotApplicable(state, "Q-002", false);
    expect(getQuestionStatus(state, "Q-002")).toBe("pending");
  });

  it("W-31: refuses an answer over 1000 characters and accepts exactly 1000", () => {
    const initial = createReviewState(response);
    expect(setQuestionAnswer(initial, "Q-001", "a".repeat(1001))).toBe(initial);
    const accepted = setQuestionAnswer(initial, "Q-001", "a".repeat(1000));
    expect(getQuestionReview(accepted, "Q-001").answer).toHaveLength(1000);
  });

  it("W-31: ignores unknown ids and returns the same state for a no-op", () => {
    const initial = createReviewState(response);
    expect(setQuestionAnswer(initial, "Q-999", "x")).toBe(initial);
    expect(setQuestionNotApplicable(initial, "Q-999", true)).toBe(initial);
    expect(setQuestionAnswer(initial, "Q-001", "")).toBe(initial);
    expect(setQuestionNotApplicable(initial, "Q-001", false)).toBe(initial);
    const answered = setQuestionAnswer(initial, "Q-001", "x");
    expect(setQuestionAnswer(answered, "Q-001", "x")).toBe(answered);
  });

  it("W-31: only the targeted question changes object identity", () => {
    const initial = createReviewState(response);
    const next = setQuestionAnswer(initial, "Q-001", "No minimum.");
    expect(next.questions["Q-002"]).toBe(initial.questions["Q-002"]);
    expect(next.questions["Q-001"]).not.toBe(initial.questions["Q-001"]);
    expect(next.findings).toBe(initial.findings);
    expect(next.testCases).toBe(initial.testCases);
    expect(next.assumptions).toBe(initial.assumptions);
  });

  it("W-31: answers do not count towards the 'N de M revisados' progress", () => {
    const withFindings = makeCompleted();
    let state = createReviewState(withFindings);
    state = setQuestionAnswer(state, "Q-001", "No minimum.");
    expect(reviewProgress(state)).toEqual({ decided: 0, total: 6 });
    state = setDecision(state, "finding", "F-001", "approved");
    expect(reviewProgress(state)).toEqual({ decided: 1, total: 6 });
  });
});

describe("W-36: confirming assumptions", () => {
  it("W-36: marks an assumption confirmed or incorrect and counts them", () => {
    let state = setAssumptionState(createReviewState(response), "A-001", "confirmed");
    state = setAssumptionState(state, "A-002", "incorrect");
    expect(getAssumptionReview(state, "A-001").state).toBe("confirmed");
    expect(countAssumptions(state)).toEqual({ unreviewed: 0, confirmed: 1, incorrect: 1, total: 2 });
  });

  it("W-36: an optional correction is stored and kept when the state changes", () => {
    let state = setAssumptionState(createReviewState(response), "A-002", "incorrect");
    state = setAssumptionCorrection(state, "A-002", "Coupons never stack.");
    expect(getAssumptionReview(state, "A-002")).toEqual({ state: "incorrect", correction: "Coupons never stack." });
    state = setAssumptionState(state, "A-002", "unreviewed");
    expect(getAssumptionReview(state, "A-002")).toEqual({ state: "unreviewed", correction: "Coupons never stack." });
  });

  it("W-36: refuses a correction over 1000 characters and ignores unknown ids", () => {
    const initial = createReviewState(response);
    expect(setAssumptionCorrection(initial, "A-001", "a".repeat(1001))).toBe(initial);
    expect(setAssumptionState(initial, "A-999", "confirmed")).toBe(initial);
    expect(setAssumptionCorrection(initial, "A-999", "x")).toBe(initial);
    expect(setAssumptionState(initial, "A-001", "unreviewed")).toBe(initial);
  });

  it("W-36: only the targeted assumption changes object identity", () => {
    const initial = createReviewState(response);
    const next = setAssumptionState(initial, "A-001", "confirmed");
    expect(next.assumptions["A-002"]).toBe(initial.assumptions["A-002"]);
    expect(next.questions).toBe(initial.questions);
  });
});

describe("W-31, W-36: review actions", () => {
  it("W-31: applyReviewAction handles the question and assumption actions", () => {
    let state = createReviewState(response);
    state = applyReviewAction(state, response, { type: "set_answer", id: "Q-001", answer: "No minimum." });
    state = applyReviewAction(state, response, { type: "set_question_not_applicable", id: "Q-002", notApplicable: true });
    state = applyReviewAction(state, response, { type: "set_assumption_state", id: "A-001", state: "incorrect" });
    state = applyReviewAction(state, response, { type: "set_assumption_correction", id: "A-001", correction: "Round up." });
    expect(countQuestions(state)).toEqual({ pending: 1, answered: 1, notApplicable: 1, total: 3, discarded: 0 });
    expect(getAssumptionReview(state, "A-001")).toEqual({ state: "incorrect", correction: "Round up." });
  });

  it("W-31: a no-op action returns the very same state", () => {
    const state = createReviewState(response);
    expect(applyReviewAction(state, response, { type: "set_answer", id: "Q-001", answer: "" })).toBe(state);
  });
});

describe("W-34: decisions that review again would lose", () => {
  const full = makeCompleted();

  it("W-34: a fresh review, or one with only answers and assumption marks, has no decisions to lose", () => {
    let state = createReviewState(full);
    expect(hasReviewDecisions(state)).toBe(false);
    state = setQuestionAnswer(state, "Q-001", "No minimum.");
    state = setAssumptionState(state, "A-001", "confirmed");
    expect(hasReviewDecisions(state)).toBe(false);
  });

  it("W-34: an approval, a rejection, a comment or an edit is a decision", () => {
    const initial = createReviewState(full);
    expect(hasReviewDecisions(setDecision(initial, "finding", "F-001", "approved"))).toBe(true);
    expect(hasReviewDecisions(setDecision(initial, "testCase", "TC-001", "rejected"))).toBe(true);
    expect(hasReviewDecisions(setComment(initial, "finding", "F-002", "Check this."))).toBe(true);
    expect(hasReviewDecisions(setComment(initial, "finding", "F-002", "  "))).toBe(false);
    const edited = applyReviewAction(initial, full, { type: "edit_test_case", id: "TC-001", patch: { title: "New" } });
    expect(hasReviewDecisions(edited)).toBe(true);
  });
});
