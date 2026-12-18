import type {
  ClosureMissing,
  ClosureMissingKind,
  ClosureResult,
  CompletedResponse,
  ImproveCompleted,
  ImproveRequest,
  ReviewRequest,
  StoryChange,
} from "@contract";
import {
  analysisOf,
  hasCases,
  isImprovementCurrent,
  resolveDependency,
  type ChainState,
  type ImprovementState,
} from "./chain";
import { computeStoryClosure, isClosureConfirmed } from "./closure";
import { countAnswersUsed, type AnswersUsed } from "./clarifications";
import { CHAIN_LABEL } from "./labels";
import { buildQuestionIdMap, buildQuestionItems } from "./questions";
import { getAssumptionReview, getFindingReview, getQuestionStatus, type ReviewState } from "./reviewState";

/** Pure selectors over the session for the result screens (CH-13, CH-25 to CH-28). */

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** CH-37: said when minor findings are the only open points. The same words in the progress line, the tab and the closing. */
export const MINOR_ONLY_NOTICE = "Solo quedan observaciones menores: puede cerrar y pasarán como limitaciones aceptadas";

/** True when the story can close and the only open points are minor findings (CH-35, CH-37). */
function onlyMinorFindingsOpen(closure: ClosureResult): boolean {
  return closure.ready && closure.acceptedLimitations.some((limitation) => limitation.kind === "minor_finding");
}

// ---------------------------------------------------------------------------------------------
// Closure checklist (CH-25)
// ---------------------------------------------------------------------------------------------

export interface ChecklistItem {
  readonly kind: ClosureMissingKind;
  readonly count: number;
  /** Ids as the interface knows them (question item ids, finding ids, assumption ids, `NP-nnn`). */
  readonly ids: readonly string[];
  /** For example "4 preguntas pendientes". */
  readonly text: string;
}

function checklistText(missing: ClosureMissing): string {
  const { count } = missing;
  switch (missing.kind) {
    case "pending_questions":
      return plural(count, "pregunta pendiente", "preguntas pendientes");
    case "open_findings":
      return plural(count, "problema abierto", "problemas abiertos");
    case "open_new_problems":
      return plural(count, "problema nuevo abierto", "problemas nuevos abiertos");
    case "undecided_assumptions":
      return plural(count, "supuesto sin confirmar", "supuestos sin confirmar");
  }
}

/** What is missing before the story is ready to close, as the short list the locked tab shows. */
export function buildClosureChecklist(missing: readonly ClosureMissing[]): ChecklistItem[] {
  return missing.map((item) => ({ kind: item.kind, count: item.count, ids: item.ids, text: checklistText(item) }));
}

function nextActionText(missing: ClosureMissing): string {
  const { count } = missing;
  switch (missing.kind) {
    case "pending_questions":
      return `responder ${plural(count, "pregunta", "preguntas")}`;
    case "open_findings":
      return `resolver ${plural(count, "problema abierto", "problemas abiertos")}: ${
        count === 1
          ? "corrija su respuesta, márquelo «No aplica» o recházelo"
          : "corrija sus respuestas, márquelos «No aplica» o recházelos"
      }`;
    case "open_new_problems":
      return `revisar ${plural(count, "problema nuevo", "problemas nuevos")}`;
    case "undecided_assumptions":
      return `confirmar ${plural(count, "supuesto", "supuestos")}`;
  }
}

// ---------------------------------------------------------------------------------------------
// Preview of the improvement request (CH-11)
// ---------------------------------------------------------------------------------------------

export interface ImprovePreview {
  /** Answers that will be applied. */
  readonly answered: number;
  /** Questions marked "No aplica": they become open items, never text. */
  readonly notApplicable: number;
  /** Questions left unanswered: they become open items, never text. */
  readonly unanswered: number;
  readonly confirmedAssumptions: number;
  readonly incorrectAssumptions: number;
  readonly undecidedAssumptions: number;
  /** Findings the agent will be given as context. */
  readonly findings: number;
}

