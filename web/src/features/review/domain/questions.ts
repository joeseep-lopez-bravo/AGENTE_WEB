import type { CompletedResponse, SourceRef } from "@contract";

/** Longest answer, or assumption correction, the session accepts (W-31). */
export const ANSWER_MAX_LENGTH = 1000;

export type QuestionStatus = "pending" | "answered" | "not_applicable" | "discarded";

/**
 * Where an item comes from: the agent's list of questions (merged with the finding's own question
 * when they are the same), a finding's question the list does not have, or a blocker or major
 * finding that carries no question at all and is resolved through a free-text decision (CH-44).
 */
export type QuestionOrigin = "agent_list" | "finding_question" | "finding_without_question";

/**
 * One question for the person responsible for the story. It is the single source
 * of truth for a question that the contract states twice: as the `question` of a
 * finding and as an entry of the response's `questions` list. A blocker or major finding without a
 * question also yields one (`origin: "finding_without_question"`), so it can be answered or marked "No aplica".
 */
export interface QuestionItem {
  /**
   * Stable for the lifetime of a response. The agent's `Q-nnn` id when the
   * question is in the list; `Q-F-nnn` (derived from the finding id) when only a
   * finding carries it, or when the finding has no question.
   */
  readonly id: string;
  /** The question; for a problem without a question, the finding's full explanation. */
  readonly text: string;
  readonly sourceRef: SourceRef;
  /** The finding this question belongs to, so the UI can show it there too. */
  readonly findingId: string | null;
  /** True when the response's `questions` list contains it. */
  readonly listedByAgent: boolean;
  readonly origin: QuestionOrigin;
}

/** The user's answer to one question. Lives only in the session. */
export interface QuestionReview {
  readonly answer: string;
  /** Explicit mark. It wins over the answer text, which is kept so the mark can be undone. */
  readonly notApplicable: boolean;
  /**
   * Set together with the rejection of the problem the question comes from (CH-52): the question is discarded and leaves
   * the lists, the counters and the closure. The answer text is kept, so restoring brings everything back.
   */
  readonly discarded?: boolean;
}

export const PENDING_QUESTION: QuestionReview = { answer: "", notApplicable: false };

export function questionStatus(review: QuestionReview): QuestionStatus {
  if (review.discarded === true) {
    return "discarded";
  }
  if (review.notApplicable) {
    return "not_applicable";
  }
  return review.answer.trim().length > 0 ? "answered" : "pending";
}

export type AnswerValidation =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: "too_long";
      /** Characters over the limit. */
      readonly excess: number;
      /** Spanish, ready to show next to the field. */
      readonly message: string;
    };

/** Validates an answer or a correction against `ANSWER_MAX_LENGTH`. Characters are the string `length`. */
export function validateAnswer(text: string): AnswerValidation {
  if (text.length <= ANSWER_MAX_LENGTH) {
    return { ok: true };
  }
  const excess = text.length - ANSWER_MAX_LENGTH;
  return {
    ok: false,
    code: "too_long",
    excess,
    message: `El texto supera el máximo de ${ANSWER_MAX_LENGTH} caracteres por ${excess}.`,
  };
}

/** `unreviewed` is the default: the agent's assumptions are things to confirm (W-11, W-36). */
export type AssumptionState = "unreviewed" | "confirmed" | "incorrect";

export interface AssumptionReview {
  readonly state: AssumptionState;
  /** Optional. Only meaningful while the state is `incorrect`; kept otherwise so the mark can be undone. */
  readonly correction: string;
}

export const UNREVIEWED_ASSUMPTION: AssumptionReview = { state: "unreviewed", correction: "" };

export interface QuestionCounts {
  readonly pending: number;
  readonly answered: number;
  readonly notApplicable: number;
  /** Open for the person: pending, answered and "No aplica". A discarded question is not part of it (CH-52). */
  readonly total: number;
  readonly discarded: number;
}

export interface AssumptionCounts {
  readonly unreviewed: number;
  readonly confirmed: number;
  readonly incorrect: number;
  readonly total: number;
}

const STOP_WORDS = new Set([
  "what", "which", "when", "where", "there", "that", "this", "with", "have", "does", "should", "would",
  "about", "from", "into", "than", "then", "they", "them", "their", "will", "must",
  "cual", "cuales", "como", "cuando", "donde", "para", "existe", "esta", "estan", "este", "esto",
  "debe", "deben", "tiene", "tienen", "hay", "sobre", "entre", "desde", "pero", "porque", "puede",
]);

/** Lowercase, accent-free words of four letters or more, without question filler. */
function significantWords(text: string): Set<string> {
  const plain = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const words = plain.match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.filter((word) => word.length >= 4 && !STOP_WORDS.has(word)));
}

const MIN_SHARED_WORDS = 2;
const MIN_OVERLAP = 0.3;

/** Overlap coefficient of two questions' words, or 0 when they share too few to be the same question. */
function similarity(a: string, b: string): number {
  const first = significantWords(a);
  const second = significantWords(b);
  const smallest = Math.min(first.size, second.size);
  if (smallest === 0) {
    return 0;
  }
  let shared = 0;
  for (const word of first) {
    if (second.has(word)) {
      shared += 1;
    }
  }
  return shared >= MIN_SHARED_WORDS ? shared / smallest : 0;
}

function sameSource(a: SourceRef, b: SourceRef): boolean {
  return a.kind === b.kind && a.id === b.id;
}

