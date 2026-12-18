import { describe, expect, it } from "vitest";
import { ImproveRequestSchema, VerifyRequestSchema, type CompletedResponse } from "@contract";
import { makeAnalysis, makeImproved, makeRequest, makeVerify } from "../../../test/builders";
import {
  EMPTY_CHAIN,
  buildImproveRequest,
  buildQuestionAnswers,
  buildVerifyRequest,
  identifyNewProblems,
  improvementBasis,
  questionStateOfFinding,
  resolveDependency,
  type ChainState,
} from "./chain";
import { buildClosureChecklist, buildClosurePreview, buildProgressLine, summarizeImproveRequest } from "./chainView";
import { buildClarifiedRequest, buildPendingQuestionsMessage } from "./clarifications";
import { buildClosureInput, computeStoryClosure } from "./closure";
import { buildJsonExport, buildMarkdownExport } from "./export";
import { ANSWER_MAX_LENGTH, buildQuestionIdMap, buildQuestionItems, findQuestionForFinding } from "./questions";
import { summarizeCounts } from "./rounds";
import {
  applyReviewAction,
  countQuestions,
  createReviewState,
  type ReviewAction,
  type ReviewState,
} from "./reviewState";

/**
 * makeAnalysis(): F-001 major with the listed question Q-001, F-002 minor with no question and
 * F-003 blocker with no question (CH-44).
 */
const response = makeAnalysis();
const request = makeRequest();
const ITEM = "Q-F-003";

function act(review: ReviewState, ...actions: ReviewAction[]): ReviewState {
  return actions.reduce((state, action) => applyReviewAction(state, response, action), review);
}

const answerItem = (text = "Silver gets 10%, the story is right."): ReviewAction => ({ type: "set_answer", id: ITEM, answer: text });
const markNotApplicable: ReviewAction = { type: "set_question_not_applicable", id: ITEM, notApplicable: true };
const answerQ1: ReviewAction = { type: "set_answer", id: "Q-001", answer: "No minimum." };
const confirmAssumption: ReviewAction = { type: "set_assumption_state", id: "A-001", state: "confirmed" };
const rejectFinding = (id: string): ReviewAction => ({ type: "set_decision", kind: "finding", id, decision: "rejected" });

function improved(review: ReviewState, verdicts: ReturnType<typeof makeVerify>["verdicts"]): ChainState {
  return {
    ...EMPTY_CHAIN,
    improvement: {
      improved: makeImproved(),
      basis: improvementBasis(response, EMPTY_CHAIN, review),
      verification: {
        status: "verified",
        verdicts,
        newProblems: identifyNewProblems([]),
        meta: makeVerify().meta,
      },
    },
  };
}

describe("CH-44: a blocker or major finding without a question is a question item", () => {
  it("yields an item for each blocker or major finding with no question, and none for a minor one", () => {
    const items = buildQuestionItems(response);
    expect(items.map((item) => item.id)).toEqual(["Q-001", ITEM]);
    expect(items[1]).toEqual({
      id: ITEM,
      text: "Conflicts with the story.",
      sourceRef: { kind: "acceptance_criterion", id: "AC-2" },
      findingId: "F-003",
      listedByAgent: false,
      origin: "finding_without_question",
    });
    expect(items.some((item) => item.findingId === "F-002")).toBe(false);
  });

  it("links the item to its finding like any finding-linked question", () => {
    expect(findQuestionForFinding(buildQuestionItems(response), "F-003")?.id).toBe(ITEM);
    expect(resolveDependency(response, "Q-002")).toEqual({ kind: "question", id: ITEM });
  });

  it("keeps a finding that has a question as a regular item", () => {
    const [first] = buildQuestionItems(response);
    expect(first?.origin).toBe("agent_list");
  });

  it("gets the next free Q-nnn as its contract id", () => {
    const ids = buildQuestionIdMap(response);
    expect(ids.toContract(ITEM)).toBe("Q-002");
    expect(ids.toItem("Q-002")).toBe(ITEM);
  });

  it("counts as a pending question, and in the header count", () => {
    const review = createReviewState(response);
    expect(countQuestions(review)).toMatchObject({ pending: 2, total: 2 });
    expect(summarizeCounts(request, response).questions).toBe(2);
  });

  it("accepts an answer of up to 1000 characters and refuses a longer one", () => {
    const review = createReviewState(response);
    const ok = act(review, answerItem("a".repeat(ANSWER_MAX_LENGTH)));
    expect(countQuestions(ok).answered).toBe(1);
    const refused = act(review, answerItem("a".repeat(ANSWER_MAX_LENGTH + 1)));
    expect(countQuestions(refused).answered).toBe(0);
  });

  it("can be marked No aplica", () => {
    expect(countQuestions(act(createReviewState(response), markNotApplicable)).notApplicable).toBe(1);
  });
});

