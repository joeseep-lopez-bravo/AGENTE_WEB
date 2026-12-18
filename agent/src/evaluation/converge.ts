import {
  CLARIFICATIONS_HEADINGS,
  MAX_ASKED_QUESTIONS,
  MAX_ASKED_QUESTION_LENGTH,
  areQuestionsSimilar,
  findRepeatedQuestion,
  type CompletedResponse,
  type Question,
  type ReviewRequest,
  type ReviewResponse,
  type SourceRef,
} from "../contract/index.js";

/** Stories that usually produce questions: ambiguous, contradictory or with missing rules. */
export const CONVERGE_DEFAULT_STORIES = [
  "login-ambiguous",
  "sms-notification",
  "discount-rules",
  "file-upload",
  "seat-booking",
] as const;

export const CONVERGE_DEFAULT_MAX_ROUNDS = 5;

/** AC-C17: the target is a round with nothing open in this many rounds or fewer. */
export const CONVERGENCE_TARGET_ROUNDS = 3;

/** The context ceiling of the web application once answers are appended (CLARIFIED_CONTEXT_LIMIT). */
const CONTEXT_LIMIT = 50_000;

/** The fixed neutral answer to every question: it settles the question without adding a new rule. */
export const NEUTRAL_ANSWERS = {
  es: "Respuesta de prueba: se acepta la interpretación más simple y conservadora.",
  en: "Test answer: the simplest and most conservative interpretation is accepted.",
} as const;

// The vocabulary below mirrors the web format (web/src/features/review/domain/clarifications.ts, VOCABULARY and
// buildClarifiedRequest). A round measured here must read like a round started from the web application.
const WORDS = {
  es: { answers: "Preguntas respondidas", question: "Pregunta", answer: "Respuesta", story: "Historia", context: "Contexto", criterion: "Criterio de aceptación" },
  en: { answers: "Answered questions", question: "Question", answer: "Answer", story: "Story", context: "Context", criterion: "Acceptance criterion" },
} as const;

/** Collapses every whitespace run, so a value can never open a new line of the block. */
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

function sourceLabel(ref: SourceRef, language: ReviewRequest["language"]): string {
  const words = WORDS[language];
  switch (ref.kind) {
    case "story":
      return words.story;
    case "context":
      return words.context;
    case "acceptance_criterion":
      return ref.id ?? words.criterion;
  }
}

/** The block the web appends to the context when the person answered the questions of a round. */
export function buildClarificationsBlock(
  language: ReviewRequest["language"],
  questions: ReadonlyArray<Pick<Question, "text" | "sourceRef">>,
): string {
  const words = WORDS[language];
  const lines: string[] = [CLARIFICATIONS_HEADINGS[language], "", words.answers];
  for (const question of questions) {
    lines.push(
      `- ${words.question} (${sourceLabel(question.sourceRef, language)}): ${oneLine(question.text)}`,
      `  ${words.answer}: ${NEUTRAL_ANSWERS[language]}`,
    );
  }
  return lines.join("\n");
}

export type Severity = "blocker" | "major" | "minor";

/** One point the person would have to settle: a question, or a blocker or major finding that asks none. */
export interface OpenItem {
  /** `question`: a real question the agent asked. `finding`: a blocker or major finding without one (CH-44). */
  kind: "question" | "finding";
  text: string;
  sourceRef: SourceRef;
}

export interface ConvergeRound {
  round: number;
  status: ReviewResponse["status"];
  /** The error code of a failed round or the reason of a blocked one. */
  errorCode?: string;
  findingsBySeverity: Record<Severity, number>;
  /** Distinct questions the round asked, in the list and inside the findings. */
  questions: number;
  /** Blocker or major findings that carry no question: the web shows them as "Problema sin pregunta". */
  withoutQuestion: number;
  /** Questions that repeat one already asked in an earlier round (CH-34 similarity). */
  repeatedQuestions: number;
  /** True when no question and no blocking finding is left: the story could be closed. */
  nothingOpen: boolean;
  /** The real questions only: they are what `askedQuestions` carries. */
  questionTexts: string[];
  openItems: OpenItem[];
  request: ReviewRequest;
  response: ReviewResponse;
}