/** What `buildImproveRequest` will send, in counts, so the person sees it before confirming. */
export function summarizeImproveRequest(request: ImproveRequest): ImprovePreview {
  const count = <T,>(items: readonly T[], test: (item: T) => boolean) => items.filter(test).length;
  return {
    answered: count(request.questions, (question) => question.state === "answered"),
    notApplicable: count(request.questions, (question) => question.state === "not_applicable"),
    unanswered: count(request.questions, (question) => question.state === "unanswered"),
    confirmedAssumptions: count(request.assumptions, (assumption) => assumption.decision === "confirmed"),
    incorrectAssumptions: count(request.assumptions, (assumption) => assumption.decision === "incorrect"),
    undecidedAssumptions: count(request.assumptions, (assumption) => assumption.decision === "undecided"),
    findings: request.findings.length,
  };
}

// ---------------------------------------------------------------------------------------------
// Verdict sentence (CH-13)
// ---------------------------------------------------------------------------------------------

export interface VerificationSummary {
  readonly status: "none" | "verified" | "unverified";
  /** Original problems verification marked resolved. */
  readonly resolved: number;
  /** Original problems it judged. */
  readonly total: number;
  readonly partiallyResolved: number;
  readonly stillOpen: number;
  /** Problems verification found that the story did not have before. */
  readonly newProblems: number;
  /** `total - resolved`: partial and open problems both still need work. */
  readonly unresolved: number;
  /** "N de M problemas resueltos, K nuevos, P sin resolver", or the unverified notice. Empty with no improvement. */
  readonly sentence: string;
}

export function summarizeVerification(improvement: ImprovementState | null): VerificationSummary {
  const none = {
    resolved: 0,
    total: 0,
    partiallyResolved: 0,
    stillOpen: 0,
    newProblems: 0,
    unresolved: 0,
  } as const;
  if (improvement === null) {
    return { status: "none", ...none, sentence: "" };
  }
  const { verification } = improvement;
  if (verification.status === "unverified") {
    return {
      status: "unverified",
      ...none,
      sentence: `${CHAIN_LABEL.notVerified}: no se pudo comprobar qué problemas resuelve la propuesta.`,
    };
  }
  const resolved = verification.verdicts.filter((verdict) => verdict.status === "resolved").length;
  const partiallyResolved = verification.verdicts.filter((verdict) => verdict.status === "partially_resolved").length;
  const stillOpen = verification.verdicts.filter((verdict) => verdict.status === "still_open").length;
  const total = verification.verdicts.length;
  const newProblems = verification.newProblems.length;
  const unresolved = total - resolved;
  const sentence =
    total === 0
      ? `No había problemas que verificar, ${plural(newProblems, "nuevo", "nuevos")}`
      : `${resolved} de ${plural(total, "problema resuelto", "problemas resueltos")}, ${plural(newProblems, "nuevo", "nuevos")}, ${unresolved} sin resolver`;
  return { status: "verified", resolved, total, partiallyResolved, stillOpen, newProblems, unresolved, sentence };
}

// ---------------------------------------------------------------------------------------------
// Why of a change (CH-14)
// ---------------------------------------------------------------------------------------------

/**
 * The plain-words reason line of a change: "Aplica su respuesta a Q-001". The question id is the one
 * the Questions view shows, which differs from the contract's only for a question no list carried.
 */
export function describeChange(response: CompletedResponse, change: StoryChange): string {
  switch (change.kind) {
    case "answer":
      return `Aplica su respuesta a ${buildQuestionIdMap(response).toItem(change.sourceId)}`;
    case "assumption":
      return `Aplica el supuesto confirmado ${change.sourceId}`;
    case "reword":
      return "Aclara la redacción sin cambiar el significado";
  }
}

// ---------------------------------------------------------------------------------------------
// Tabs (CH-13, CH-25)
// ---------------------------------------------------------------------------------------------