function normalizedText(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

const cache = new WeakMap<CompletedResponse, readonly QuestionItem[]>();

/**
 * The questions of a completed response as one list (W-11). A finding's question
 * and a listed question of the same source are the same item when their text is
 * identical, or when their wording overlaps enough (the agent often shortens the
 * finding's question in the list). A merged item keeps the listed id, the
 * finding's own wording (the fuller one) and the link to the finding. Findings
 * whose question is not in the list become items of their own.
 *
 * Every blocker or major finding that has no question also becomes an item (CH-44), with the
 * finding's explanation as its text, so a problem that carries no question still has a way to be
 * resolved. A minor finding never does (CH-35).
 *
 * Order: the agent's list first, then the findings' own questions, then the problems without a
 * question, each in finding order. The result is memoized per response object.
 */
export function buildQuestionItems(response: CompletedResponse): readonly QuestionItem[] {
  const cached = cache.get(response);
  if (cached !== undefined) {
    return cached;
  }

  const linked = new Map<string, string>();
  const findings = response.findings.filter(
    (finding): finding is typeof finding & { question: string } => finding.question !== undefined,
  );
  const takenFindings = new Set<string>();

  const pair = (score: (listedText: string, findingText: string) => number, minimum: number) => {
    const candidates: { listedId: string; findingId: string; score: number; order: number }[] = [];
    response.questions.forEach((listed, listedIndex) => {
      findings.forEach((finding, findingIndex) => {
        if (!sameSource(listed.sourceRef, finding.sourceRef)) {
          return;
        }
        const value = score(listed.text, finding.question);
        if (value >= minimum) {
          candidates.push({
            listedId: listed.id,
            findingId: finding.id,
            score: value,
            order: listedIndex * findings.length + findingIndex,
          });
        }
      });
    });
    candidates.sort((a, b) => b.score - a.score || a.order - b.order);
    for (const candidate of candidates) {
      if (!linked.has(candidate.listedId) && !takenFindings.has(candidate.findingId)) {
        linked.set(candidate.listedId, candidate.findingId);
        takenFindings.add(candidate.findingId);
      }
    }
  };

  pair((listedText, findingText) => (normalizedText(listedText) === normalizedText(findingText) ? 2 : 0), 1);
  pair(similarity, MIN_OVERLAP);

  const findingById = new Map(findings.map((finding) => [finding.id, finding]));
  const items: QuestionItem[] = response.questions.map((listed) => {
    const findingId = linked.get(listed.id) ?? null;
    const finding = findingId === null ? undefined : findingById.get(findingId);
    return {
      id: listed.id,
      text: finding === undefined ? listed.text : finding.question,
      sourceRef: listed.sourceRef,
      findingId,
      listedByAgent: true,
      origin: "agent_list",
    };
  });
  for (const finding of findings) {
    if (!takenFindings.has(finding.id)) {
      items.push({
        id: `Q-${finding.id}`,
        text: finding.question,
        sourceRef: finding.sourceRef,
        findingId: finding.id,
        listedByAgent: false,
        origin: "finding_question",
      });
    }
  }
  // After every real question, so the contract ids of the questions the agent wrote never shift.
  for (const finding of response.findings) {
    if (finding.question === undefined && finding.severity !== "minor") {
      items.push({
        id: `Q-${finding.id}`,
        text: finding.explanation.trim(),
        sourceRef: finding.sourceRef,
        findingId: finding.id,
        listedByAgent: false,
        origin: "finding_without_question",
      });
    }
  }

  cache.set(response, items);
  return items;
}

/** The question that belongs to a finding, if the finding has one. */
export function findQuestionForFinding(
  items: readonly QuestionItem[],
  findingId: string,
): QuestionItem | undefined {
  return items.find((item) => item.findingId === findingId);
}

/**
 * Translates between the ids the interface uses for questions and the ids the contract requires
 * (`Q-nnn`). A question only a finding carries is `Q-F-nnn` here, which the contract rejects, so it
 * gets the next free `Q-nnn` when it travels to the agent. Questions the agent listed keep their id.
 */
export interface QuestionIdMap {
  /** The contract id of an interface question id; unknown ids come back unchanged. */
  toContract(itemId: string): string;
  /** The interface id of a contract question id; unknown ids come back unchanged. */
  toItem(contractId: string): string;
}

const idMapCache = new WeakMap<CompletedResponse, QuestionIdMap>();

export function buildQuestionIdMap(response: CompletedResponse): QuestionIdMap {
  const cached = idMapCache.get(response);
  if (cached !== undefined) {
    return cached;
  }
  const toContract = new Map<string, string>();
  const toItem = new Map<string, string>();
  let next =
    response.questions.reduce((highest, question) => Math.max(highest, Number(question.id.slice(2))), 0) + 1;
  for (const item of buildQuestionItems(response)) {
    let contractId = item.id;
    if (!item.listedByAgent) {
      contractId = `Q-${String(next).padStart(3, "0")}`;
      next += 1;
    }
    toContract.set(item.id, contractId);
    toItem.set(contractId, item.id);
  }
  const map: QuestionIdMap = {
    toContract: (itemId) => toContract.get(itemId) ?? itemId,
    toItem: (contractId) => toItem.get(contractId) ?? contractId,
  };
  idMapCache.set(response, map);
  return map;
}
