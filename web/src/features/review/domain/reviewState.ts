import {
  TestCaseSchema,
  type CompletedResponse,
  type Finding,
  type TestCase,
} from "@contract";
import {
  ANSWER_MAX_LENGTH,
  PENDING_QUESTION,
  UNREVIEWED_ASSUMPTION,
  buildQuestionItems,
  findQuestionForFinding,
  questionStatus,
  type AssumptionCounts,
  type AssumptionReview,
  type AssumptionState,
  type QuestionCounts,
  type QuestionReview,
  type QuestionStatus,
} from "./questions";

export type ReviewDecision = "pending" | "approved" | "rejected";
export type ItemKind = "finding" | "testCase";

export const REVIEW_DECISIONS = ["pending", "approved", "rejected"] as const;

export interface FindingReview {
  readonly decision: ReviewDecision;
  readonly comment: string;
}

export interface TestCaseReview extends FindingReview {
  /** The user's edited version (W-18), or `null` while the original is untouched. */
  readonly edited: TestCase | null;
}

/** Review state lives only in the session. The agent's output stays `proposed` (W-19). */
export interface ReviewState {
  readonly findings: Readonly<Record<string, FindingReview>>;
  readonly testCases: Readonly<Record<string, TestCaseReview>>;
  /** Answers, keyed by `QuestionItem.id` (see `buildQuestionItems`). */
  readonly questions: Readonly<Record<string, QuestionReview>>;
  /** Confirmations of the agent's assumptions, keyed by assumption id (W-36). */
  readonly assumptions: Readonly<Record<string, AssumptionReview>>;
}

export interface DecisionCounts {
  readonly pending: number;
  readonly approved: number;
  readonly rejected: number;
  readonly total: number;
}

export const PENDING_REVIEW: FindingReview = { decision: "pending", comment: "" };

/** Every item starts pending with no comment (AC-W7). */
export function createReviewState(response: CompletedResponse): ReviewState {
  return {
    findings: Object.fromEntries(
      response.findings.map((finding) => [finding.id, { ...PENDING_REVIEW }]),
    ),
    testCases: Object.fromEntries(
      response.testCases.map((testCase) => [testCase.id, { ...PENDING_REVIEW, edited: null }]),
    ),
    questions: Object.fromEntries(
      buildQuestionItems(response).map((item) => [item.id, PENDING_QUESTION]),
    ),
    assumptions: Object.fromEntries(
      response.assumptions.map((assumption) => [assumption.id, UNREVIEWED_ASSUMPTION]),
    ),
  };
}

export function getFindingReview(state: ReviewState, id: string): FindingReview {
  return state.findings[id] ?? PENDING_REVIEW;
}

export function getTestCaseReview(state: ReviewState, id: string): TestCaseReview {
  return state.testCases[id] ?? { ...PENDING_REVIEW, edited: null };
}

export function getDecision(state: ReviewState, kind: ItemKind, id: string): ReviewDecision {
  return kind === "finding"
    ? getFindingReview(state, id).decision
    : getTestCaseReview(state, id).decision;
}

function updateItem(
  state: ReviewState,
  kind: ItemKind,
  id: string,
  change: (current: TestCaseReview) => TestCaseReview,
): ReviewState {
  if (kind === "finding") {
    const current = state.findings[id];
    if (current === undefined) {
      return state;
    }
    const next = change({ ...current, edited: null });
    return {
      ...state,
      findings: { ...state.findings, [id]: { decision: next.decision, comment: next.comment } },
    };
  }
  const current = state.testCases[id];
  if (current === undefined) {
    return state;
  }
  return { ...state, testCases: { ...state.testCases, [id]: change(current) } };
}

/** Unknown ids are ignored: nothing but the targeted item can change. */
export function setDecision(
  state: ReviewState,
  kind: ItemKind,
  id: string,
  decision: ReviewDecision,
): ReviewState {
  return updateItem(state, kind, id, (current) => ({ ...current, decision }));
}

export function setComment(
  state: ReviewState,
  kind: ItemKind,
  id: string,
  comment: string,
): ReviewState {
  return updateItem(state, kind, id, (current) => ({ ...current, comment }));
}

/**
 * Bulk action (W-17). It only touches the explicitly selected ids; an empty
 * selection returns the very same state.
 */
