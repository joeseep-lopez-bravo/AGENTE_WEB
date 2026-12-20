import {
  DECISION_LABEL,
  FINDING_DECISION_LABEL,
  buildQuestionItems,
  findQuestionForFinding,
  formatReviewProgress,
  reviewProgress,
  type CompletedState,
  type ReviewAction,
  type SessionState,
} from "../index";

function questionsSuffix(ids: readonly string[], response: CompletedState["response"]): string {
  const items = buildQuestionItems(response);
  const withQuestion = ids.filter((id) => findQuestionForFinding(items, id) !== undefined).length;
  return withQuestion === 0 ? "" : withQuestion === 1 ? ", junto con su pregunta" : ", junto con sus preguntas";
}

/** What a discard did, in the words of the person (CH-52). It is also the text of the "Deshacer" notice. */
export function describeDiscardedProblems(ids: readonly string[], response: CompletedState["response"]): string {
  const subject = ids.length === 1 ? `Problema ${ids[0]}` : `${ids.length} problemas`;
  return `${subject} descartado${ids.length === 1 ? "" : "s"}${questionsSuffix(ids, response)}.`;
}

/** What happened to the problems of a decision, in the words of the person (CH-52). */
function describeFindingDecision(
  ids: readonly string[],
  decision: "pending" | "approved" | "rejected",
  after: CompletedState,
): string {
  if (decision === "rejected") {
    return `${describeDiscardedProblems(ids, after.response)} Puede deshacerlo.`;
  }
  const subject = ids.length === 1 ? `Problema ${ids[0]}` : `${ids.length} problemas`;
  const label = decision === "pending" ? "restaurado" : FINDING_DECISION_LABEL[decision].toLowerCase();
  return `${subject} ${label}${ids.length === 1 ? "" : "s"}${questionsSuffix(ids, after.response)}.`;
}

/**
 * The sentence the live region says after a review action, or `null` when the change is not
 * worth interrupting for (typing a comment or an answer). It reads the state after the action.
 */
export function describeReviewAction(action: ReviewAction, after: SessionState): string | null {
  if (after.phase !== "completed") {
    return null;
  }
  const progress = formatReviewProgress(reviewProgress(after.review, after.response));
  switch (action.type) {
    case "set_decision":
      return action.kind === "finding"
        ? `${describeFindingDecision([action.id], action.decision, after)} ${progress}.`
        : `${action.id}: ${DECISION_LABEL[action.decision]}. ${progress}.`;
    case "bulk_decision": {
      if (action.kind === "finding") {
        return `${describeFindingDecision(action.ids, action.decision, after)} ${progress}.`;
      }
      return `${action.ids.length} casos de prueba: ${DECISION_LABEL[action.decision]}. ${progress}.`;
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
