import {
  ImproveRequestSchema,
  ReviewRequestSchema,
  VerifyRequestSchema,
  type AssumptionDecision,
  type CompletedResponse,
  type ErrorCode,
  type ImproveCompleted,
  type ImproveRequest,
  type NewProblem,
  type OpenItem,
  type QuestionAnswer,
  type ResponseMeta,
  type ReviewRequest,
  type Verdict,
  type VerifyRequest,
} from "@contract";
import { CLARIFIED_CONTEXT_LIMIT, draftToRequest, requestToDraft } from "./input";
import type { LocalErrorCode } from "./labels";
import { UNREVIEWED_ASSUMPTION, buildQuestionIdMap, buildQuestionItems, findQuestionForFinding } from "./questions";
import { getAssumptionReview, getFindingReview, getQuestionStatus, type ReviewDecision, type ReviewState } from "./reviewState";

/**
 * The review-improve-verify chain around one analysis (see docs/features/qa-agent-chain). Everything
 * here is session data: the analysis stays untouched and the chain adds what came after it.
 */

/** Why a chain step did not produce its result. Same shape as the application's `FailureInfo`. */
export interface StepFailure {
  readonly code: ErrorCode | LocalErrorCode;
  readonly message: string;
  readonly retryable: boolean;
}

/** A problem found by verification, with the id the application gives it (`NP-001`). */
export interface IdentifiedNewProblem extends NewProblem {
  readonly id: string;
}

export type Verification =
  | {
      readonly status: "verified";
      readonly verdicts: readonly Verdict[];
      readonly newProblems: readonly IdentifiedNewProblem[];
      readonly meta: ResponseMeta;
    }
  /** The improved story exists but verification did not complete (CH-09, AC-C5). */
  | { readonly status: "unverified"; readonly error: StepFailure };

export interface ImprovementState {
  /** The agent's proposal. Always a proposal: it never replaces the original. */
  readonly improved: ImproveCompleted;
  /** The answers and assumption decisions the proposal was built from; see `isImprovementCurrent`. */
  readonly basis: string;
  readonly verification: Verification;
}

export type ClosedBy = "manual" | "auto";

export interface CasesState {
  /** The cases request that was sent: the story the cases are about (improved if it existed). */
  readonly request: ReviewRequest;
  /** True when the story was closed at that moment, by the human or automatically. False means provisional cases. */
  readonly closed: boolean;
  /** Who closed the story: the human who confirmed it, or the application when nothing was left open (CH-48). Meaningful only when `closed`. */
  readonly closedBy: ClosedBy;
  /** The analysis the cases were merged into, kept so a new generation starts from it. */
  readonly analysis: CompletedResponse;
  readonly meta: ResponseMeta;
}

export interface ChainState {
  readonly improvement: ImprovementState | null;
  /** The human's call on new problems, keyed by `IdentifiedNewProblem.id`. Absent means pending. */
  readonly newProblemDecisions: Readonly<Record<string, ReviewDecision>>;
  /** Fingerprint of the closure state the human confirmed (CH-23); see `isClosureConfirmed`. */
  readonly confirmedClosure: string | null;
  readonly cases: CasesState | null;
}

export const EMPTY_CHAIN: ChainState = {
  improvement: null,
  newProblemDecisions: {},
  confirmedClosure: null,
  cases: null,
};

/** The analysis the chain started from: the response before any cases were merged in. */
export function analysisOf(response: CompletedResponse, chain: ChainState): CompletedResponse {
  return chain.cases?.analysis ?? response;
}

/**
 * True when the result carries test cases or can: a `cases` result, or a legacy `full` response that
 * came with them. An `analysis` result has none until cases are generated (CH-25).
 */
export function hasCases(response: CompletedResponse, chain: ChainState): boolean {
  return chain.cases !== null || response.mode !== "analysis";
}

/** The request the cases and their coverage refer to: the cases request, else the one that was reviewed. */
export function coverageRequest(request: ReviewRequest, chain: ChainState): ReviewRequest {
  return chain.cases?.request ?? request;
}

// ---------------------------------------------------------------------------------------------
// Human decisions in contract shape
// ---------------------------------------------------------------------------------------------

/** Comment a discarded question travels with, so the agent does not address it (CH-53). Spanish, like the interface. */
export const DISCARDED_QUESTION_COMMENT = "Descartado por la persona: no debe resolverse en la historia.";

/** Every question as the human left it, with contract ids (`Q-nnn`). A discarded one travels as "No aplica" with a note. */
export function buildQuestionAnswers(response: CompletedResponse, review: ReviewState): QuestionAnswer[] {
  const ids = buildQuestionIdMap(response);
  return buildQuestionItems(response).map((item): QuestionAnswer => {
    const status = getQuestionStatus(review, item.id);
    const id = ids.toContract(item.id);
    if (status === "answered") {
      return { id, text: item.text, state: "answered", answer: (review.questions[item.id]?.answer ?? "").trim() };
    }
    if (status === "discarded") {
      return { id, text: item.text, state: "not_applicable", comment: DISCARDED_QUESTION_COMMENT };
    }
    return { id, text: item.text, state: status === "pending" ? "unanswered" : "not_applicable" };
  });
}

