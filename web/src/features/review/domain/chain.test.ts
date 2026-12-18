import { describe, expect, it } from "vitest";
import { CasesInputSchema, ImproveRequestSchema, ReviewRequestSchema, VerifyRequestSchema } from "@contract";
import { makeAnalysis, makeCompleted, makeImproved, makeRequest, makeTestCase } from "../../../test/builders";
import {
  EMPTY_CHAIN,
  analysisOf,
  buildAssumptionDecisions,
  buildCasesRequest,
  buildImproveRequest,
  buildImprovedStoryRequest,
  buildOpenItems,
  buildQuestionAnswers,
  buildVerifyRequest,
  hasCases,
  identifyNewProblems,
  improvementBasis,
  isImprovementCurrent,
  mergeCases,
  questionStateOfFinding,
  resolveDependency,
  reviewWithCases,
  type ChainState,
} from "./chain";
import { buildQuestionIdMap } from "./questions";
import { applyReviewAction, createReviewState, type ReviewAction, type ReviewState } from "./reviewState";

const request = makeRequest({ context: "Retail checkout." });
/** F-004 asks a question that the agent's list does not carry, so the interface calls it `Q-F-004`. */
const unlisted = {
  id: "F-004",
  severity: "major" as const,
  category: "ambiguity" as const,
  sourceRef: { kind: "story" as const },
  quote: "discounts applied at checkout",
  explanation: "Which payment methods?",
  question: "Which payment methods can use a discount?",
};
const response = makeAnalysis({ findings: [...makeCompleted().findings, unlisted] });

function act(review: ReviewState, ...actions: ReviewAction[]): ReviewState {
  return actions.reduce((state, action) => applyReviewAction(state, response, action), review);
}

const answerQ1: ReviewAction = { type: "set_answer", id: "Q-001", answer: "No minimum." };
const fresh = () => createReviewState(response);

describe("question state of a finding (CH-06)", () => {
  it("follows the question the Questions view links to the finding", () => {
    expect(questionStateOfFinding(response, fresh(), "F-001")).toBe("unanswered");
    expect(questionStateOfFinding(response, act(fresh(), answerQ1), "F-001")).toBe("answered");
    const notApplicable: ReviewAction = { type: "set_question_not_applicable", id: "Q-001", notApplicable: true };
    expect(questionStateOfFinding(response, act(fresh(), notApplicable), "F-001")).toBe("not_applicable");
  });

  it("is none for a finding that carries no question", () => {
    expect(questionStateOfFinding(response, fresh(), "F-002")).toBe("none");
  });

  it("reaches a question only the finding carries", () => {
    const answer: ReviewAction = { type: "set_answer", id: "Q-F-004", answer: "Cards only." };
    expect(questionStateOfFinding(response, act(fresh(), answer), "F-004")).toBe("answered");
  });
});

describe("ids that travel to the agent", () => {
  it("gives a question only a finding carries the next free contract id and maps it back", () => {
    const ids = buildQuestionIdMap(response);
    expect(ids.toContract("Q-001")).toBe("Q-001");
    expect(ids.toContract("Q-F-004")).toBe("Q-002");
    expect(ids.toItem("Q-002")).toBe("Q-F-004");
  });

  it("sends every question with its state and every assumption with its decision", () => {
    const review = act(
      fresh(),
      answerQ1,
      { type: "set_question_not_applicable", id: "Q-F-004", notApplicable: true },
      { type: "set_assumption_state", id: "A-001", state: "incorrect" },
      { type: "set_assumption_correction", id: "A-001", correction: "  Round down. " },
    );
    expect(buildQuestionAnswers(response, review)).toEqual([
      { id: "Q-001", text: "Is there a minimum order?", state: "answered", answer: "No minimum." },
      { id: "Q-002", text: unlisted.question, state: "not_applicable" },
      { id: "Q-003", text: "Conflicts with the story.", state: "unanswered" },
    ]);
    expect(buildAssumptionDecisions(response, review)).toEqual([
      { id: "A-001", statement: "Discounts are rounded to cents.", sourceRef: { kind: "story" }, decision: "incorrect", comment: "Round down." },
    ]);
    expect(buildAssumptionDecisions(response, fresh())[0]?.decision).toBe("undecided");
  });
});

