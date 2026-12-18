import {
  DECISION_LABEL,
  formatReviewProgress,
  reviewProgress,
  type ReviewAction,
  type SessionState,
} from "../index";

/**
 * The sentence the live region says after a review action, or `null` when the change is not
 * worth interrupting for (typing a comment or an answer). It reads the state after the action.
 */
export function describeReviewAction(action: ReviewAction, after: SessionState): string | null {
  if (after.phase !== "completed") {
    return null;
  }
  const progress = formatReviewProgress(reviewProgress(after.review));
  switch (action.type) {
    case "set_decision":
      return `${action.id}: ${DECISION_LABEL[action.decision]}. ${progress}.`;
    case "bulk_decision": {
      const noun = action.kind === "finding" ? "problemas" : "casos de prueba";
      return `${action.ids.length} ${noun}: ${DECISION_LABEL[action.decision]}. ${progress}.`;
    }
    case "edit_test_case":
      return `Caso ${action.id} editado.`;
    case "revert_test_case_edit":
      return `Caso ${action.id}: se restauró el original.`;
    case "set_comment":
    case "set_answer":
    case "set_question_not_applicable":
    case "set_assumption_state":
    case "set_assumption_correction":
      return null;
  }
}