/** A problem the person discarded (CH-52): rejected findings are the discarded ones; there is no other meaning left. */
export function isDiscardedFinding(review: ReviewState, findingId: string): boolean {
  return getFindingReview(review, findingId).decision === "rejected";
}

/** Every assumption with the human decision; "unreviewed" travels as "undecided". */
export function buildAssumptionDecisions(response: CompletedResponse, review: ReviewState): AssumptionDecision[] {
  return response.assumptions.map((assumption): AssumptionDecision => {
    const item = getAssumptionReview(review, assumption.id);
    const decision = item.state === "unreviewed" ? "undecided" : item.state;
    const correction = item.state === "incorrect" ? item.correction.trim() : "";
    return {
      id: assumption.id,
      statement: assumption.statement,
      sourceRef: assumption.sourceRef,
      decision,
      ...(correction.length > 0 ? { comment: correction } : {}),
    };
  });
}

/** What an improvement was built from. A different key later means the proposal is out of date. */
export function improvementBasis(response: CompletedResponse, chain: ChainState, review: ReviewState): string {
  const analysis = analysisOf(response, chain);
  return JSON.stringify([buildQuestionAnswers(analysis, review), buildAssumptionDecisions(analysis, review)]);
}

/** False once an answer, a "No aplica" mark or an assumption decision changed after the improvement. */
export function isImprovementCurrent(response: CompletedResponse, chain: ChainState, review: ReviewState): boolean {
  return chain.improvement !== null && chain.improvement.basis === improvementBasis(response, chain, review);
}

export type QuestionStateOfFinding = "answered" | "not_applicable" | "unanswered" | "none";

/**
 * What happened to the question of a finding, through the same link the Questions view uses
 * (`buildQuestionItems`). A finding with no question is `none`.
 */
export function questionStateOfFinding(
  response: CompletedResponse,
  review: ReviewState,
  findingId: string,
): QuestionStateOfFinding {
  const item = findQuestionForFinding(buildQuestionItems(response), findingId);
  if (item === undefined) {
    return "none";
  }
  const status = getQuestionStatus(review, item.id);
  if (status === "discarded") {
    return "not_applicable";
  }
  return status === "pending" ? "unanswered" : status;
}

// ---------------------------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------------------------

/** The story as a plain review request: no mode, no cases input and nothing about review rounds. */
function plainStory(request: ReviewRequest): ReviewRequest {
  const { mode: _mode, casesInput: _casesInput, round: _round, askedQuestions: _askedQuestions, ...story } = request;
  return story;
}

export type BuildChainRequestResult<T> =
  | { readonly ok: true; readonly request: T }
  | { readonly ok: false; readonly reason: "no_answers" | "request_invalid"; readonly message: string };

function invalid(message: string): { ok: false; reason: "request_invalid"; message: string } {
  return { ok: false, reason: "request_invalid", message };
}

/**
 * The improvement request (CH-11): the reviewed story, the agent's findings, every question with its
 * state and every assumption with its decision. At least one answered question is required. The UI
 * shows this as the preview of what is sent.
 */
export function buildImproveRequest(
  request: ReviewRequest,
  response: CompletedResponse,
  review: ReviewState,
): BuildChainRequestResult<ImproveRequest> {
  const questions = buildQuestionAnswers(response, review);
  if (!questions.some((question) => question.state === "answered")) {
    return {
      ok: false,
      reason: "no_answers",
      message:
        "Para proponer la historia mejorada, responda al menos una pregunta. Marcar supuestos o preguntas como «No aplica» no es suficiente.",
    };
  }
  const parsed = ImproveRequestSchema.safeParse({
    original: plainStory(request),
    findings: response.findings.filter((finding) => !isDiscardedFinding(review, finding.id)),
    questions,
    assumptions: buildAssumptionDecisions(response, review),
  });
  return parsed.success ? { ok: true, request: parsed.data } : invalid("La solicitud de mejora no es válida.");
}

/** Verification request: each original finding with what happened to its question, and the proposal. */
export function buildVerifyRequest(
  original: ReviewRequest,
  response: CompletedResponse,
  review: ReviewState,
  improved: ImproveCompleted,
): BuildChainRequestResult<VerifyRequest> {
  const parsed = VerifyRequestSchema.safeParse({
    original: plainStory(original),
    findings: response.findings
      .filter((finding) => !isDiscardedFinding(review, finding.id))
      .map((finding) => ({
        finding,
        questionState: questionStateOfFinding(response, review, finding.id),
      })),
    improved: { title: improved.title, story: improved.story, acceptanceCriteria: improved.acceptanceCriteria },
  });
  return parsed.success ? { ok: true, request: parsed.data } : invalid("La solicitud de verificación no es válida.");
}

/**
 * The request for a new analysis round over the improved story (CH-17). Same context, language and
 * data classification as the reviewed request; the improved title, story and criteria replace the
 * story. It goes through the same validation as the input form.
 */
