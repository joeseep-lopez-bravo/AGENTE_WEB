import { computeClosure, type ClosureInput, type ClosureResult, type CompletedResponse } from "@contract";
import { analysisOf, improvementBasis, isImprovementCurrent, type ChainState } from "./chain";
import { buildQuestionItems, findQuestionForFinding } from "./questions";
import { getAssumptionReview, getFindingReview, getQuestionStatus, type ReviewState } from "./reviewState";

/**
 * The input of `computeClosure` (CH-22), derived from the session. Closure is decided by the contract's
 * pure function, never by the model and never re-implemented here:
 * - a question is pending, answered or "No aplica" as the human left it;
 * - a finding carries its severity (a minor one never blocks closure, CH-35), the human's approve/reject call, its question (so "No aplica" can close it) and,
 *   only while the improvement is current, the verification verdict;
 * - new problems come from verification with the human's call, `pending` by default;
 * - an unreviewed assumption is `undecided`.
 * A review with no findings has nothing to verify, so it can be ready with no improvement at all.
 */
export function buildClosureInput(
  response: CompletedResponse,
  review: ReviewState,
  chain: ChainState,
): ClosureInput {
  const analysis = analysisOf(response, chain);
  const items = buildQuestionItems(analysis);
  const verification = chain.improvement?.verification;
  const verified = verification?.status === "verified" ? verification : null;
  const verdicts = new Map(
    verified !== null && isImprovementCurrent(response, chain, review)
      ? verified.verdicts.map((verdict) => [verdict.findingId, verdict.status] as const)
      : [],
  );

  return {
    // A discarded question never blocks and never shows as pending (CH-53): it is left out, and so is the link to it.
    questions: items
      .filter((item) => getQuestionStatus(review, item.id) !== "discarded")
      .map((item) => {
        const status = getQuestionStatus(review, item.id);
        return { id: item.id, state: status === "pending" || status === "discarded" ? "unanswered" : status };
      }),
    findings: analysis.findings.map((finding) => {
      const verdict = verdicts.get(finding.id);
      const question = findQuestionForFinding(items, finding.id);
      const hasOpenQuestion = question !== undefined && getQuestionStatus(review, question.id) !== "discarded";
      return {
        id: finding.id,
        severity: finding.severity,
        decision: getFindingReview(review, finding.id).decision,
        ...(verdict === undefined ? {} : { verdict }),
        ...(hasOpenQuestion ? { questionId: question.id } : {}),
      };
    }),
    newProblems: (verified?.newProblems ?? []).map((problem) => ({
      id: problem.id,
      severity: problem.severity,
      decision: chain.newProblemDecisions[problem.id] ?? "pending",
    })),
    assumptions: analysis.assumptions.map((assumption) => {
      const state = getAssumptionReview(review, assumption.id).state;
      return { id: assumption.id, decision: state === "unreviewed" ? "undecided" : state };
    }),
  };
}

/** Closure of the story as it stands now. `ready` is a suggestion: closing is a human act (CH-23). */
export function computeStoryClosure(
  response: CompletedResponse,
  review: ReviewState,
  chain: ChainState,
): ClosureResult {
  return computeClosure(buildClosureInput(response, review, chain));
}

/**
 * Identifies the state a closure was confirmed in: the closure input, the answers and the improved
 * story it rests on. Any change to them gives another fingerprint.
 */
export function closureFingerprint(response: CompletedResponse, review: ReviewState, chain: ChainState): string {
  return JSON.stringify([
    buildClosureInput(response, review, chain),
    improvementBasis(response, chain, review),
    chain.improvement?.improved.story ?? null,
  ]);
}

/** True while the human's confirmation still describes the current state (CH-23). */
export function isClosureConfirmed(response: CompletedResponse, review: ReviewState, chain: ChainState): boolean {
  return chain.confirmedClosure !== null && chain.confirmedClosure === closureFingerprint(response, review, chain);
}
