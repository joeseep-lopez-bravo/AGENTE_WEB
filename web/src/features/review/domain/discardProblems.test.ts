import { describe, expect, it } from "vitest";
import { ImproveRequestSchema, QuestionAnswerSchema, VerifyRequestSchema } from "@contract";
import { makeAnalysis, makeImproved, makeRequest, makeVerify } from "../../../test/builders";
import { DISCARDED_QUESTION_COMMENT, EMPTY_CHAIN, buildImproveRequest, buildOpenItems, buildQuestionAnswers, buildVerifyRequest, improvementBasis } from "./chain";
import { buildClosureInput, computeStoryClosure } from "./closure";
import { buildJsonExport, buildMarkdownExport, type ExportInput } from "./export";
import { FINDING_DECISION_LABEL, QUESTION_STATUS_LABEL } from "./labels";
import { buildQuestionItems, questionStatus } from "./questions";
import { collectAskedQuestions } from "./rounds";
import {
  applyReviewAction,
  countQuestions,
  createReviewState,
  getQuestionStatus,
  reviewProgress,
  type ReviewAction,
  type ReviewState,
} from "./reviewState";

/**
 * makeAnalysis(): F-001 major with the listed question Q-001, F-002 minor with no question and
 * F-003 blocker with no question, which becomes the item Q-F-003 (CH-44).
 */
const response = makeAnalysis();
const request = makeRequest();

const act = (review: ReviewState, ...actions: ReviewAction[]): ReviewState =>
  actions.reduce((state, action) => applyReviewAction(state, response, action), review);

const reject = (id: string): ReviewAction => ({ type: "set_decision", kind: "finding", id, decision: "rejected" });
const restore = (id: string): ReviewAction => ({ type: "set_decision", kind: "finding", id, decision: "pending" });
const answer = (id: string, text: string): ReviewAction => ({ type: "set_answer", id, answer: text });

const fresh = () => createReviewState(response);

describe("CH-52: discarding a problem discards its question", () => {
  it("rejecting F-001 discards Q-001 and restoring it brings the question back with its answer", () => {
    const answered = act(fresh(), answer("Q-001", "No minimum."));
    const discarded = act(answered, reject("F-001"));
    expect(getQuestionStatus(discarded, "Q-001")).toBe("discarded");
    expect(discarded.findings["F-001"]?.decision).toBe("rejected");

    const restored = act(discarded, restore("F-001"));
    expect(getQuestionStatus(restored, "Q-001")).toBe("answered");
    expect(restored.findings["F-001"]?.decision).toBe("pending");
    expect(restored.questions["Q-001"]).toEqual({ answer: "No minimum.", notApplicable: false });
  });

  it("a blocker without a question discards its Problema sin pregunta item", () => {
    const discarded = act(fresh(), reject("F-003"));
    expect(getQuestionStatus(discarded, "Q-F-003")).toBe("discarded");
    expect(getQuestionStatus(act(discarded, restore("F-003")), "Q-F-003")).toBe("pending");
  });

  it("a minor problem without a question changes only itself", () => {
    const discarded = act(fresh(), reject("F-002"));
    expect(discarded.findings["F-002"]?.decision).toBe("rejected");
    expect(discarded.questions).toEqual(fresh().questions);
  });

  it("the bulk decision discards each selected problem and its question, and nothing else", () => {
    const discarded = act(fresh(), { type: "bulk_decision", kind: "finding", ids: ["F-001", "F-003"], decision: "rejected" });
    expect(getQuestionStatus(discarded, "Q-001")).toBe("discarded");
    expect(getQuestionStatus(discarded, "Q-F-003")).toBe("discarded");
    expect(discarded.findings["F-002"]?.decision).toBe("pending");
  });

  it("a discarded question keeps the 'No aplica' mark it had, and an unknown finding changes nothing", () => {
    const marked = act(fresh(), { type: "set_question_not_applicable", id: "Q-001", notApplicable: true }, reject("F-001"), restore("F-001"));
    expect(getQuestionStatus(marked, "Q-001")).toBe("not_applicable");
    const state = fresh();
    expect(act(state, reject("F-999"))).toBe(state);
  });

  it("an old approved problem keeps its question untouched", () => {
    const approved = act(fresh(), { type: "set_decision", kind: "finding", id: "F-001", decision: "approved" });
    expect(getQuestionStatus(approved, "Q-001")).toBe("pending");
    expect(approved.findings["F-001"]?.decision).toBe("approved");
  });

  it("questionStatus gives discarded priority over answered and not applicable", () => {
    expect(questionStatus({ answer: "x", notApplicable: true, discarded: true })).toBe("discarded");
    expect(QUESTION_STATUS_LABEL.discarded).toBe("Descartada");
    expect(FINDING_DECISION_LABEL.rejected).toBe("Descartado");
  });
});