describe("improvement and verification requests (CH-11, CH-05)", () => {
  it("refuses to improve while no question is answered, even if some are marked No aplica", () => {
    const review = act(fresh(), { type: "set_question_not_applicable", id: "Q-001", notApplicable: true });
    expect(buildImproveRequest(request, response, review)).toMatchObject({ ok: false, reason: "no_answers" });
  });

  it("builds a request the contract accepts, without the review mode", () => {
    const built = buildImproveRequest({ ...request, mode: "analysis" }, response, act(fresh(), answerQ1));
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(ImproveRequestSchema.safeParse(built.request).success).toBe(true);
    expect(built.request.original).toEqual(request);
    expect(built.request.findings).toHaveLength(4);
    expect(built.request.questions.map((question) => question.id)).toEqual(["Q-001", "Q-002", "Q-003"]);
  });

  it("pairs each original finding with the state of its question, none for a minor finding without one", () => {
    const review = act(fresh(), answerQ1);
    const built = buildVerifyRequest(request, response, review, makeImproved());
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(VerifyRequestSchema.safeParse(built.request).success).toBe(true);
    expect(built.request.findings.map((item) => [item.finding.id, item.questionState])).toEqual([
      ["F-001", "answered"],
      ["F-002", "none"],
      ["F-003", "unanswered"],
      ["F-004", "unanswered"],
    ]);
    expect(built.request.improved.story).toContain("no minimum order");
  });
});

function improvedChain(review: ReviewState): ChainState {
  return {
    ...EMPTY_CHAIN,
    improvement: {
      improved: makeImproved({ openItems: [{ sourceId: "Q-002", text: unlisted.question }] }),
      basis: improvementBasis(response, EMPTY_CHAIN, review),
      verification: { status: "unverified", error: { code: "timeout", message: "Slow.", retryable: true } },
    },
  };
}

describe("improvement staleness", () => {
  it("is current until an answer or an assumption decision changes", () => {
    const review = act(fresh(), answerQ1);
    const chain = improvedChain(review);
    expect(isImprovementCurrent(response, chain, review)).toBe(true);
    expect(isImprovementCurrent(response, chain, act(review, { type: "set_answer", id: "Q-001", answer: "Minimum 10." }))).toBe(false);
    expect(isImprovementCurrent(response, chain, act(review, { type: "set_assumption_state", id: "A-001", state: "confirmed" }))).toBe(false);
    expect(isImprovementCurrent(response, EMPTY_CHAIN, review)).toBe(false);
  });
});

describe("cases request (CH-21, CH-24, CH-27)", () => {
  const review = act(fresh(), answerQ1);

  it("closed: sends the original story when there is no improvement", () => {
    const built = buildCasesRequest(request, response, review, EMPTY_CHAIN, "closed");
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.request).toMatchObject({ title: request.title, story: request.story, mode: "cases" });
    expect(built.request.casesInput?.closed).toBe(true);
    expect(ReviewRequestSchema.safeParse(built.request).success).toBe(true);
  });

  it("uses the improved story, not the original, once an improvement exists", () => {
    const chain = improvedChain(review);
    const built = buildCasesRequest(request, response, review, chain, "provisional");
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.request.story).toBe(chain.improvement?.improved.story);
    expect(built.request.acceptanceCriteria[0]?.text).toContain("no minimum order");
    expect(built.request.casesInput?.closed).toBe(false);
  });

  it("sends the analysis findings, every question, the assumption decisions and the open items", () => {
    const built = buildCasesRequest(request, response, review, improvedChain(review), "provisional");
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const input = CasesInputSchema.parse(built.request.casesInput);
    expect(input.findings.map((finding) => finding.id)).toEqual(["F-001", "F-002", "F-003", "F-004"]);
    expect(input.questions.map((question) => [question.id, question.state])).toEqual([
      ["Q-001", "answered"],
      ["Q-002", "unanswered"],
      ["Q-003", "unanswered"],
    ]);
    expect(input.assumptions[0]?.decision).toBe("undecided");
    // The improvement already lists Q-002: it is not duplicated by the unanswered question. Q-003 is the problem without a question.
    expect(input.openItems).toEqual([
      { sourceId: "Q-002", text: unlisted.question },
      { sourceId: "Q-003", text: "Conflicts with the story." },
    ]);
  });

  it("lists an unanswered question as an open item when the improvement did not", () => {
    expect(buildOpenItems(response, review, EMPTY_CHAIN)).toEqual([
      { sourceId: "Q-002", text: unlisted.question },
      { sourceId: "Q-003", text: "Conflicts with the story." },
    ]);
  });
});

