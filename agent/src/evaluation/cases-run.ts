import {
  ReviewRequestSchema,
  type CompletedResponse,
  type ReviewRequest,
  type ReviewResponse,
} from "../contract/index.js";
import { NEUTRAL_ANSWERS } from "./converge.js";
import { summarizeRun, type RunSummary } from "./summarize.js";

/**
 * `npm run evaluate -- --mode cases` (K-13): for each story, an analysis, then the cases of the story as if a person had
 * closed it. The closure is neutral, like the one of `npm run converge`: every question the analysis asked gets the same
 * fixed answer, every assumption is confirmed, nothing stays open. The cases response is what `npm run score` scores
 * against the golden keys; the analysis response is kept next to it because the key also grades the review (defects,
 * blockers, verdict).
 */

/** The cases request of a story whose analysis is done and whose closure is neutral and complete. `gherkin` asks for Gherkin cases. */
export function buildClosedCasesRequest(story: ReviewRequest, analysis: CompletedResponse, options: { readonly gherkin?: boolean } = {}): ReviewRequest {
  const { mode: _mode, casesInput: _casesInput, round: _round, askedQuestions: _asked, gherkin: _gherkin, ...plain } = story;
  const answer = NEUTRAL_ANSWERS[story.language];
  return ReviewRequestSchema.parse({
    ...plain,
    mode: "cases",
    ...(options.gherkin === true ? { gherkin: true } : {}),
    casesInput: {
      closed: true,
      questions: analysis.questions.map((question) => ({ id: question.id, text: question.text, state: "answered", answer })),
      findings: analysis.findings,
      assumptions: analysis.assumptions.map((assumption) => ({ ...assumption, decision: "confirmed" })),
      openItems: [],
    },
  });
}

export type CasesEvaluationStep = (request: ReviewRequest) => Promise<ReviewResponse>;

export interface CasesEvaluationRun {
  /** What `npm run score` reads: the cases response, or the analysis response when the analysis did not complete. */
  readonly response: ReviewResponse;
  /** The analysis response, kept so the score can grade the review too. */
  readonly analysis: ReviewResponse;
  readonly summary: RunSummary;
}

/**
 * Runs the two steps of one evaluation job. `review` is the function that calls the agent (so the harness can pass the
 * tag and the pipeline it wants, and a test can pass a fake). Never throws.
 */
export async function runCasesEvaluation(
  example: string,
  story: ReviewRequest,
  review: CasesEvaluationStep,
  options: { readonly gherkin?: boolean } = {},
): Promise<CasesEvaluationRun> {
  const startedAt = Date.now();
  const { mode: _mode, casesInput: _casesInput, gherkin: _gherkin, ...plain } = story;
  const analysis = await review({ ...plain, mode: "analysis" });
  if (analysis.status !== "completed") {
    return { response: analysis, analysis, summary: summarizeRun(example, analysis, Date.now() - startedAt) };
  }
  const cases = await review(buildClosedCasesRequest(story, analysis, options));
  const summary = summarizeRun(example, cases, Date.now() - startedAt);
  // The cost of the evaluation of one story is both steps, not only the last one.
  const analysisTokens = analysis.meta.usage?.totalTokens;
  const casesTokens = cases.status === "completed" ? cases.meta.usage?.totalTokens : undefined;
  const totalTokens = analysisTokens === undefined && casesTokens === undefined ? undefined : (analysisTokens ?? 0) + (casesTokens ?? 0);
  return {
    response: cases,
    analysis,
    summary: summary.status === "completed" ? { ...summary, totalTokens } : summary,
  };
}