describe("CH-52, CH-54: counters", () => {
  it("discarded questions leave the totals and are counted apart", () => {
    const before = countQuestions(fresh());
    const after = countQuestions(act(fresh(), reject("F-001")));
    expect(after.discarded).toBe(1);
    expect(after.total).toBe(before.total - 1);
    expect(after.pending).toBe(before.pending - 1);
  });

  it("a problem counts as reviewed when discarded, when its question is answered or No aplica, or when commented without a question", () => {
    expect(reviewProgress(fresh(), response).decided).toBe(0);
    expect(reviewProgress(act(fresh(), reject("F-001")), response).decided).toBe(1);
    expect(reviewProgress(act(fresh(), answer("Q-001", "Yes.")), response).decided).toBe(1);
    expect(reviewProgress(act(fresh(), { type: "set_question_not_applicable", id: "Q-001", notApplicable: true }), response).decided).toBe(1);
    // F-002 is minor and has no question: a comment is enough.
    expect(reviewProgress(act(fresh(), { type: "set_comment", kind: "finding", id: "F-002", comment: "Ver con el equipo." }), response).decided).toBe(1);
    // F-003 has its Problema sin pregunta item: a comment alone is not enough.
    expect(reviewProgress(act(fresh(), { type: "set_comment", kind: "finding", id: "F-003", comment: "Ver." }), response).decided).toBe(0);
  });

  it("without the response only decisions count, as before", () => {
    expect(reviewProgress(act(fresh(), reject("F-001")))).toEqual({ decided: 1, total: reviewProgress(fresh()).total });
    expect(reviewProgress(act(fresh(), answer("Q-001", "Yes.")))).toEqual({ decided: 0, total: reviewProgress(fresh()).total });
  });
});

describe("CH-53: closure ignores discarded problems and questions", () => {
  it("a discarded question is out of the closure input and so is its link", () => {
    const input = buildClosureInput(response, act(fresh(), reject("F-001")), EMPTY_CHAIN);
    expect(input.questions.map((question) => question.id)).not.toContain("Q-001");
    const finding = input.findings.find((item) => item.id === "F-001");
    expect(finding?.decision).toBe("rejected");
    expect(finding).not.toHaveProperty("questionId");
  });

  it("never blocks the closure as pending or as a problem without a question", () => {
    const review = act(fresh(), reject("F-001"), reject("F-003"), reject("F-002"));
    const closure = computeStoryClosure(response, review, EMPTY_CHAIN);
    expect(closure.missing.filter((item) => item.kind === "pending_questions")).toEqual([]);
    expect(JSON.stringify(closure.missing)).not.toContain("F-001");
    expect(JSON.stringify(closure.missing)).not.toContain("F-003");
  });

  it("restoring brings the pending question back to the closure", () => {
    const review = act(fresh(), reject("F-001"), restore("F-001"));
    const input = buildClosureInput(response, review, EMPTY_CHAIN);
    expect(input.questions.map((question) => question.id)).toContain("Q-001");
  });

  it("a discarded question is not an open item of the story", () => {
    const review = act(fresh(), reject("F-003"));
    const sourceIds = buildOpenItems(response, review, EMPTY_CHAIN).map((item) => item.sourceId);
    expect(sourceIds).not.toContain("Q-004");
    expect(sourceIds).toContain("Q-001");
  });
});