export interface TabAvailability {
  /** The Historia mejorada tab exists only once an improvement does. */
  readonly improved: boolean;
  readonly testCases: {
    /** The tab is always present; it is locked until cases exist. */
    readonly locked: boolean;
    /** "Se generan cuando la historia esté cerrada" while locked, else null. */
    readonly notice: string | null;
    /** What is missing before the story can close; empty when nothing is missing. */
    readonly checklist: readonly ChecklistItem[];
    readonly readyToClose: boolean;
    /** True when the only open points are minor findings (CH-37); they are never in the checklist. */
    readonly onlyMinorFindingsOpen: boolean;
  };
  /** Cobertura appears only together with cases. */
  readonly coverage: boolean;
}

export function buildTabAvailability(
  response: CompletedResponse,
  review: ReviewState,
  chain: ChainState,
): TabAvailability {
  const withCases = hasCases(response, chain);
  const closure = computeStoryClosure(response, review, chain);
  return {
    improved: chain.improvement !== null,
    testCases: {
      locked: !withCases,
      notice: withCases ? null : CHAIN_LABEL.casesLocked,
      checklist: buildClosureChecklist(closure.missing),
      readyToClose: closure.ready,
      onlyMinorFindingsOpen: onlyMinorFindingsOpen(closure),
    },
    coverage: withCases,
  };
}

// ---------------------------------------------------------------------------------------------
// Progress line (CH-26)
// ---------------------------------------------------------------------------------------------

export type ChainStage = "answer" | "improve" | "resolve" | "close" | "cases" | "done";

export interface ProgressLine {
  readonly stage: ChainStage;
  /** Where the story is, for example "Responder preguntas". */
  readonly current: string;
  /** The next action in lower case ("responder 4 preguntas"), or null when nothing is left to do. */
  readonly next: string | null;
  /** The compact line: "Siguiente: responder 4 preguntas", or `current` when there is no next action. */
  readonly text: string;
  /** `MINOR_ONLY_NOTICE` while the story waits to be closed with only minor findings open (CH-37), else null. */
  readonly note: string | null;
}

function line(stage: ChainStage, current: string, next: string | null, note: string | null = null): ProgressLine {
  return { stage, current, next, text: next === null ? current : `Siguiente: ${next}`, note };
}

export function buildProgressLine(
  response: CompletedResponse,
  review: ReviewState,
  chain: ChainState,
): ProgressLine {
  const closure = computeStoryClosure(response, review, chain);
  const pending = closure.missing.find((item) => item.kind === "pending_questions");
  if (pending !== undefined) {
    return line("answer", "Responder preguntas", nextActionText(pending));
  }

  if (!closure.ready) {
    const answered = buildQuestionItems(analysisOf(response, chain)).some(
      (item) => getQuestionStatus(review, item.id) === "answered",
    );
    const { improvement } = chain;
    if (answered && (improvement === null || !isImprovementCurrent(response, chain, review))) {
      return line(
        "improve",
        "Mejorar la historia",
        improvement === null ? "proponer la historia mejorada" : "volver a proponer la historia mejorada",
      );
    }
    if (improvement?.verification.status === "unverified") {
      return line("improve", "Verificar la propuesta", "verificar la propuesta");
    }
    const first = closure.missing[0];
    return line("resolve", "Resolver lo que sigue abierto", first === undefined ? null : nextActionText(first));
  }

  if (!isClosureConfirmed(response, review, chain)) {
    return line(
      "close",
      "Cerrar la historia",
      "cerrar la historia y generar casos",
      onlyMinorFindingsOpen(closure) ? MINOR_ONLY_NOTICE : null,
    );
  }
  if (chain.cases === null || !chain.cases.closed) {
    return line("cases", "Historia cerrada", "generar los casos de prueba");
  }
  return line("done", "Casos de prueba generados", null);
}

// ---------------------------------------------------------------------------------------------
// Closure preview (CH-27)
// ---------------------------------------------------------------------------------------------

/** What the closing accepts without deciding it (CH-22, CH-35). Both kinds are listed in the preview and in the export. */
export type AcceptedLimitationView =
  | {
      readonly kind: "not_applicable_question";
      /** The question the human marked "No aplica", with the interface's id. */
      readonly questionId: string;
      readonly text: string;
      readonly findingIds: readonly string[];
    }
  | {
      /** An open minor finding: it never blocks closure and passes as a limitation. */
      readonly kind: "minor_finding";
      readonly findingId: string;
      /** The finding's explanation on one line, shortened. */
      readonly text: string;
    };

