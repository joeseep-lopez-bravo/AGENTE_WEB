import type { CompletedResponse, ReviewRequest, SourceRef } from "@contract";
import { CLARIFIED_CONTEXT_LIMIT, draftToRequest, requestToDraft } from "./input";
import { formatSourceRef } from "./labels";
import { buildQuestionItems } from "./questions";
import { getAssumptionReview, getQuestionReview, getQuestionStatus, type ReviewState } from "./reviewState";

/** Collapses every whitespace run, so a value can never open a new line of the message. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------------------------------------
// W-32: message with the pending questions
// ---------------------------------------------------------------------------------------------

export type PendingQuestionsMessage =
  | {
      readonly ok: true;
      /** Plain text, ready to paste into an email or Teams. Always Spanish. */
      readonly text: string;
      /** Number of questions in the message. */
      readonly count: number;
    }
  | {
      readonly ok: false;
      readonly reason: "no_pending";
      /** Spanish. The UI uses `ok: false` to disable the action. */
      readonly message: string;
    };

/**
 * The message to send to the person responsible for the story (W-32, AC-W14): the
 * title and the numbered pending questions, each with its source. Answered and
 * "No aplica" questions are left out. The text is plain: titles and questions are
 * collapsed to one line each so they cannot alter the numbering.
 */
export function buildPendingQuestionsMessage(
  request: ReviewRequest,
  response: CompletedResponse,
  review: ReviewState,
): PendingQuestionsMessage {
  const pending = buildQuestionItems(response).filter(
    (item) => getQuestionStatus(review, item.id) === "pending",
  );
  if (pending.length === 0) {
    return { ok: false, reason: "no_pending", message: "No hay preguntas pendientes que copiar." };
  }
  const intro =
    pending.length === 1
      ? `Hola, al revisar la historia "${oneLine(request.title)}" surgió 1 pregunta pendiente:`
      : `Hola, al revisar la historia "${oneLine(request.title)}" surgieron ${pending.length} preguntas pendientes:`;
  const lines = [intro, ""];
  pending.forEach((item, index) => {
    const label = item.origin === "finding_without_question" ? `Problema sin pregunta ${item.findingId ?? item.id}: ` : "";
    lines.push(`${index + 1}. ${label}${oneLine(item.text)}`, `   Fuente: ${formatSourceRef(item.sourceRef)}`, "");
  });
  lines.push("Quedo atento a tu respuesta. Gracias.");
  return { ok: true, text: lines.join("\n"), count: pending.length };
}

// ---------------------------------------------------------------------------------------------
// W-33, W-36: request for the next round
// ---------------------------------------------------------------------------------------------

export type ClarifiedRequestResult =
  | {
      readonly ok: true;
      /** Same title, story and criteria; the context ends with the clarifications block. */
      readonly request: ReviewRequest;
      /** The text appended to the context: show it as the preview before sending (W-33). */
      readonly clarificationsBlock: string;
      readonly answeredCount: number;
      /** Assumptions marked Confirmed or Incorrect that went into the block. */
      readonly assumptionCount: number;
    }
  | {
      readonly ok: false;
      readonly reason: "no_answers";
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly reason: "context_too_long";
      /** Characters to remove from the answers so the context fits. */
      readonly excess: number;
      readonly message: string;
    }
  | {
      /** Should not happen: the request came from a validated draft. Kept so a failure is never silent. */
      readonly ok: false;
      readonly reason: "request_invalid";
      readonly message: string;
    };

const FORBIDDEN_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;

/**
 * Text written by a person or by the agent, made safe to place in the block: control and
 * direction-override characters are removed and every line is trimmed. Lines after the
 * first are indented by four spaces, which no generated line uses, so the text cannot
 * start a heading, an item or a fake answer of its own.
 */