export function applyBulkDecision(
  state: ReviewState,
  kind: ItemKind,
  selectedIds: readonly string[],
  decision: ReviewDecision,
): ReviewState {
  return selectedIds.reduce((next, id) => setDecision(next, kind, id, decision), state);
}

/**
 * Decision on a problem (CH-50, CH-52). A problem is only discarded (`rejected`) or pending: the question it comes
 * from follows it. Rejecting discards the question too; setting it back to pending restores both. Other decisions
 * (an old file's approved problem) leave the question as it is.
 */
export function setFindingDecision(
  state: ReviewState,
  response: CompletedResponse,
  findingId: string,
  decision: ReviewDecision,
): ReviewState {
  const next = setDecision(state, "finding", findingId, decision);
  if (decision === "approved") {
    return next;
  }
  const question = findQuestionForFinding(buildQuestionItems(response), findingId);
  return question === undefined ? next : setQuestionDiscarded(next, question.id, decision === "rejected");
}

export function getQuestionReview(state: ReviewState, id: string): QuestionReview {
  return state.questions[id] ?? PENDING_QUESTION;
}

export function getQuestionStatus(state: ReviewState, id: string): QuestionStatus {
  return questionStatus(getQuestionReview(state, id));
}

export function getAssumptionReview(state: ReviewState, id: string): AssumptionReview {
  return state.assumptions[id] ?? UNREVIEWED_ASSUMPTION;
}

function updateQuestion(
  state: ReviewState,
  id: string,
  change: (current: QuestionReview) => QuestionReview,
): ReviewState {
  const current = state.questions[id];
  if (current === undefined) {
    return state;
  }
  const next = change(current);
  if (
    next.answer === current.answer &&
    next.notApplicable === current.notApplicable &&
    (next.discarded ?? false) === (current.discarded ?? false)
  ) {
    return state;
  }
  return { ...state, questions: { ...state.questions, [id]: next } };
}

/**
 * Stores the text of an answer (W-31, AC-W13). The status is derived: a non-blank
 * answer is `answered`. A text over `ANSWER_MAX_LENGTH`, or an unknown id, leaves
 * the state untouched; use `validateAnswer` to tell the user why.
 */
export function setQuestionAnswer(state: ReviewState, id: string, answer: string): ReviewState {
  if (answer.length > ANSWER_MAX_LENGTH) {
    return state;
  }
  return updateQuestion(state, id, (current) => ({ ...current, answer }));
}

/** Explicit "No aplica" mark. The answer text is kept, so unmarking restores the derived status. */
export function setQuestionNotApplicable(
  state: ReviewState,
  id: string,
  notApplicable: boolean,
): ReviewState {
  return updateQuestion(state, id, (current) => ({ ...current, notApplicable }));
}

/** Discards or restores a question (CH-52). The answer text and the "No aplica" mark are kept. */
export function setQuestionDiscarded(state: ReviewState, id: string, discarded: boolean): ReviewState {
  return updateQuestion(state, id, (current) => {
    if (discarded) {
      return { ...current, discarded: true };
    }
    const { discarded: _discarded, ...rest } = current;
    return rest;
  });
}

function updateAssumption(
  state: ReviewState,
  id: string,
  change: (current: AssumptionReview) => AssumptionReview,
): ReviewState {
  const current = state.assumptions[id];
  if (current === undefined) {
    return state;
  }
  const next = change(current);
  if (next.state === current.state && next.correction === current.correction) {
    return state;
  }
  return { ...state, assumptions: { ...state.assumptions, [id]: next } };
}

export function setAssumptionState(state: ReviewState, id: string, next: AssumptionState): ReviewState {
  return updateAssumption(state, id, (current) => ({ ...current, state: next }));
}

/** Optional correction of an incorrect assumption (W-36). Over `ANSWER_MAX_LENGTH` is ignored. */
export function setAssumptionCorrection(state: ReviewState, id: string, correction: string): ReviewState {
  if (correction.length > ANSWER_MAX_LENGTH) {
    return state;
  }
  return updateAssumption(state, id, (current) => ({ ...current, correction }));
}