const LIMITATION_TEXT_MAX = 140;

function shortText(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= LIMITATION_TEXT_MAX ? flat : `${flat.slice(0, LIMITATION_TEXT_MAX - 1).trimEnd()}…`;
}

/** The accepted limitations of a closure, with the texts the screens and the export show. `analysis` is the response the closure was computed on. */
export function buildAcceptedLimitationViews(analysis: CompletedResponse, closure: ClosureResult): AcceptedLimitationView[] {
  const questionText = new Map(buildQuestionItems(analysis).map((item) => [item.id, item.text]));
  const findingText = new Map(analysis.findings.map((finding) => [finding.id, finding.explanation]));
  return closure.acceptedLimitations.map((limitation): AcceptedLimitationView => {
    switch (limitation.kind) {
      case "not_applicable_question":
        return {
          kind: "not_applicable_question",
          questionId: limitation.id,
          text: questionText.get(limitation.id) ?? limitation.id,
          findingIds: limitation.findingIds,
        };
      case "minor_finding":
        return {
          kind: "minor_finding",
          findingId: limitation.findingId,
          text: shortText(findingText.get(limitation.findingId) ?? limitation.findingId),
        };
    }
  });
}

export interface ClosurePreview {
  /** A suggestion only: closing is a human act (CH-23). */
  readonly ready: boolean;
  /** The human already confirmed the closure and nothing changed since. */
  readonly confirmed: boolean;
  readonly answeredQuestions: number;
  /** Answers of earlier rounds, found in the clarification blocks of the context (CH-47). */
  readonly earlierAnswers: number;
  /** Every answer that goes into the cases: the current round's plus the earlier ones (CH-47). */
  readonly answersUsed: number;
  /** Findings the human rejected as not a problem. */
  readonly rejectedFindings: number;
  /** Findings verification marked resolved (only while the improvement is current). */
  readonly resolvedFindings: number;
  readonly confirmedAssumptions: number;
  readonly incorrectAssumptions: number;
  /** Questions marked "No aplica" and open minor findings: the story is closed without deciding them, and the closing says so. */
  readonly acceptedLimitations: readonly AcceptedLimitationView[];
  /** True when the only open points are minor findings (CH-37). */
  readonly onlyMinorFindingsOpen: boolean;
  /** What is still missing; empty when `ready`. */
  readonly checklist: readonly ChecklistItem[];
}

export function buildClosurePreview(
  response: CompletedResponse,
  review: ReviewState,
  chain: ChainState,
  request: ReviewRequest,
): ClosurePreview {
  const analysis = analysisOf(response, chain);
  const closure = computeStoryClosure(response, review, chain);
  const items = buildQuestionItems(analysis);
  const verification = chain.improvement?.verification;
  const current = isImprovementCurrent(response, chain, review);
  const answeredQuestions = items.filter((item) => getQuestionStatus(review, item.id) === "answered").length;
  const answers = countAnswersUsed(answeredQuestions, request.context);
  return {
    ready: closure.ready,
    confirmed: isClosureConfirmed(response, review, chain),
    answeredQuestions,
    earlierAnswers: answers.earlier,
    answersUsed: answers.total,
    rejectedFindings: analysis.findings.filter((finding) => getFindingReview(review, finding.id).decision === "rejected")
      .length,
    resolvedFindings:
      verification?.status === "verified" && current
        ? verification.verdicts.filter((verdict) => verdict.status === "resolved").length
        : 0,
    confirmedAssumptions: analysis.assumptions.filter(
      (assumption) => getAssumptionReview(review, assumption.id).state === "confirmed",
    ).length,
    incorrectAssumptions: analysis.assumptions.filter(
      (assumption) => getAssumptionReview(review, assumption.id).state === "incorrect",
    ).length,
    acceptedLimitations: buildAcceptedLimitationViews(analysis, closure),
    onlyMinorFindingsOpen: onlyMinorFindingsOpen(closure),
    checklist: buildClosureChecklist(closure.missing),
  };
}