function blockText(text: string): string {
  const lines = text
    .replace(FORBIDDEN_CHARACTERS, "")
    .split(/\r\n|\r|\n|\u2028|\u2029|\u0085/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.join("\n    ");
}

interface BlockVocabulary {
  readonly heading: string;
  readonly answers: string;
  readonly question: string;
  readonly answer: string;
  readonly assumptions: string;
  readonly confirmed: string;
  readonly incorrect: string;
  readonly correction: string;
  readonly noCorrection: string;
  readonly story: string;
  readonly context: string;
  readonly criterion: string;
}

const VOCABULARY: Readonly<Record<ReviewRequest["language"], BlockVocabulary>> = {
  es: {
    heading: "Aclaraciones de la persona responsable de la historia:",
    answers: "Preguntas respondidas",
    question: "Pregunta",
    answer: "Respuesta",
    assumptions: "Supuestos revisados",
    confirmed: "Confirmado",
    incorrect: "Incorrecto",
    correction: "Corrección",
    noCorrection: "(no se indicó)",
    story: "Historia",
    context: "Contexto",
    criterion: "Criterio de aceptación",
  },
  en: {
    heading: "Clarifications from the person responsible for the story:",
    answers: "Answered questions",
    question: "Question",
    answer: "Answer",
    assumptions: "Reviewed assumptions",
    confirmed: "Confirmed",
    incorrect: "Incorrect",
    correction: "Correction",
    noCorrection: "(none given)",
    story: "Story",
    context: "Context",
    criterion: "Acceptance criterion",
  },
};

/**
 * How many answered questions the clarification blocks of a context carry (CH-47): the answers of the
 * earlier rounds, which travel as text in the context. Only the structure `buildClarifiedRequest` writes
 * counts, in either language: the heading, the answers section and, in it, a question line followed by its
 * answer line. Text typed by a person cannot forge an entry, because `blockText` indents every continuation line.
 */
export function countEarlierAnswers(context: string | undefined): number {
  if (context === undefined) {
    return 0;
  }
  const vocabularies = Object.values(VOCABULARY);
  let count = 0;
  let section: "outside" | "heading" | "answers" = "outside";
  let questionOpen = false;
  for (const line of context.split(/\r\n|\r|\n/)) {
    if (section === "heading") {
      if (line.trim().length === 0) {
        continue;
      }
      section = vocabularies.some((words) => line === words.answers) ? "answers" : "outside";
      questionOpen = false;
      if (section === "answers") {
        continue;
      }
    } else if (section === "answers") {
      if (vocabularies.some((words) => line.startsWith(`- ${words.question} (`))) {
        questionOpen = true;
        continue;
      }
      if (questionOpen && vocabularies.some((words) => line.startsWith(`  ${words.answer}:`))) {
        count += 1;
        questionOpen = false;
        continue;
      }
      if (line.startsWith("    ")) {
        continue;
      }
      section = "outside";
    }
    if (vocabularies.some((words) => line === words.heading)) {
      section = "heading";
    }
  }
  return count;
}

export interface AnswersUsed {
  /** Answers of the current round: questions answered in the review state. */
  readonly current: number;
  /** Answers of earlier rounds, found in the clarification blocks of the context. */
  readonly earlier: number;
  readonly total: number;
}

/** The answers that go into the cases (CH-47): the current round's plus those of earlier rounds. */
export function countAnswersUsed(currentRoundAnswers: number, context: string | undefined): AnswersUsed {
  const earlier = countEarlierAnswers(context);
  return { current: currentRoundAnswers, earlier, total: currentRoundAnswers + earlier };
}

function sourceLabel(ref: SourceRef, words: BlockVocabulary): string {
  switch (ref.kind) {
    case "story":
      return words.story;
    case "context":
      return words.context;
    case "acceptance_criterion":
      return ref.id ?? words.criterion;
  }
}

function characters(count: number): string {
  return count === 1 ? "1 carácter" : `${count} caracteres`;
}

/**
 * The request for the next round (W-33, W-36, AC-W15, AC-W16): same title, story and
 * criteria, with the context extended by a clarifications block.
 *
 * - The block lists each answered question with its answer, then the assumptions the
 *   user marked Confirmed or Incorrect (with the correction when there is one).
 *   Questions marked "No aplica" and unreviewed assumptions are left out.
 * - At least one answered question is required. Assumption marks alone do not count.
 * - Headings follow the request language.
 * - The request goes through `draftToRequest`, the same validation as a submit, so the
 *   context limit is enforced there. When it is exceeded the result says by how many
 *   characters.
 */
export function buildClarifiedRequest(
  request: ReviewRequest,
  response: CompletedResponse,
  review: ReviewState,
): ClarifiedRequestResult {
  const words = VOCABULARY[request.language];
  const answered = buildQuestionItems(response).filter(
    (item) => getQuestionStatus(review, item.id) === "answered",
  );
  if (answered.length === 0) {
    return {
      ok: false,
      reason: "no_answers",
      message:
        "Para revisar de nuevo, responda al menos una pregunta. Marcar supuestos o preguntas como «No aplica» no es suficiente.",
    };
  }

  const lines = [words.heading, "", words.answers];
  for (const item of answered) {
    lines.push(
      `- ${words.question} (${sourceLabel(item.sourceRef, words)}): ${oneLine(item.text)}`,
      `  ${words.answer}: ${blockText(getQuestionReview(review, item.id).answer)}`,
    );
  }

  const assumptionLines: string[] = [];
  let assumptionCount = 0;
  for (const assumption of response.assumptions) {
    const item = getAssumptionReview(review, assumption.id);
    if (item.state === "unreviewed") {
      continue;
    }
    assumptionCount += 1;
    const label = item.state === "confirmed" ? words.confirmed : words.incorrect;
    assumptionLines.push(`- ${label} (${sourceLabel(assumption.sourceRef, words)}): ${oneLine(assumption.statement)}`);
    if (item.state === "incorrect") {
      const correction = blockText(item.correction);
      assumptionLines.push(`  ${words.correction}: ${correction.length > 0 ? correction : words.noCorrection}`);
    }
  }
  if (assumptionLines.length > 0) {
    lines.push("", words.assumptions, ...assumptionLines);
  }

  const clarificationsBlock = lines.join("\n");
  const original = request.context ?? "";
  const context = (original.length > 0 ? `${original}\n\n${clarificationsBlock}` : clarificationsBlock).trim();

  const validated = draftToRequest({ ...requestToDraft(request), context }, { contextLimit: CLARIFIED_CONTEXT_LIMIT });
  if (!validated.ok) {
    if (validated.errors.some((error) => error.field.kind === "context")) {
      const excess = context.length - CLARIFIED_CONTEXT_LIMIT;
      return {
        ok: false,
        reason: "context_too_long",
        excess,
        message: `Las aclaraciones no caben en la solicitud, que admite como máximo ${CLARIFIED_CONTEXT_LIMIT} caracteres de contexto. Quite al menos ${characters(excess)}, por ejemplo acortando alguna respuesta.`,
      };
    }
    return {
      ok: false,
      reason: "request_invalid",
      message: validated.errors[0]?.message ?? "La solicitud no es válida.",
    };
  }

  return {
    ok: true,
    request: validated.request,
    clarificationsBlock,
    answeredCount: answered.length,
    assumptionCount,
  };
}