export function buildImprovedStoryRequest(
  request: ReviewRequest,
  improved: ImproveCompleted,
): BuildChainRequestResult<ReviewRequest> {
  const draft = requestToDraft({
    ...plainStory(request),
    title: improved.title,
    story: improved.story,
    acceptanceCriteria: improved.acceptanceCriteria,
  });
  const result = draftToRequest(draft, { contextLimit: CLARIFIED_CONTEXT_LIMIT });
  if (!result.ok) {
    return invalid(result.errors[0]?.message ?? "La historia mejorada no es válida como solicitud.");
  }
  return { ok: true, request: { ...result.request, mode: "analysis" } };
}

export type CasesKind = "closed" | "provisional";

/**
 * Items the story leaves undecided (CH-24): the improvement's own list, plus every question that is
 * not answered. They are identified by contract ids.
 */
export function buildOpenItems(
  response: CompletedResponse,
  review: ReviewState,
  chain: ChainState,
): OpenItem[] {
  const items: OpenItem[] = [...(chain.improvement?.improved.openItems ?? [])];
  const known = new Set(items.map((item) => item.sourceId));
  for (const question of buildQuestionAnswers(response, review)) {
    if (question.state !== "answered" && question.comment !== DISCARDED_QUESTION_COMMENT && !known.has(question.id)) {
      items.push({ sourceId: question.id, text: question.text });
      known.add(question.id);
    }
  }
  return items;
}

/**
 * The cases request (CH-21, CH-27): the current story (improved if it exists, else the original) and
 * the closure context. `kind: "closed"` is the caller's claim that the story is closed: the session checks
 * that the human confirmed it, or that the automatic generation applies (CH-48), before it asks for it.
 */
export function buildCasesRequest(
  request: ReviewRequest,
  response: CompletedResponse,
  review: ReviewState,
  chain: ChainState,
  kind: CasesKind,
): BuildChainRequestResult<ReviewRequest> {
  const analysis = analysisOf(response, chain);
  const improved = chain.improvement?.improved;
  const parsed = ReviewRequestSchema.safeParse({
    ...plainStory(request),
    ...(improved === undefined
      ? {}
      : { title: improved.title, story: improved.story, acceptanceCriteria: improved.acceptanceCriteria }),
    mode: "cases",
    casesInput: {
      closed: kind === "closed",
      questions: buildQuestionAnswers(analysis, review),
      findings: analysis.findings,
      assumptions: buildAssumptionDecisions(analysis, review),
      openItems: buildOpenItems(analysis, review, chain),
    },
  });
  return parsed.success ? { ok: true, request: parsed.data } : invalid("La solicitud de casos no es válida.");
}

// ---------------------------------------------------------------------------------------------
// Merging the results into the session
// ---------------------------------------------------------------------------------------------

/** Assigns `NP-001`... in the order verification listed them. */
export function identifyNewProblems(problems: readonly NewProblem[]): IdentifiedNewProblem[] {
  return problems.map((problem, index) => ({ ...problem, id: `NP-${String(index + 1).padStart(3, "0")}` }));
}

/**
 * The analysis with the cases of a `cases` response. Findings and questions stay the analysis'
 * own (a cases response carries none); assumptions the agent added for its cases are appended.
 */
export function mergeCases(analysis: CompletedResponse, cases: CompletedResponse): CompletedResponse {
  const known = new Set(analysis.assumptions.map((assumption) => assumption.id));
  return {
    ...analysis,
    mode: "cases",
    testCases: cases.testCases,
    coverageGaps: cases.coverageGaps,
    assumptions: [...analysis.assumptions, ...cases.assumptions.filter((assumption) => !known.has(assumption.id))],
  };
}

/** Review state for a merged response: the new cases start pending; every decision about the analysis stays. */
export function reviewWithCases(review: ReviewState, merged: CompletedResponse): ReviewState {
  return {
    ...review,
    testCases: Object.fromEntries(
      merged.testCases.map((testCase) => [testCase.id, { decision: "pending", comment: "", edited: null }]),
    ),
    assumptions: Object.fromEntries(
      merged.assumptions.map((assumption) => [assumption.id, review.assumptions[assumption.id] ?? UNREVIEWED_ASSUMPTION]),
    ),
  };
}

export type DependencyTarget =
  | { readonly kind: "question"; readonly id: string }
  | { readonly kind: "finding"; readonly id: string }
  | { readonly kind: "assumption"; readonly id: string };

/**
 * Where a `dependsOn` or change `sourceId` points in the interface (CH-28). Questions come back with
 * the interface's own id, so the link can target the question row.
 */
export function resolveDependency(response: CompletedResponse, contractId: string): DependencyTarget | null {
  switch (contractId.charAt(0)) {
    case "Q": {
      const id = buildQuestionIdMap(response).toItem(contractId);
      return buildQuestionItems(response).some((item) => item.id === id) ? { kind: "question", id } : null;
    }
    case "F":
      return response.findings.some((finding) => finding.id === contractId) ? { kind: "finding", id: contractId } : null;
    case "A":
      return response.assumptions.some((assumption) => assumption.id === contractId)
        ? { kind: "assumption", id: contractId }
        : null;
    default:
      return null;
  }
}
