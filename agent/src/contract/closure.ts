import type { QuestionAnswer } from "./schemas.js";

export type HumanDecision = "approved" | "rejected" | "pending";
export type VerdictStatus = "resolved" | "partially_resolved" | "still_open";
export type FindingSeverity = "blocker" | "major" | "minor";

export interface ClosureInput {
  /** `pending` means: not answered and not "No aplica". */
  questions: ReadonlyArray<{ id: string; state: QuestionAnswer["state"] }>;
  findings: ReadonlyArray<{
    id: string;
    /** Defaults to `major` when absent, so a caller that does not know the severity keeps its result (CH-35). */
    severity?: FindingSeverity;
    /** The human's call on the finding: `rejected` means "not a problem". */
    decision: HumanDecision;
    /** The verification verdict, when verification ran. */
    verdict?: VerdictStatus;
    /** The question this finding asked, so a "No aplica" answer can close it. */
    questionId?: string;
  }>;
  /** New problems found by verification. The application assigns the ids. */
  newProblems: ReadonlyArray<{
    id: string;
    severity: "blocker" | "major" | "minor";
    /** Defaults to `pending`. */
    decision?: HumanDecision;
  }>;
  assumptions: ReadonlyArray<{ id: string; decision: "confirmed" | "incorrect" | "undecided" }>;
}

export type ClosureMissingKind =
  | "pending_questions"
  | "open_findings"
  | "open_new_problems"
  | "undecided_assumptions";

export interface ClosureMissing {
  kind: ClosureMissingKind;
  count: number;
  ids: string[];
}

export type AcceptedLimitation =
  | {
      kind: "not_applicable_question";
      /** The question the human marked "No aplica". */
      id: string;
      /** Findings that this question closes. */
      findingIds: string[];
    }
  | {
      /** An open minor finding: it never blocks closure and passes as a limitation (CH-35). */
      kind: "minor_finding";
      /** The finding id, as the key of the list. */
      id: string;
      findingId: string;
    };

export interface ClosureResult {
  /** A suggestion only: closing a story is a human act (CH-23). */
  ready: boolean;
  missing: ClosureMissing[];
  acceptedLimitations: AcceptedLimitation[];
}

/**
 * Decides whether a story can be offered for closing (CH-22, amended by CH-35). Pure and deterministic: the
 * model never takes part. A story is ready when no question is pending, every blocker or major finding is
 * closed (verified resolved, rejected by the human, or its question is "No aplica"), no blocker or major new
 * problem is open, and every assumption is confirmed or marked incorrect. A review without findings needs no
 * verification. An open minor finding never blocks: it is listed as an accepted limitation, after the
 * "No aplica" questions, in the order the findings were given.
 */
export function computeClosure(input: ClosureInput): ClosureResult {
  const questionState = new Map(input.questions.map((question) => [question.id, question.state]));

  const isNotApplicable = (questionId: string | undefined) =>
    questionId !== undefined && questionState.get(questionId) === "not_applicable";

  const group = (kind: ClosureMissingKind, ids: string[]): ClosureMissing[] =>
    ids.length === 0 ? [] : [{ kind, count: ids.length, ids }];

  const openFindings = input.findings.filter(
    (finding) => finding.verdict !== "resolved" && finding.decision !== "rejected" && !isNotApplicable(finding.questionId),
  );
  const isMinor = (finding: { severity?: FindingSeverity }) => finding.severity === "minor";

  const missing: ClosureMissing[] = [
    ...group(
      "pending_questions",
      input.questions.filter((question) => question.state === "unanswered").map((question) => question.id),
    ),
    ...group(
      "open_findings",
      openFindings.filter((finding) => !isMinor(finding)).map((finding) => finding.id),
    ),
    ...group(
      "open_new_problems",
      input.newProblems
        .filter((problem) => problem.severity !== "minor" && (problem.decision ?? "pending") !== "rejected")
        .map((problem) => problem.id),
    ),
    ...group(
      "undecided_assumptions",
      input.assumptions.filter((assumption) => assumption.decision === "undecided").map((assumption) => assumption.id),
    ),
  ];

  const acceptedLimitations: AcceptedLimitation[] = [
    ...input.questions
      .filter((question) => question.state === "not_applicable")
      .map(
        (question): AcceptedLimitation => ({
          kind: "not_applicable_question",
          id: question.id,
          findingIds: input.findings.filter((finding) => finding.questionId === question.id).map((finding) => finding.id),
        }),
      ),
    ...openFindings
      .filter(isMinor)
      .map((finding): AcceptedLimitation => ({ kind: "minor_finding", id: finding.id, findingId: finding.id })),
  ];

  return { ready: missing.length === 0, missing, acceptedLimitations };
}