export type ConvergeStopReason =
  | "nothing_open"
  | "max_rounds"
  | "failed"
  | "blocked"
  | "cancelled"
  | "context_limit";

export interface ConvergeStoryResult {
  story: string;
  language: ReviewRequest["language"];
  rounds: ConvergeRound[];
  stopReason: ConvergeStopReason;
  /** The first round with nothing open; undefined when the story never converged. */
  convergedAtRound: number | undefined;
}

export type ConvergeReview = (request: ReviewRequest) => Promise<ReviewResponse>;

export interface ConvergeOptions {
  /** Golden or example id, for reporting. */
  story: string;
  /** The story as written: round 1 is an analysis of it. */
  request: ReviewRequest;
  maxRounds: number;
  review: ConvergeReview;
  signal?: AbortSignal;
  onRound?: (round: ConvergeRound) => void;
}

const normalizeText = (text: string) => oneLine(text).toLowerCase();

/**
 * What the person would have to answer in a completed round, the way the web lists it. A model may put its
 * questions in the `questions` list, inside the findings, or both: a question counts once (the same wording up to
 * case and punctuation, by the agent's own similarity check). A blocker or major finding that asks nothing is still
 * open, because it blocks closure (CH-35, CH-44).
 */
export function collectOpenItems(response: CompletedResponse): OpenItem[] {
  const items: OpenItem[] = [];
  const addQuestion = (text: string, sourceRef: SourceRef) => {
    if (items.some((item) => item.kind === "question" && (normalizeText(item.text) === normalizeText(text) || areQuestionsSimilar(item.text, text)))) return;
    items.push({ kind: "question", text, sourceRef });
  };
  for (const question of response.questions) addQuestion(question.text, question.sourceRef);
  for (const finding of response.findings) {
    if (finding.question !== undefined) addQuestion(finding.question, finding.sourceRef);
  }
  for (const finding of response.findings) {
    if (finding.question === undefined && finding.severity !== "minor") {
      items.push({ kind: "finding", text: finding.explanation, sourceRef: finding.sourceRef });
    }
  }
  return items;
}

function describeRound(round: number, request: ReviewRequest, response: ReviewResponse, asked: readonly string[]): ConvergeRound {
  const base = { round, request, response };
  if (response.status !== "completed") {
    return {
      ...base,
      status: response.status,
      errorCode: response.status === "failed" ? response.error.code : response.reason,
      findingsBySeverity: { blocker: 0, major: 0, minor: 0 },
      questions: 0,
      withoutQuestion: 0,
      repeatedQuestions: 0,
      nothingOpen: false,
      questionTexts: [],
      openItems: [],
    };
  }
  const findingsBySeverity: Record<Severity, number> = { blocker: 0, major: 0, minor: 0 };
  for (const finding of response.findings) findingsBySeverity[finding.severity] += 1;
  const openItems = collectOpenItems(response);
  const questionTexts = openItems.filter((item) => item.kind === "question").map((item) => item.text);
  return {
    ...base,
    status: "completed",
    findingsBySeverity,
    questions: questionTexts.length,
    withoutQuestion: openItems.length - questionTexts.length,
    repeatedQuestions: questionTexts.filter((text) => findRepeatedQuestion(text, asked) !== undefined).length,
    nothingOpen: openItems.length === 0,
    questionTexts,
    openItems,
  };
}

/**
 * Runs the review rounds of one story the way the web application does, with a fixed neutral answer to every
 * open point (questions and blocking findings that ask none), until a round leaves nothing open or `maxRounds` is
 * reached (CH-39). Pure apart from the injected `review`: the real ICA call lives in the CLI. Never throws on a
 * failed or blocked round; it stops and says why.
 */
