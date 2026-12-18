import { describe, expect, it } from "vitest";
import type { Verdict } from "@contract";
import { makeAnalysis, makeImproved, makeVerify } from "../../../test/builders";
import { EMPTY_CHAIN, identifyNewProblems, improvementBasis, type ChainState } from "./chain";
import { buildClosureInput, closureFingerprint, computeStoryClosure, isClosureConfirmed } from "./closure";
import { applyReviewAction, createReviewState, type ReviewAction, type ReviewState } from "./reviewState";

const response = makeAnalysis();

function act(review: ReviewState, ...actions: ReviewAction[]): ReviewState {
  return actions.reduce((state, action) => applyReviewAction(state, response, action), review);
}

const answer: ReviewAction = { type: "set_answer", id: "Q-001", answer: "No minimum." };
/** The decision about F-003, a blocker with no question of its own (CH-44). */
const answerProblem: ReviewAction = { type: "set_answer", id: "Q-F-003", answer: "Silver is 5%, the story is wrong." };
const confirmAssumption: ReviewAction = { type: "set_assumption_state", id: "A-001", state: "confirmed" };
const rejectFinding = (id: string): ReviewAction => ({ type: "set_decision", kind: "finding", id, decision: "rejected" });

function verified(
  review: ReviewState,
  verdicts: Verdict[],
  newProblems: Parameters<typeof identifyNewProblems>[0] = [],
): ChainState {
  return {
    ...EMPTY_CHAIN,
    improvement: {
      improved: makeImproved(),
      basis: improvementBasis(response, EMPTY_CHAIN, review),
      verification: {
        status: "verified",
        verdicts,
        newProblems: identifyNewProblems(newProblems),
        meta: makeVerify().meta,
      },
    },
  };
}

const resolved = (findingId: string): Verdict => ({ findingId, status: "resolved", quote: "with no minimum order" });
const missingKinds = (review: ReviewState, chain: ChainState) =>
  computeStoryClosure(response, review, chain).missing.map((item) => [item.kind, item.ids]);

/** A review that is ready: Q-001 answered, A-001 confirmed, F-002 and F-003 rejected, F-001 verified resolved. */
function readyReview() {
  return act(createReviewState(response), answer, answerProblem, confirmAssumption, rejectFinding("F-002"), rejectFinding("F-003"));
}

describe("closure input (CH-22)", () => {
  it("maps what the human left: pending questions, undecided assumptions, pending findings", () => {
    const input = buildClosureInput(response, createReviewState(response), EMPTY_CHAIN);
    expect(input.questions).toEqual([
      { id: "Q-001", state: "unanswered" },
      { id: "Q-F-003", state: "unanswered" },
    ]);
    expect(input.assumptions).toEqual([{ id: "A-001", decision: "undecided" }]);
    expect(input.findings).toEqual([
      { id: "F-001", severity: "major", decision: "pending", questionId: "Q-001" },
      { id: "F-002", severity: "minor", decision: "pending" },
      { id: "F-003", severity: "blocker", decision: "pending", questionId: "Q-F-003" },
    ]);
    expect(input.newProblems).toEqual([]);
  });

  it("carries verdicts and new problems of a current verification, with the human's call", () => {
    const review = readyReview();
    const chain: ChainState = {
      ...verified(review, [resolved("F-001")], [{ severity: "major", explanation: "x", quote: "y" }]),
      newProblemDecisions: { "NP-001": "rejected" },
    };
    const input = buildClosureInput(response, review, chain);
    expect(input.findings[0]).toMatchObject({ id: "F-001", verdict: "resolved", decision: "pending" });
    expect(input.newProblems).toEqual([{ id: "NP-001", severity: "major", decision: "rejected" }]);
  });
});

