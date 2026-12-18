import { MAX_ASKED_QUESTIONS, MAX_ASKED_QUESTION_LENGTH, type CompletedResponse, type ReviewRequest } from "@contract";
import { buildQuestionItems } from "./questions";
import { buildTraceability, type Traceability } from "./traceability";

/** The four numbers of the result header (W-09), also kept to compare rounds (W-35). */
export interface RoundCounts {
  /** Findings. */
  readonly problems: number;
  /** Distinct questions: a finding's question and the same one in the list count once. */
  readonly questions: number;
  readonly testCases: number;
  /** Criteria (or the story, when there are none) with no test case. */
  readonly criteriaWithoutTest: number;
}

/** Pass a traceability you already built to avoid computing it twice. */
export function summarizeCounts(
  request: ReviewRequest,
  response: CompletedResponse,
  traceability: Traceability = buildTraceability(request, response),
): RoundCounts {
  return {
    problems: response.findings.length,
    questions: buildQuestionItems(response).length,
    testCases: response.testCases.length,
    criteriaWithoutTest: traceability.flaggedCount,
  };
}

export interface CountChange {
  readonly previous: number;
  readonly current: number;
  /** `current - previous`: negative means fewer than in the previous round. */
  readonly delta: number;
}

export interface RoundComparison {
  readonly problems: CountChange;
  readonly questions: CountChange;
  readonly testCases: CountChange;
  readonly criteriaWithoutTest: CountChange;
  /** True when at least one count differs. */
  readonly changed: boolean;
}

function change(previous: number, current: number): CountChange {
  return { previous, current, delta: current - previous };
}

/** How the counts moved from the previous round to this one (W-35). */
export function compareRounds(previous: RoundCounts, current: RoundCounts): RoundComparison {
  const problems = change(previous.problems, current.problems);
  const questions = change(previous.questions, current.questions);
  const testCases = change(previous.testCases, current.testCases);
  const criteriaWithoutTest = change(previous.criteriaWithoutTest, current.criteriaWithoutTest);
  return {
    problems,
    questions,
    testCases,
    criteriaWithoutTest,
    changed: [problems, questions, testCases, criteriaWithoutTest].some((item) => item.delta !== 0),
  };
}

// ---------------------------------------------------------------------------------------------
// CH-36: what a round tells the agent about the rounds before it
// ---------------------------------------------------------------------------------------------

function normalizedQuestion(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/** At most `MAX_ASKED_QUESTION_LENGTH` characters, without leaving half a surrogate pair at the end. */
function truncateQuestion(text: string): string {
  const cut = text.slice(0, MAX_ASKED_QUESTION_LENGTH);
  const last = cut.charCodeAt(cut.length - 1);
  return (last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut).trim();
}

/**
 * Every question asked so far: the ones of earlier rounds (`previous`, oldest first) plus the ones of
 * `analysis`, both the response's list and the findings' own. Two texts are one question only when they
 * are equal once spaces and case are normalized; the same question worded differently in the list and in a
 * finding is kept twice, because the agent compares by wording. The result has no empty text, each text is
 * cut to `MAX_ASKED_QUESTION_LENGTH` characters, and when it exceeds `MAX_ASKED_QUESTIONS` the most recent
 * ones are kept.
 */
export function collectAskedQuestions(previous: readonly string[], analysis: CompletedResponse): string[] {
  const seen = new Set<string>();
  const asked: string[] = [];
  const add = (text: string) => {
    const key = normalizedQuestion(text);
    if (key.length === 0 || seen.has(key)) {
      return;
    }
    seen.add(key);
    asked.push(truncateQuestion(text));
  };
  previous.forEach(add);
  analysis.questions.forEach((question) => add(question.text));
  analysis.findings.forEach((finding) => {
    if (finding.question !== undefined) {
      add(finding.question);
    }
  });
  return asked.slice(-MAX_ASKED_QUESTIONS);
}

/** The request of a round after the first: it carries the round number and the questions already asked. */
export function withRoundContext(request: ReviewRequest, round: number, askedQuestions: readonly string[]): ReviewRequest {
  const { askedQuestions: _previous, ...rest } = request;
  return { ...rest, round, ...(askedQuestions.length === 0 ? {} : { askedQuestions: [...askedQuestions] }) };
}

// ---------------------------------------------------------------------------------------------
// CH-38: a new round is never blocked, but it is not the encouraged way forward
// ---------------------------------------------------------------------------------------------

/** From the round it would start, "Revisar de nuevo" warns that rounds keep finding things. */
export const WARN_FROM_ROUND = 3;
/** From the round it would start, the warning also says how many rounds already passed. */
export const COUNT_ROUNDS_FROM_ROUND = 4;

/** The label of the secondary action of the Questions tab; `nextRound` is the round it would start. */
export function reviewAgainLabel(nextRound: number): string {
  return `Revisar de nuevo (ronda ${nextRound})`;
}

export interface ConvergenceWarning {
  /** Plain words: new rounds can bring new observations, and what to do instead. */
  readonly advice: string;
  /** "Ya van N rondas." from the fourth round, else null. */
  readonly roundsPassed: string | null;
}

/** The warning of the re-review dialog, or `null` before the third round. It informs; it never blocks. */
export function describeConvergenceWarning(nextRound: number): ConvergenceWarning | null {
  if (nextRound < WARN_FROM_ROUND) {
    return null;
  }
  return {
    advice:
      "Cada ronda nueva puede traer observaciones nuevas. Si ya respondió lo importante, proponga la historia mejorada o cierre la historia.",
    roundsPassed: nextRound >= COUNT_ROUNDS_FROM_ROUND ? `Ya van ${nextRound - 1} rondas.` : null,
  };
}