describe("CH-53: what travels to the agent", () => {
  it("a discarded question travels as No aplica with the note that the person discarded it, in a valid shape", () => {
    const review = act(fresh(), reject("F-001"));
    const questions = buildQuestionAnswers(response, review);
    const discarded = questions.find((question) => question.id === "Q-001");
    expect(discarded).toEqual({
      id: "Q-001",
      text: expect.any(String),
      state: "not_applicable",
      comment: DISCARDED_QUESTION_COMMENT,
    });
    expect(DISCARDED_QUESTION_COMMENT).toMatch(/Descartado por la persona/);
    for (const question of questions) {
      expect(QuestionAnswerSchema.safeParse(question).success).toBe(true);
    }
  });

  it("the improvement and verification requests leave the discarded problem out and keep the question", () => {
    const review = act(fresh(), answer("Q-001", "No minimum."), reject("F-003"));
    const built = buildImproveRequest(request, response, review);
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(ImproveRequestSchema.safeParse(built.request).success).toBe(true);
      expect(built.request.findings.map((finding) => finding.id)).not.toContain("F-003");
      expect(built.request.findings.map((finding) => finding.id)).toContain("F-001");
      expect(built.request.questions.some((question) => question.comment === DISCARDED_QUESTION_COMMENT)).toBe(true);
    }
    const verify = buildVerifyRequest(request, response, review, makeImproved());
    expect(verify.ok).toBe(true);
    if (verify.ok) {
      expect(VerifyRequestSchema.safeParse(verify.request).success).toBe(true);
      expect(verify.request.findings.map((entry) => entry.finding.id)).not.toContain("F-003");
    }
  });

  it("discarding a problem makes an existing improvement out of date", () => {
    const answered = act(fresh(), answer("Q-001", "No minimum."));
    const basis = improvementBasis(response, EMPTY_CHAIN, answered);
    expect(improvementBasis(response, EMPTY_CHAIN, act(answered, reject("F-003")))).not.toBe(basis);
  });

  it("the questions of the next round still include the discarded one", () => {
    const review = act(fresh(), reject("F-001"));
    expect(getQuestionStatus(review, "Q-001")).toBe("discarded");
    const asked = collectAskedQuestions([], response);
    const item = buildQuestionItems(response).find((question) => question.id === "Q-001");
    expect(item).toBeDefined();
    expect(asked).toContain(item?.text);
  });
});

describe("CH-55: exports", () => {
  const exportInput = (review: ReviewState): ExportInput => ({
    request,
    response,
    review,
    scope: "full",
    exportedAt: new Date("2026-12-17T12:00:00"),
    reviewerName: "",
  });

  it("the JSON marks the discarded problem and its question, and counts the discarded questions", () => {
    const document = JSON.parse(buildJsonExport(exportInput(act(fresh(), reject("F-001"))))) as {
      findings: { id: string; review: { decision: string; discarded?: boolean } }[];
      questions: { id: string; status: string }[];
      counts: { questions: { discarded?: number } };
    };
    expect(document.findings.find((finding) => finding.id === "F-001")?.review).toMatchObject({ decision: "rejected", discarded: true });
    expect(document.findings.find((finding) => finding.id === "F-002")?.review).not.toHaveProperty("discarded");
    expect(document.questions.find((question) => question.id === "Q-001")?.status).toBe("discarded");
    expect(document.counts.questions.discarded).toBe(1);
  });

  it("without a discard the JSON has no new field at all", () => {
    const text = buildJsonExport(exportInput(fresh()));
    expect(text).not.toContain("discarded");
  });

  it("the Markdown says Descartado and Descartada and never Aprobado for a problem", () => {
    const markdown = buildMarkdownExport(exportInput(act(fresh(), reject("F-001"))));
    const problem = markdown.slice(markdown.indexOf("### F-001"), markdown.indexOf("### F-002"));
    expect(problem).toContain("Estado de la revisión: **Descartado**");
    expect(markdown).toContain("Estado: **Descartada**");
    expect(markdown).toMatch(/Hallazgos: 1 descartados, 2 pendientes \(de 3\)/);
    expect(markdown).toMatch(/Preguntas: .*1 descartadas/);
    expect(markdown).not.toContain("Rechazado");
    expect(markdown.slice(markdown.indexOf("## Hallazgos"))).not.toContain("**Aprobado**");
  });
});