// ---------------------------------------------------------------------------------------------
// Dependencies of provisional cases (CH-28)
// ---------------------------------------------------------------------------------------------

export interface DependencyView {
  /** The id as the interface shows it ("Q-002", or "Q-F-001" for a question only a finding carried). */
  readonly id: string;
  readonly kind: "question" | "finding" | "assumption" | "unknown";
}

/** "Depende de: Q-002": each `dependsOn` id with the kind of item it links to. */
export function describeDependencies(response: CompletedResponse, dependsOn: readonly string[]): DependencyView[] {
  return dependsOn.map((contractId) => {
    const target = resolveDependency(response, contractId);
    return target === null ? { id: contractId, kind: "unknown" } : { id: target.id, kind: target.kind };
  });
}

// ---------------------------------------------------------------------------------------------
// Plain text of the improved story (CH-17)
// ---------------------------------------------------------------------------------------------

const CRITERIA_HEADING: Readonly<Record<ReviewRequest["language"], string>> = {
  es: "Criterios de aceptación",
  en: "Acceptance criteria",
};

/** The improved story as plain text, ready to paste somewhere else: title, story, then the criteria. */
export function formatImprovedStory(
  improved: Pick<ImproveCompleted, "title" | "story" | "acceptanceCriteria">,
  language: ReviewRequest["language"],
): string {
  const parts = [improved.title, "", improved.story];
  if (improved.acceptanceCriteria.length > 0) {
    parts.push("", CRITERIA_HEADING[language], ...improved.acceptanceCriteria.map((criterion) => `- ${criterion.id}: ${criterion.text}`));
  }
  return parts.join("\n");
}

// ---------------------------------------------------------------------------------------------
// Changes by part of the story (CH-14)
// ---------------------------------------------------------------------------------------------

export interface ChangeGroup {
  /** `title`, `story` or the id of an original criterion. */
  readonly target: string;
  /** "Historia", "Título" or "Criterio AC-1". */
  readonly label: string;
  readonly changes: readonly StoryChange[];
}

function targetLabel(target: string): string {
  switch (target) {
    case "title":
      return "Título";
    case "story":
      return "Historia";
    default:
      return `Criterio ${target}`;
  }
}

/** The changes grouped by the part of the story they modify, in the order they first appear. */
export function groupChangesByTarget(changes: readonly StoryChange[]): ChangeGroup[] {
  const order: string[] = [];
  const byTarget = new Map<string, StoryChange[]>();
  for (const change of changes) {
    const list = byTarget.get(change.targetRef);
    if (list === undefined) {
      order.push(change.targetRef);
      byTarget.set(change.targetRef, [change]);
    } else {
      list.push(change);
    }
  }
  return order.map((target) => ({ target, label: targetLabel(target), changes: byTarget.get(target) ?? [] }));
}

// ---------------------------------------------------------------------------------------------
// What is sent, as text (CH-11, CH-27)
// ---------------------------------------------------------------------------------------------

const QUESTION_STATE_TEXT = { answered: "respondida", unanswered: "sin respuesta", not_applicable: "no aplica" } as const;
const ASSUMPTION_DECISION_TEXT = { confirmed: "confirmado", incorrect: "incorrecto", undecided: "sin decidir" } as const;

/**
 * What the improvement request carries about the human's decisions, for the confirmation dialog: every
 * question with its state and answer, every assumption with its decision. The story, the criteria and the
 * findings travel too and are counted in `summarizeImproveRequest`.
 */
export function formatImproveRequestPreview(request: ImproveRequest): string {
  const questions = request.questions.map((question) => {
    const head = `${question.id} (${QUESTION_STATE_TEXT[question.state]}): ${question.text}`;
    return question.answer === undefined ? head : `${head}\n  Respuesta: ${question.answer}`;
  });
  const assumptions = request.assumptions.map((assumption) => {
    const head = `${assumption.id} (${ASSUMPTION_DECISION_TEXT[assumption.decision]}): ${assumption.statement}`;
    return assumption.comment === undefined ? head : `${head}\n  Corrección: ${assumption.comment}`;
  });
  const sections: string[] = [];
  if (questions.length > 0) {
    sections.push(`Preguntas\n${questions.join("\n")}`);
  }
  if (assumptions.length > 0) {
    sections.push(`Supuestos\n${assumptions.join("\n")}`);
  }
  return sections.join("\n\n");
}