export function countQuestions(state: ReviewState): QuestionCounts {
  const counts = { pending: 0, answered: 0, notApplicable: 0, discarded: 0 };
  for (const review of Object.values(state.questions)) {
    const status = questionStatus(review);
    if (status === "not_applicable") {
      counts.notApplicable += 1;
    } else {
      counts[status] += 1;
    }
  }
  return { ...counts, total: counts.pending + counts.answered + counts.notApplicable };
}

export function countAssumptions(state: ReviewState): AssumptionCounts {
  const counts = { unreviewed: 0, confirmed: 0, incorrect: 0 };
  for (const review of Object.values(state.assumptions)) {
    counts[review.state] += 1;
  }
  return { ...counts, total: counts.unreviewed + counts.confirmed + counts.incorrect };
}

export function countDecisions(state: ReviewState, kind: ItemKind): DecisionCounts {
  const items = kind === "finding" ? Object.values(state.findings) : Object.values(state.testCases);
  const counts = { pending: 0, approved: 0, rejected: 0 };
  for (const item of items) {
    counts[item.decision] += 1;
  }
  return { ...counts, total: items.length };
}

export interface ReviewProgress {
  /** Findings and test cases that were approved or rejected. */
  readonly decided: number;
  readonly total: number;
}

/**
 * Progress of the human review (CH-54). A test case counts when it has a decision. A problem counts when it is
 * discarded or decided, or, given the `response`, when its question is answered or "No aplica", or when it was
 * commented and has no question. Without the `response` the question links are unknown and only decisions count.
 */
export function reviewProgress(review: ReviewState, response?: CompletedResponse): ReviewProgress {
  const testCases = countDecisions(review, "testCase");
  const items = response === undefined ? [] : buildQuestionItems(response);
  let decidedFindings = 0;
  const findingIds = Object.keys(review.findings);
  for (const id of findingIds) {
    const finding = review.findings[id];
    if (finding === undefined) {
      continue;
    }
    const question = findQuestionForFinding(items, id);
    const status = question === undefined ? null : getQuestionStatus(review, question.id);
    const reviewed =
      finding.decision !== "pending" ||
      status === "answered" ||
      status === "not_applicable" ||
      (question === undefined && response !== undefined && finding.comment.trim().length > 0);
    if (reviewed) {
      decidedFindings += 1;
    }
  }
  const total = findingIds.length + testCases.total;
  return { decided: decidedFindings + testCases.total - testCases.pending, total };
}

/**
 * True when the user has approved, rejected, commented or edited anything. Answers and
 * assumption marks are not included: they travel into the next round (W-34).
 */
export function hasReviewDecisions(state: ReviewState): boolean {
  const touched = (item: FindingReview) => item.decision !== "pending" || item.comment.trim().length > 0;
  return (
    Object.values(state.findings).some(touched) ||
    Object.values(state.testCases).some((item) => touched(item) || item.edited !== null)
  );
}

export interface FindingFilter {
  readonly decision: ReviewDecision | "all";
  readonly severity: Finding["severity"] | "all";
  readonly category: Finding["category"] | "all";
}

export interface TestCaseFilter {
  readonly decision: ReviewDecision | "all";
  readonly priority: TestCase["priority"] | "all";
  readonly type: TestCase["type"] | "all";
}

export const NO_FINDING_FILTER: FindingFilter = {
  decision: "all",
  severity: "all",
  category: "all",
};

export const NO_TEST_CASE_FILTER: TestCaseFilter = {
  decision: "all",
  priority: "all",
  type: "all",
};

export function filterFindings(
  findings: readonly Finding[],
  state: ReviewState,
  filter: FindingFilter,
): Finding[] {
  return findings.filter(
    (finding) =>
      (filter.decision === "all" || getFindingReview(state, finding.id).decision === filter.decision) &&
      (filter.severity === "all" || finding.severity === filter.severity) &&
      (filter.category === "all" || finding.category === filter.category),
  );
}

export function filterTestCases(
  testCases: readonly TestCase[],
  state: ReviewState,
  filter: TestCaseFilter,
): TestCase[] {
  return testCases.filter(
    (testCase) =>
      (filter.decision === "all" || getTestCaseReview(state, testCase.id).decision === filter.decision) &&
      (filter.priority === "all" || testCase.priority === filter.priority) &&
      (filter.type === "all" || testCase.type === filter.type),
  );
}