describe("CH-44: the improvement and the next round carry the decision", () => {
  it("is sent to the improvement as a question: the explanation is its text and the decision its answer", () => {
    const review = act(createReviewState(response), answerItem());
    const result = buildImproveRequest(request, response, review);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.request.questions).toContainEqual({
      id: "Q-002",
      text: "Conflicts with the story.",
      state: "answered",
      answer: "Silver gets 10%, the story is right.",
    });
    expect(ImproveRequestSchema.safeParse(result.request).success).toBe(true);
    expect(summarizeImproveRequest(result.request)).toMatchObject({ answered: 1, unanswered: 1 });
  });

  it("alone it enables the improvement: no other question needs an answer", () => {
    expect(buildImproveRequest(request, response, createReviewState(response)).ok).toBe(false);
    expect(buildImproveRequest(request, response, act(createReviewState(response), answerItem())).ok).toBe(true);
  });

  it("the full text is kept in the request, whatever its length", () => {
    const long = `Coupon becomes available at checkout. ${"More detail. ".repeat(40)}`.trim();
    const longResponse = makeAnalysis({
      findings: [{ ...response.findings[2]!, explanation: long }],
      questions: [],
    });
    const review = applyReviewAction(createReviewState(longResponse), longResponse, {
      type: "set_answer",
      id: ITEM,
      answer: "Fine.",
    });
    expect(buildQuestionAnswers(longResponse, review)[0]?.text).toBe(long);
  });

  it("the clarifications block lists it with the existing wording for answered questions", () => {
    const review = act(createReviewState(response), answerItem());
    const result = buildClarifiedRequest(request, response, review);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.answeredCount).toBe(1);
    expect(result.clarificationsBlock).toContain(
      "- Question (AC-2): Conflicts with the story.\n  Answer: Silver gets 10%, the story is right.",
    );
  });

  it("the pending-questions message labels it as a problem without a question and names the finding", () => {
    const message = buildPendingQuestionsMessage(request, response, createReviewState(response));
    expect(message.ok).toBe(true);
    if (!message.ok) {
      return;
    }
    expect(message.count).toBe(2);
    expect(message.text).toContain("Problema sin pregunta F-003: Conflicts with the story.");
  });
});

describe("CH-44: closure", () => {
  it("is pending until answered or marked No aplica, and the closure input links the finding", () => {
    const pending = buildClosureInput(response, createReviewState(response), EMPTY_CHAIN);
    expect(pending.questions).toContainEqual({ id: ITEM, state: "unanswered" });
    expect(pending.findings.find((finding) => finding.id === "F-003")).toMatchObject({ questionId: ITEM });
    const closure = computeStoryClosure(response, createReviewState(response), EMPTY_CHAIN);
    expect(closure.missing.find((item) => item.kind === "pending_questions")?.ids).toEqual(["Q-001", ITEM]);

    const answered = computeStoryClosure(response, act(createReviewState(response), answerItem()), EMPTY_CHAIN);
    expect(answered.missing.find((item) => item.kind === "pending_questions")?.ids).toEqual(["Q-001"]);
    expect(answered.missing.find((item) => item.kind === "open_findings")?.ids).toContain("F-003");
  });

  it("No aplica closes its finding and lists it as an accepted limitation", () => {
    const review = act(createReviewState(response), markNotApplicable, answerQ1, confirmAssumption);
    const closure = computeStoryClosure(response, review, improved(review, [{ findingId: "F-001", status: "resolved", quote: "q" }]));
    expect(closure.missing.map((item) => item.kind)).toEqual([]);
    expect(closure.acceptedLimitations).toContainEqual({ kind: "not_applicable_question", id: ITEM, findingIds: ["F-003"] });
  });

  it("an answered one closes through verification or rejection like any question", () => {
    const review = act(createReviewState(response), answerItem(), answerQ1, confirmAssumption, rejectFinding("F-002"));
    const open = (chain: ChainState, state: ReviewState = review) =>
      computeStoryClosure(response, state, chain).missing.find((item) => item.kind === "open_findings")?.ids;
    const both = improved(review, [
      { findingId: "F-001", status: "resolved", quote: "q" },
      { findingId: "F-003", status: "still_open", quote: "q" },
    ]);
    expect(open(both)).toEqual(["F-003"]);
    expect(open(improved(review, [
      { findingId: "F-001", status: "resolved", quote: "q" },
      { findingId: "F-003", status: "resolved", quote: "q" },
    ]))).toBeUndefined();
    const rejected = act(review, rejectFinding("F-003"));
    expect(open(improved(rejected, [{ findingId: "F-001", status: "resolved", quote: "q" }]), rejected)).toBeUndefined();
  });

  it("the checklist and the preview count it as a pending question", () => {
    const closure = computeStoryClosure(response, createReviewState(response), EMPTY_CHAIN);
    expect(buildClosureChecklist(closure.missing)[0]?.text).toBe("2 preguntas pendientes");
    expect(buildClosurePreview(response, act(createReviewState(response), answerItem()), EMPTY_CHAIN, request).answeredQuestions).toBe(1);
  });

  it("the verification request derives the question state through the link", () => {
    const stateOf = (review: ReviewState) =>
      buildVerifyRequest(request, response, review, makeImproved());
    const unanswered = stateOf(createReviewState(response));
    const answered = stateOf(act(createReviewState(response), answerItem()));
    const notApplicable = stateOf(act(createReviewState(response), markNotApplicable));
    const states = (result: ReturnType<typeof stateOf>) =>
      result.ok ? result.request.findings.find((item) => item.finding.id === "F-003")?.questionState : undefined;
    expect(states(unanswered)).toBe("unanswered");
    expect(states(answered)).toBe("answered");
    expect(states(notApplicable)).toBe("not_applicable");
    expect(questionStateOfFinding(response, createReviewState(response), "F-002")).toBe("none");
    expect(unanswered.ok && VerifyRequestSchema.safeParse(unanswered.request).success).toBe(true);
  });
});