export async function convergeStory(options: ConvergeOptions): Promise<ConvergeStoryResult> {
  const { story, request: original, maxRounds, review, signal, onRound } = options;
  const rounds: ConvergeRound[] = [];
  let context = original.context;
  let asked: string[] = [];

  const finish = (stopReason: ConvergeStopReason): ConvergeStoryResult => ({
    story,
    language: original.language,
    rounds,
    stopReason,
    convergedAtRound: rounds.find((round) => round.nothingOpen)?.round,
  });

  for (let number = 1; number <= maxRounds; number += 1) {
    if (signal?.aborted) return finish("cancelled");

    const request: ReviewRequest = {
      ...original,
      mode: "analysis",
      round: number,
      ...(context === undefined ? {} : { context }),
      ...(asked.length === 0 ? {} : { askedQuestions: asked }),
    };
    const response = await review(request);
    const round = describeRound(number, request, response, asked);
    rounds.push(round);
    onRound?.(round);

    if (round.status === "failed" || round.status === "blocked") return finish(round.status);
    if (round.nothingOpen) return finish("nothing_open");
    if (number === maxRounds) return finish("max_rounds");

    const block = buildClarificationsBlock(original.language, round.openItems);
    const nextContext = context === undefined || context.length === 0 ? block : `${context}\n\n${block}`;
    if (nextContext.length > CONTEXT_LIMIT) return finish("context_limit");
    context = nextContext.trim();
    asked = [...asked, ...round.questionTexts.map((text) => text.slice(0, MAX_ASKED_QUESTION_LENGTH))].slice(-MAX_ASKED_QUESTIONS);
  }
  return finish("max_rounds");
}

export interface ConvergenceSummary {
  total: number;
  maxRounds: number;
  /** Stories whose first round with nothing open came within `CONVERGENCE_TARGET_ROUNDS` rounds. */
  withinThreeRounds: string[];
  /** Stories whose first round with nothing open came within `maxRounds` (includes the previous group). */
  withinMaxRounds: string[];
  /** Stories that never reached a round with nothing open, failed rounds included. */
  never: string[];
  withinThreeRoundsRate: number;
}

export function summarizeConvergence(results: readonly ConvergeStoryResult[], maxRounds: number): ConvergenceSummary {
  const within = (limit: number) =>
    results.filter((result) => result.convergedAtRound !== undefined && result.convergedAtRound <= limit).map((result) => result.story);
  const withinThreeRounds = within(CONVERGENCE_TARGET_ROUNDS);
  return {
    total: results.length,
    maxRounds,
    withinThreeRounds,
    withinMaxRounds: within(maxRounds),
    never: results.filter((result) => result.convergedAtRound === undefined).map((result) => result.story),
    withinThreeRoundsRate: results.length === 0 ? 0 : withinThreeRounds.length / results.length,
  };
}

export interface ConvergeTableRow {
  story: string;
  round: number;
  status: string;
  blocker: number;
  major: number;
  minor: number;
  questions: number;
  /** Blocker or major findings that ask no question. */
  noQuestion: number;
  repeated: number;
  nothingOpen: "yes" | "no";
}

/** One row per story and round, ready for `console.table`. */
export function convergeTableRows(results: readonly ConvergeStoryResult[]): ConvergeTableRow[] {
  return results.flatMap((result) =>
    result.rounds.map((round) => ({
      story: result.story,
      round: round.round,
      status: round.errorCode === undefined ? round.status : `${round.status}:${round.errorCode}`,
      ...round.findingsBySeverity,
      questions: round.questions,
      noQuestion: round.withoutQuestion,
      repeated: round.repeatedQuestions,
      nothingOpen: round.nothingOpen ? ("yes" as const) : ("no" as const),
    })),
  );
}