export type TestCasePatch = Partial<
  Pick<
    TestCase,
    | "title"
    | "priority"
    | "type"
    | "preconditions"
    | "testData"
    | "steps"
    | "expectedResult"
    | "missingInformation"
    | "gherkin"
  >
>;

export type TestCaseEditResult =
  | { readonly ok: true; readonly testCase: TestCase }
  | { readonly ok: false; readonly message: string };

/** Applies a patch to a test case and validates it against the contract. */
export function previewTestCaseEdit(original: TestCase, patch: TestCasePatch): TestCaseEditResult {
  const parsed = TestCaseSchema.safeParse({ ...original, ...patch });
  if (!parsed.success) {
    return {
      ok: false,
      message:
        parsed.error.issues[0]?.message ?? "El caso de prueba editado no cumple el formato esperado.",
    };
  }
  return { ok: true, testCase: parsed.data };
}

/** Stores an edited version (W-18). The original stays in the response. Invalid edits are ignored. */
export function editTestCase(
  state: ReviewState,
  original: TestCase,
  patch: TestCasePatch,
): ReviewState {
  const preview = previewTestCaseEdit(original, patch);
  if (!preview.ok) {
    return state;
  }
  return updateItem(state, "testCase", original.id, (current) => ({
    ...current,
    edited: preview.testCase,
  }));
}

export function revertTestCaseEdit(state: ReviewState, id: string): ReviewState {
  return updateItem(state, "testCase", id, (current) => ({ ...current, edited: null }));
}

/** The version of a test case to show and export: the edit when there is one. */
export function effectiveTestCase(original: TestCase, state: ReviewState): TestCase {
  return getTestCaseReview(state, original.id).edited ?? original;
}

export function isEdited(state: ReviewState, testCaseId: string): boolean {
  return getTestCaseReview(state, testCaseId).edited !== null;
}

/** Actions the UI can dispatch against the review state. */
export type ReviewAction =
  | { readonly type: "set_decision"; readonly kind: ItemKind; readonly id: string; readonly decision: ReviewDecision }
  | { readonly type: "set_comment"; readonly kind: ItemKind; readonly id: string; readonly comment: string }
  | {
      readonly type: "bulk_decision";
      readonly kind: ItemKind;
      readonly ids: readonly string[];
      readonly decision: ReviewDecision;
    }
  | { readonly type: "edit_test_case"; readonly id: string; readonly patch: TestCasePatch }
  | { readonly type: "revert_test_case_edit"; readonly id: string }
  /** `id` is a `QuestionItem.id`. Refused when the text is over 1000 characters. */
  | { readonly type: "set_answer"; readonly id: string; readonly answer: string }
  | { readonly type: "set_question_not_applicable"; readonly id: string; readonly notApplicable: boolean }
  | { readonly type: "set_assumption_state"; readonly id: string; readonly state: AssumptionState }
  | { readonly type: "set_assumption_correction"; readonly id: string; readonly correction: string };

export function applyReviewAction(
  state: ReviewState,
  response: CompletedResponse,
  action: ReviewAction,
): ReviewState {
  switch (action.type) {
    case "set_decision":
      return action.kind === "finding"
        ? setFindingDecision(state, response, action.id, action.decision)
        : setDecision(state, action.kind, action.id, action.decision);
    case "set_comment":
      return setComment(state, action.kind, action.id, action.comment);
    case "bulk_decision":
      return action.kind === "finding"
        ? action.ids.reduce((next, id) => setFindingDecision(next, response, id, action.decision), state)
        : applyBulkDecision(state, action.kind, action.ids, action.decision);
    case "edit_test_case": {
      const original = response.testCases.find((testCase) => testCase.id === action.id);
      return original === undefined ? state : editTestCase(state, original, action.patch);
    }
    case "revert_test_case_edit":
      return revertTestCaseEdit(state, action.id);
    case "set_answer":
      return setQuestionAnswer(state, action.id, action.answer);
    case "set_question_not_applicable":
      return setQuestionNotApplicable(state, action.id, action.notApplicable);
    case "set_assumption_state":
      return setAssumptionState(state, action.id, action.state);
    case "set_assumption_correction":
      return setAssumptionCorrection(state, action.id, action.correction);
  }
}