describe("CH-45: the next step always names an action", () => {
  it("says how many questions to answer when the only open problem has no question", () => {
    const lone = makeAnalysis({ findings: [response.findings[2]!], questions: [], assumptions: [] });
    expect(buildProgressLine(lone, createReviewState(lone), EMPTY_CHAIN)).toMatchObject({
      next: "responder 1 pregunta",
      text: "Siguiente: responder 1 pregunta",
    });
  });

  it("counts these items together with the questions", () => {
    expect(buildProgressLine(response, createReviewState(response), EMPTY_CHAIN).next).toBe("responder 2 preguntas");
  });

  it("after verification, an open problem still names what the person can do", () => {
    const review = act(createReviewState(response), answerItem(), answerQ1, confirmAssumption, rejectFinding("F-002"));
    const chain = improved(review, [
      { findingId: "F-001", status: "resolved", quote: "q" },
      { findingId: "F-003", status: "still_open", quote: "q" },
    ]);
    const next = buildProgressLine(response, review, chain).next ?? "";
    expect(next).toContain("1 problema abierto");
    expect(next).toMatch(/«No aplica»/);
    expect(next).toMatch(/rech/);
  });
});

describe("CH-44: export", () => {
  const exportInput = (review: ReviewState) => ({
    request,
    response,
    review,
    reviewerName: "Ana",
    exportedAt: new Date(2026, 11, 17, 13, 30),
    scope: "full" as const,
  });

  it("JSON keeps the distinction and the link", () => {
    const review = act(createReviewState(response), answerItem());
    const doc = JSON.parse(buildJsonExport(exportInput(review))) as {
      questions: { id: string; origin: string; findingId: string; status: string; contractId: string; answer: string }[];
    };
    expect(doc.questions.find((question) => question.id === ITEM)).toMatchObject({
      origin: "finding_without_question",
      findingId: "F-003",
      status: "answered",
      contractId: "Q-002",
      answer: "Silver gets 10%, the story is right.",
    });
  });

  it("Markdown says Problema sin pregunta and names the finding", () => {
    const markdown = buildMarkdownExport(exportInput(createReviewState(response)));
    expect(markdown).toContain("Problema sin pregunta");
    expect(markdown).toMatch(/Q-F-003 \(Problema sin pregunta, Fuente: [^)]*hallazgo F-003\)/);
  });
});

describe("CH-44: a minor finding never needs one", () => {
  it("a response with only a minor finding has no question item", () => {
    const minorOnly: CompletedResponse = makeAnalysis({ findings: [response.findings[1]!], questions: [] });
    expect(buildQuestionItems(minorOnly)).toEqual([]);
    expect(buildQuestionAnswers(minorOnly, createReviewState(minorOnly))).toEqual([]);
  });
});