describe("a new round over the improved story (CH-17)", () => {
  it("replaces the story, keeps context and language, and asks for an analysis", () => {
    const built = buildImprovedStoryRequest(request, makeImproved());
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.request).toMatchObject({
      mode: "analysis",
      context: "Retail checkout.",
      language: "en",
      story: makeImproved().story,
      acceptanceCriteria: makeImproved().acceptanceCriteria,
    });
  });

  it("refuses a story that no longer fits the input limits", () => {
    const built = buildImprovedStoryRequest(request, makeImproved({ story: "x".repeat(20_000) }));
    expect(built).toMatchObject({ ok: false, reason: "request_invalid" });
  });

  it("keeps a context that already holds earlier answers, beyond the form's own limit", () => {
    const longContext = "c".repeat(9000);
    const built = buildImprovedStoryRequest({ ...request, context: longContext }, makeImproved());
    expect(built.ok && built.request.context).toBe(longContext);
  });
});

describe("merging cases into the analysis", () => {
  const analysis = makeAnalysis();
  const cases = makeCompleted({
    mode: "cases",
    findings: [],
    questions: [],
    assumptions: [
      ...analysis.assumptions,
      { id: "A-002", statement: "Coupons do not stack.", sourceRef: { kind: "story" } },
    ],
    testCases: [makeTestCase("TC-010", { provisional: true, dependsOn: ["Q-001"], assumptionIds: ["A-002"] })],
    coverageGaps: [],
  });

  it("keeps the analysis findings and questions, takes cases and gaps, and appends new assumptions", () => {
    const merged = mergeCases(analysis, cases);
    expect(merged.mode).toBe("cases");
    expect(merged.findings).toBe(analysis.findings);
    expect(merged.testCases.map((testCase) => testCase.id)).toEqual(["TC-010"]);
    expect(merged.coverageGaps).toEqual([]);
    expect(merged.assumptions.map((assumption) => assumption.id)).toEqual(["A-001", "A-002"]);
  });

  it("starts the cases pending and keeps every decision about the analysis", () => {
    const decided = applyReviewAction(createReviewState(analysis), analysis, {
      type: "set_decision",
      kind: "finding",
      id: "F-001",
      decision: "approved",
    });
    const next = reviewWithCases(decided, mergeCases(analysis, cases));
    expect(next.findings["F-001"]?.decision).toBe("approved");
    expect(next.testCases["TC-010"]).toEqual({ decision: "pending", comment: "", edited: null });
    expect(next.assumptions["A-002"]?.state).toBe("unreviewed");
  });

  it("tells analysis from legacy full results and recovers the analysis after a merge", () => {
    expect(hasCases(analysis, EMPTY_CHAIN)).toBe(false);
    expect(hasCases(makeCompleted(), EMPTY_CHAIN)).toBe(true);
    const chain: ChainState = {
      ...EMPTY_CHAIN,
      cases: { request, closed: false, closedBy: "manual", analysis, meta: cases.meta },
    };
    expect(hasCases(mergeCases(analysis, cases), chain)).toBe(true);
    expect(analysisOf(mergeCases(analysis, cases), chain)).toBe(analysis);
  });
});

describe("dependencies of cases (CH-28)", () => {
  it("resolves a contract id to the id the interface shows", () => {
    expect(resolveDependency(response, "Q-002")).toEqual({ kind: "question", id: "Q-F-004" });
    expect(resolveDependency(response, "Q-001")).toEqual({ kind: "question", id: "Q-001" });
    expect(resolveDependency(response, "F-003")).toEqual({ kind: "finding", id: "F-003" });
    expect(resolveDependency(response, "A-001")).toEqual({ kind: "assumption", id: "A-001" });
    expect(resolveDependency(response, "Q-099")).toBeNull();
  });
});

describe("identifying new problems", () => {
  it("assigns stable ids in the order verification listed them", () => {
    const problems = identifyNewProblems([
      { severity: "major", explanation: "a", quote: "x" },
      { severity: "minor", explanation: "b", quote: "y" },
    ]);
    expect(problems.map((problem) => problem.id)).toEqual(["NP-001", "NP-002"]);
  });
});