describe("ready to close (CH-22)", () => {
  it("a review with no findings needs no verification", () => {
    const empty = makeAnalysis({ findings: [], questions: [], assumptions: [] });
    expect(computeStoryClosure(empty, createReviewState(empty), EMPTY_CHAIN)).toMatchObject({ ready: true, missing: [] });
  });

  it("is not ready while a question is pending, a finding is open or an assumption is undecided", () => {
    expect(missingKinds(createReviewState(response), EMPTY_CHAIN)).toEqual([
      ["pending_questions", ["Q-001", "Q-F-003"]],
      ["open_findings", ["F-001", "F-003"]],
      ["undecided_assumptions", ["A-001"]],
    ]);
  });

  it("answering a question alone does not close its finding: it needs a verified verdict", () => {
    const review = readyReview();
    expect(missingKinds(review, EMPTY_CHAIN)).toEqual([["open_findings", ["F-001"]]]);
    expect(computeStoryClosure(response, review, verified(review, [resolved("F-001")])).ready).toBe(true);
  });

  it("a partially resolved or still open verdict keeps the finding open", () => {
    const review = readyReview();
    for (const status of ["partially_resolved", "still_open"] as const) {
      const chain = verified(review, [{ findingId: "F-001", status, quote: "with no minimum order" }]);
      expect(missingKinds(review, chain)).toEqual([["open_findings", ["F-001"]]]);
    }
  });

  it("rejecting a finding as not a problem, or marking its question No aplica, closes it", () => {
    const base = act(createReviewState(response), answerProblem, confirmAssumption, rejectFinding("F-002"), rejectFinding("F-003"));
    const notApplicable: ReviewAction = { type: "set_question_not_applicable", id: "Q-001", notApplicable: true };
    expect(computeStoryClosure(response, act(base, notApplicable), EMPTY_CHAIN).ready).toBe(true);
    expect(computeStoryClosure(response, act(base, answer, rejectFinding("F-001")), EMPTY_CHAIN).ready).toBe(true);
  });

  it("lists the questions marked No aplica as accepted limitations", () => {
    const review = act(createReviewState(response), { type: "set_question_not_applicable", id: "Q-001", notApplicable: true });
    expect(computeStoryClosure(response, review, EMPTY_CHAIN).acceptedLimitations).toEqual([
      { kind: "not_applicable_question", id: "Q-001", findingIds: ["F-001"] },
      { kind: "minor_finding", id: "F-002", findingId: "F-002" },
    ]);
  });

  it("blocker and major new problems stay open until the human rejects them; a minor one never blocks", () => {
    const review = readyReview();
    const problems = [
      { severity: "major" as const, explanation: "a", quote: "x" },
      { severity: "minor" as const, explanation: "b", quote: "y" },
    ];
    const chain = verified(review, [resolved("F-001")], problems);
    expect(missingKinds(review, chain)).toEqual([["open_new_problems", ["NP-001"]]]);
    expect(computeStoryClosure(response, review, { ...chain, newProblemDecisions: { "NP-001": "rejected" } }).ready).toBe(true);
  });

  it("ignores the verdicts of an improvement that is out of date", () => {
    const review = readyReview();
    const chain = verified(review, [resolved("F-001")]);
    const changed = act(review, { type: "set_answer", id: "Q-001", answer: "Minimum 10." });
    expect(computeStoryClosure(response, review, chain).ready).toBe(true);
    expect(missingKinds(changed, chain)).toEqual([["open_findings", ["F-001"]]]);
  });

  it("does not count a failed verification as a verdict", () => {
    const review = readyReview();
    const chain: ChainState = {
      ...verified(review, []),
      improvement: {
        ...verified(review, []).improvement!,
        verification: { status: "unverified", error: { code: "timeout", message: "Slow.", retryable: true } },
      },
    };
    expect(missingKinds(review, chain)).toEqual([["open_findings", ["F-001"]]]);
  });
});

describe("minor findings never block closure (CH-35, AC-C15)", () => {
  /** Q-001 answered, A-001 confirmed, F-001 verified resolved, F-003 rejected; F-002 (minor) stays open. */
  function onlyMinorOpen() {
    const review = act(createReviewState(response), answer, answerProblem, confirmAssumption, rejectFinding("F-003"));
    return { review, chain: verified(review, [resolved("F-001")]) };
  }

  it("AC-C15: with only a minor finding open the story is ready and the minor finding is an accepted limitation", () => {
    const { review, chain } = onlyMinorOpen();
    expect(computeStoryClosure(response, review, chain)).toEqual({
      ready: true,
      missing: [],
      acceptedLimitations: [{ kind: "minor_finding", id: "F-002", findingId: "F-002" }],
    });
  });

  it("AC-C15: the real severity of every finding reaches the closure", () => {
    expect(buildClosureInput(response, onlyMinorOpen().review, EMPTY_CHAIN).findings.map((item) => item.severity)).toEqual([
      "major",
      "minor",
      "blocker",
    ]);
  });

  it("an open major finding still blocks, and the minor one is not listed as missing", () => {
    const review = act(createReviewState(response), answer, answerProblem, confirmAssumption, rejectFinding("F-003"));
    expect(missingKinds(review, EMPTY_CHAIN)).toEqual([["open_findings", ["F-001"]]]);
  });

  it("a rejected minor finding is not a limitation, and a minor finding next to a pending question changes nothing", () => {
    const { review, chain } = onlyMinorOpen();
    const rejected = act(review, rejectFinding("F-002"));
    expect(computeStoryClosure(response, rejected, chain).acceptedLimitations).toEqual([]);
    const unanswered = act(createReviewState(response), answerProblem, confirmAssumption, rejectFinding("F-003"));
    expect(missingKinds(unanswered, EMPTY_CHAIN)).toEqual([
      ["pending_questions", ["Q-001"]],
      ["open_findings", ["F-001"]],
    ]);
  });

  it("the confirmation of a closure lapses when an open minor finding is rejected", () => {
    const { review, chain } = onlyMinorOpen();
    const confirmed: ChainState = { ...chain, confirmedClosure: closureFingerprint(response, review, chain) };
    expect(isClosureConfirmed(response, review, confirmed)).toBe(true);
    expect(isClosureConfirmed(response, act(review, rejectFinding("F-002")), confirmed)).toBe(false);
  });
});

describe("closing is a human act (CH-23)", () => {
  it("is not confirmed until the human confirms, and the confirmation lapses when anything it rests on changes", () => {
    const review = readyReview();
    const chain = verified(review, [resolved("F-001")]);
    expect(isClosureConfirmed(response, review, chain)).toBe(false);

    const confirmed: ChainState = { ...chain, confirmedClosure: closureFingerprint(response, review, chain) };
    expect(isClosureConfirmed(response, review, confirmed)).toBe(true);
    expect(isClosureConfirmed(response, act(review, { type: "set_answer", id: "Q-001", answer: "Minimum 10." }), confirmed)).toBe(false);
    expect(isClosureConfirmed(response, act(review, { type: "set_assumption_state", id: "A-001", state: "incorrect" }), confirmed)).toBe(false);
    expect(isClosureConfirmed(response, act(review, rejectFinding("F-001")), confirmed)).toBe(false);
  });
});