export interface AutomaticClosureNote {
  /** The sentence of CH-49. */
  readonly text: string;
  /** The answers the cases were built on (CH-47), as the cases request carried them. */
  readonly answers: AnswersUsed;
  /** Open minor findings and "No aplica" points the story was closed with. */
  readonly limitations: readonly AcceptedLimitationView[];
}

/** The note of cases that came from an automatic closure (CH-49), or `null` for any other cases. */
export function buildAutomaticClosureNote(
  response: CompletedResponse,
  review: ReviewState,
  chain: ChainState,
): AutomaticClosureNote | null {
  const { cases } = chain;
  if (cases === null || !cases.closed || cases.closedBy !== "auto") {
    return null;
  }
  const answered = (cases.request.casesInput?.questions ?? []).filter((question) => question.state === "answered").length;
  return {
    text: CHAIN_LABEL.autoCasesNote,
    answers: countAnswersUsed(answered, cases.request.context),
    limitations: buildAcceptedLimitationViews(cases.analysis, computeStoryClosure(response, review, chain)),
  };
}

export interface CasesPreview {
  /** True when the request claims the story was closed by the human. */
  readonly closed: boolean;
  readonly answered: number;
  readonly unanswered: number;
  readonly notApplicable: number;
  /** Points the story leaves undecided: the cases may depend on them. */
  readonly openItems: number;
  readonly confirmedAssumptions: number;
  readonly incorrectAssumptions: number;
  readonly undecidedAssumptions: number;
}

/** What `buildCasesRequest` will send, in counts. `null` when the request is not a cases request. */
export function summarizeCasesRequest(request: ReviewRequest): CasesPreview | null {
  const input = request.casesInput;
  if (input === undefined) {
    return null;
  }
  const count = <T,>(items: readonly T[], test: (item: T) => boolean) => items.filter(test).length;
  return {
    closed: input.closed,
    answered: count(input.questions, (question) => question.state === "answered"),
    unanswered: count(input.questions, (question) => question.state === "unanswered"),
    notApplicable: count(input.questions, (question) => question.state === "not_applicable"),
    openItems: input.openItems.length,
    confirmedAssumptions: count(input.assumptions, (assumption) => assumption.decision === "confirmed"),
    incorrectAssumptions: count(input.assumptions, (assumption) => assumption.decision === "incorrect"),
    undecidedAssumptions: count(input.assumptions, (assumption) => assumption.decision === "undecided"),
  };
}

/**
 * True when the human approved, rejected, commented or edited a test case. Generating cases again
 * replaces them, and the new ones start pending, so this is what the UI warns about.
 */
export function hasCaseReviewWork(review: ReviewState): boolean {
  return Object.values(review.testCases).some(
    (item) => item.decision !== "pending" || item.comment.trim().length > 0 || item.edited !== null,
  );
}

// ---------------------------------------------------------------------------------------------
// Where the next action lives (CH-26)
// ---------------------------------------------------------------------------------------------

export type ResultView = "problems" | "questions" | "improved" | "test-cases" | "coverage";

/** The result view where the progress line's next action is done, or `null` when nothing is left. */
export function progressTarget(response: CompletedResponse, review: ReviewState, chain: ChainState): ResultView | null {
  const progress = buildProgressLine(response, review, chain);
  switch (progress.stage) {
    case "answer":
      return "questions";
    case "improve":
      return chain.improvement?.verification.status === "unverified" && isImprovementCurrent(response, chain, review)
        ? "improved"
        : "questions";
    case "resolve": {
      const first = computeStoryClosure(response, review, chain).missing[0];
      switch (first?.kind) {
        case "open_new_problems":
          return "improved";
        case "undecided_assumptions":
        case "pending_questions":
          return "questions";
        default:
          return "problems";
      }
    }
    case "close":
    case "cases":
      return "test-cases";
    case "done":
      return null;
  }
}
