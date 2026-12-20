import { describe, expect, it } from "vitest";
import type { Verdict } from "@contract";
import { makeAnalysis, makeCompleted, makeImproved, makeRequest, makeVerify } from "../../../test/builders";
import { EMPTY_CHAIN, buildCasesRequest, buildImproveRequest, identifyNewProblems, improvementBasis, type ChainState } from "./chain";
import {
  MINOR_ONLY_NOTICE,
  buildAutomaticClosureNote,
  buildClosureChecklist,
  buildClosurePreview,
  buildProgressLine,
  buildTabAvailability,
  describeChange,
  describeDependencies,
  formatImproveRequestPreview,
  formatImprovedStory,
  groupChangesByTarget,
  hasCaseReviewWork,
  progressTarget,
  summarizeCasesRequest,
  summarizeImproveRequest,
  summarizeVerification,
} from "./chainView";
import { closureFingerprint } from "./closure";
import { buildClarifiedRequest } from "./clarifications";
import { applyReviewAction, createReviewState, type ReviewAction, type ReviewState } from "./reviewState";

const response = makeAnalysis();

function act(review: ReviewState, ...actions: ReviewAction[]): ReviewState {
  return actions.reduce((state, action) => applyReviewAction(state, response, action), review);
}

const answer: ReviewAction = { type: "set_answer", id: "Q-001", answer: "No minimum." };
/** The decision about F-003, a blocker with no question of its own (CH-44). */
const answerProblem: ReviewAction = { type: "set_answer", id: "Q-F-003", answer: "Silver is 5%, the story is wrong." };
const confirmAssumption: ReviewAction = { type: "set_assumption_state", id: "A-001", state: "confirmed" };
const reject = (id: string): ReviewAction => ({ type: "set_decision", kind: "finding", id, decision: "rejected" });

function improved(review: ReviewState, verdicts: Verdict[], newProblems: Parameters<typeof identifyNewProblems>[0] = []): ChainState {
  return {
    ...EMPTY_CHAIN,
    improvement: {
      improved: makeImproved(),
      basis: improvementBasis(response, EMPTY_CHAIN, review),
      verification: { status: "verified", verdicts, newProblems: identifyNewProblems(newProblems), meta: makeVerify().meta },
    },
  };
}

const resolved = (findingId: string): Verdict => ({ findingId, status: "resolved", quote: "q" });

describe("verdict sentence (CH-13)", () => {
  it("says how many problems are resolved, how many are new and how many are unresolved", () => {
    const chain = improved(
      createReviewState(response),
      [resolved("F-001"), { findingId: "F-002", status: "partially_resolved", quote: "q" }, { findingId: "F-003", status: "still_open" }],
      [{ severity: "minor", explanation: "x", quote: "y" }],
    );
    expect(summarizeVerification(chain.improvement)).toMatchObject({
      status: "verified",
      resolved: 1,
      total: 3,
      partiallyResolved: 1,
      stillOpen: 1,
      newProblems: 1,
      unresolved: 2,
      sentence: "1 de 3 problemas resueltos, 1 nuevo, 2 sin resolver",
    });
  });

  it("singular forms", () => {
    const chain = improved(createReviewState(response), [resolved("F-001")]);
    expect(summarizeVerification(chain.improvement).sentence).toBe("1 de 1 problema resuelto, 0 nuevos, 0 sin resolver");
  });

  it("labels a failed verification as not verified and has no sentence without an improvement", () => {
    const chain: ChainState = {
      ...EMPTY_CHAIN,
      improvement: {
        improved: makeImproved(),
        basis: "",
        verification: { status: "unverified", error: { code: "timeout", message: "Slow.", retryable: true } },
      },
    };
    expect(summarizeVerification(chain.improvement)).toMatchObject({ status: "unverified" });
    expect(summarizeVerification(chain.improvement).sentence).toContain("No verificada");
    expect(summarizeVerification(null)).toMatchObject({ status: "none", sentence: "" });
  });
});

describe("tabs (CH-13, CH-25)", () => {
  it("analysis: cases locked with the checklist, no coverage, no improved tab", () => {
    const tabs = buildTabAvailability(response, createReviewState(response), EMPTY_CHAIN);
    expect(tabs).toMatchObject({
      improved: false,
      coverage: false,
      testCases: { locked: true, notice: "Se generan cuando la historia esté cerrada", readyToClose: false },
    });
    expect(tabs.testCases.checklist.map((item) => item.text)).toEqual([
      "2 preguntas pendientes",
      "2 problemas abiertos",
      "1 supuesto sin confirmar",
    ]);
  });

  it("the improved tab appears with an improvement, and coverage with cases", () => {
    const review = createReviewState(response);
    expect(buildTabAvailability(response, review, improved(review, [])).improved).toBe(true);
    const full = makeCompleted();
    expect(buildTabAvailability(full, createReviewState(full), EMPTY_CHAIN)).toMatchObject({
      coverage: true,
      testCases: { locked: false, notice: null },
    });
  });

  it("pluralizes the checklist", () => {
    expect(buildClosureChecklist([{ kind: "pending_questions", count: 4, ids: [] }])[0]?.text).toBe("4 preguntas pendientes");
    expect(buildClosureChecklist([{ kind: "open_new_problems", count: 1, ids: [] }])[0]?.text).toBe("1 problema nuevo abierto");
  });
});

describe("progress line (CH-26)", () => {
  const ready = () => act(createReviewState(response), answer, answerProblem, confirmAssumption, reject("F-002"), reject("F-003"));

  it("starts with the pending questions", () => {
    expect(buildProgressLine(response, createReviewState(response), EMPTY_CHAIN)).toMatchObject({
      stage: "answer",
      text: "Siguiente: responder 2 preguntas",
    });
  });

  it("asks for the improvement once questions are answered, and again when the answers changed", () => {
    const review = ready();
    expect(buildProgressLine(response, review, EMPTY_CHAIN).next).toBe("proponer la historia mejorada");
    const chain = improved(review, []);
    const changed = act(review, { type: "set_answer", id: "Q-001", answer: "Minimum 10." });
    expect(buildProgressLine(response, changed, chain).next).toBe("volver a proponer la historia mejorada");
  });

  it("says what is left to resolve after verification, then offers to close, then to generate", () => {
    const review = ready();
    expect(buildProgressLine(response, review, improved(review, [{ findingId: "F-001", status: "still_open" }]))).toMatchObject({
      stage: "resolve",
      next: "resolver 1 problema abierto: corrija su respuesta, márquelo «No aplica» o recházelo",
    });
    const chain = improved(review, [resolved("F-001")]);
    expect(buildProgressLine(response, review, chain)).toMatchObject({ stage: "close", next: "cerrar la historia y generar casos" });
    const confirmed: ChainState = { ...chain, confirmedClosure: closureFingerprint(response, review, chain) };
    expect(buildProgressLine(response, review, confirmed)).toMatchObject({ stage: "cases", next: "generar los casos de prueba" });
  });

  it("is done once the cases of the closed story exist", () => {
    const review = ready();
    const chain = improved(review, [resolved("F-001")]);
    const done: ChainState = {
      ...chain,
      confirmedClosure: closureFingerprint(response, review, chain),
      cases: { request: { title: "t", story: "s", acceptanceCriteria: [], language: "en", dataAuthorization: { classification: "synthetic" } }, closed: true, closedBy: "manual", analysis: response, meta: makeVerify().meta },
    };
    expect(buildProgressLine(response, review, done)).toMatchObject({ stage: "done", next: null, text: "Casos de prueba generados" });
  });

  it("offers a failed verification again", () => {
    const review = ready();
    const chain: ChainState = {
      ...EMPTY_CHAIN,
      improvement: {
        improved: makeImproved(),
        basis: improvementBasis(response, EMPTY_CHAIN, review),
        verification: { status: "unverified", error: { code: "timeout", message: "Slow.", retryable: true } },
      },
    };
    expect(buildProgressLine(response, review, chain).next).toBe("verificar la propuesta");
  });
});

describe("closure preview (CH-27)", () => {
  it("counts what is closed and lists the questions marked No aplica as accepted limitations", () => {
    const review = act(
      createReviewState(response),
      { type: "set_question_not_applicable", id: "Q-001", notApplicable: true },
      answerProblem,
      confirmAssumption,
      reject("F-002"),
      reject("F-003"),
    );
    // F-003 is rejected: its question Q-F-003 (answered by answerProblem) is discarded with it and is not applied (CH-53).
    expect(buildClosurePreview(response, review, EMPTY_CHAIN, makeRequest())).toMatchObject({
      ready: true,
      confirmed: false,
      answeredQuestions: 0,
      rejectedFindings: 2,
      confirmedAssumptions: 1,
      acceptedLimitations: [{ questionId: "Q-001", text: "Is there a minimum order?", findingIds: ["F-001"] }],
      checklist: [],
    });
  });
});

describe("minor findings only (CH-35, CH-37)", () => {
  /** Q-001 answered, A-001 confirmed, F-001 verified resolved, F-003 rejected: only the minor F-002 is open. */
  function minorOnly() {
    const review = act(createReviewState(response), answer, answerProblem, confirmAssumption, reject("F-003"));
    return { review, chain: improved(review, [resolved("F-001")]) };
  }

  it("CH-37: the progress line adds the sentence only when minor findings are the only open points", () => {
    const { review, chain } = minorOnly();
    expect(buildProgressLine(response, review, chain)).toMatchObject({
      stage: "close",
      next: "cerrar la historia y generar casos",
      note: "Solo quedan observaciones menores: puede cerrar y pasarán como limitaciones aceptadas",
    });
    expect(MINOR_ONLY_NOTICE).toBe("Solo quedan observaciones menores: puede cerrar y pasarán como limitaciones aceptadas");

    const noMinors = act(review, reject("F-002"));
    expect(buildProgressLine(response, noMinors, improved(noMinors, [resolved("F-001")])).note).toBeNull();
    // A major finding still open: the minor one is not the only open point.
    const majorOpen = act(createReviewState(response), answer, answerProblem, confirmAssumption, reject("F-003"));
    expect(buildProgressLine(response, majorOpen, EMPTY_CHAIN).note).toBeNull();
    expect(buildProgressLine(response, createReviewState(response), EMPTY_CHAIN).note).toBeNull();
  });

  it("CH-37: the sentence is not repeated once the closure is confirmed", () => {
    const { review, chain } = minorOnly();
    const confirmed: ChainState = { ...chain, confirmedClosure: closureFingerprint(response, review, chain) };
    expect(buildProgressLine(response, review, confirmed)).toMatchObject({ stage: "cases", note: null });
  });

  it("CH-35: the closure preview lists the minor finding as an accepted limitation, after the No aplica points", () => {
    const { review, chain } = minorOnly();
    const preview = buildClosurePreview(response, review, chain, makeRequest());
    expect(preview).toMatchObject({ ready: true, onlyMinorFindingsOpen: true, checklist: [] });
    expect(preview.acceptedLimitations).toEqual([
      { kind: "minor_finding", findingId: "F-002", text: "Rounding is not defined." },
    ]);

    const withNotApplicable = act(review, { type: "set_question_not_applicable", id: "Q-001", notApplicable: true });
    expect(buildClosurePreview(response, withNotApplicable, EMPTY_CHAIN, makeRequest()).acceptedLimitations.map((item) => item.kind)).toEqual([
      "not_applicable_question",
      "minor_finding",
    ]);
  });

  it("CH-35: a minor finding is never listed as missing in the locked Casos de prueba checklist", () => {
    const { review, chain } = minorOnly();
    expect(buildTabAvailability(response, review, chain).testCases).toMatchObject({ readyToClose: true, checklist: [], onlyMinorFindingsOpen: true });
    const withMajor = act(createReviewState(response), answer, answerProblem, confirmAssumption, reject("F-003"));
    const checklist = buildTabAvailability(response, withMajor, EMPTY_CHAIN).testCases.checklist;
    expect(checklist.map((item) => [item.kind, item.ids])).toEqual([["open_findings", ["F-001"]]]);
  });

  it("shortens a long explanation to one line", () => {
    const long = makeAnalysis({
      findings: [{ ...response.findings[1]!, explanation: `First line.\n${"word ".repeat(80)}` }],
      questions: [],
      assumptions: [],
    });
    const review = createReviewState(long);
    const [limitation] = buildClosurePreview(long, review, EMPTY_CHAIN, makeRequest()).acceptedLimitations;
    expect(limitation).toMatchObject({ kind: "minor_finding", findingId: "F-002" });
    expect(limitation?.text.length).toBeLessThanOrEqual(140);
    expect(limitation?.text).toMatch(/^First line\. word word/);
    expect(limitation?.text).not.toContain("\n");
  });
});

describe("reasons and dependencies", () => {
  it("names the question an answer change applies, and the kind of a reword", () => {
    const [change] = makeImproved().changes;
    expect(change && describeChange(response, change)).toBe("Aplica su respuesta a Q-001");
    expect(describeChange(response, { kind: "reword", targetRef: "title", before: "a", after: "b", reason: "c" })).toContain("redacción");
  });

  it("links Depende de ids to their items", () => {
    expect(describeDependencies(response, ["Q-001", "A-001", "X-9"])).toEqual([
      { id: "Q-001", kind: "question" },
      { id: "A-001", kind: "assumption" },
      { id: "X-9", kind: "unknown" },
    ]);
  });
});

describe("preview of the improvement request (CH-11)", () => {
  it("counts what will be applied and what stays open", () => {
    const review = act(createReviewState(response), answer, answerProblem, { type: "set_assumption_state", id: "A-001", state: "incorrect" });
    const built = buildImproveRequest(makeRequest(), response, review);
    expect(built.ok && summarizeImproveRequest(built.request)).toEqual({
      answered: 2,
      notApplicable: 0,
      unanswered: 0,
      confirmedAssumptions: 0,
      incorrectAssumptions: 1,
      undecidedAssumptions: 0,
      findings: 3,
    });
  });
});

describe("plain text of the improved story (CH-17)", () => {
  it("is the title, the story and the criteria, with headings in the language of the story", () => {
    const story = makeImproved();
    expect(formatImprovedStory(story, "en")).toBe(
      [
        "Checkout discounts",
        "",
        "As a shopper, I want discounts applied at checkout, with no minimum order.",
        "",
        "Acceptance criteria",
        "- AC-1: Gold members get 15% off, with no minimum order.",
        "- AC-2: Silver members get 5% off.",
      ].join("\n"),
    );
    expect(formatImprovedStory(story, "es")).toContain("Criterios de aceptación");
    expect(formatImprovedStory(makeImproved({ acceptanceCriteria: [] }), "es")).not.toContain("Criterios");
  });
});

describe("grouping of changes (CH-14)", () => {
  it("groups by the part of the story they modify, in order of appearance, with a plain name", () => {
    const [answerChange] = makeImproved().changes;
    if (answerChange === undefined) throw new Error("fixture");
    const groups = groupChangesByTarget([
      { kind: "reword", targetRef: "story", before: "a", after: "b", reason: "r" },
      answerChange,
      { kind: "reword", targetRef: "story", before: "b", after: "c", reason: "r2" },
      { kind: "reword", targetRef: "title", before: "t", after: "u", reason: "r3" },
    ]);
    expect(groups.map((group) => [group.target, group.label, group.changes.length])).toEqual([
      ["story", "Historia", 2],
      ["AC-1", "Criterio AC-1", 1],
      ["title", "Título", 1],
    ]);
  });
});

describe("the exact improvement request preview (CH-11)", () => {
  it("lists each answered question with its answer, and says what stays open", () => {
    const review = act(createReviewState(response), answer, { type: "set_assumption_state", id: "A-001", state: "confirmed" });
    const built = buildImproveRequest(makeRequest(), response, review);
    if (!built.ok) throw new Error("request");
    const text = formatImproveRequestPreview(built.request);
    expect(text).toContain("Q-001 (respondida): Is there a minimum order?");
    expect(text).toContain("Respuesta: No minimum.");
    expect(text).toContain("A-001 (confirmado): Discounts are rounded to cents.");
  });

  it("names unanswered and not-applicable questions as open", () => {
    const withPending = makeAnalysis({
      questions: [
        ...response.questions,
        { id: "Q-002", text: "Rounding?", sourceRef: { kind: "story" } },
        { id: "Q-003", text: "Currency?", sourceRef: { kind: "story" } },
      ],
    });
    const state = [answer, { type: "set_question_not_applicable", id: "Q-003", notApplicable: true } as const].reduce(
      (current, action) => applyReviewAction(current, withPending, action),
      createReviewState(withPending),
    );
    const built = buildImproveRequest(makeRequest(), withPending, state);
    if (!built.ok) throw new Error("request");
    const text = formatImproveRequestPreview(built.request);
    expect(text).toContain("Q-002 (sin respuesta): Rounding?");
    expect(text).toContain("Q-003 (no aplica): Currency?");
  });
});

describe("preview of the cases request (CH-27)", () => {
  it("counts the answers and open items that travel with the story", () => {
    const review = act(createReviewState(response), answer, answerProblem);
    const built = buildCasesRequest(makeRequest(), response, review, EMPTY_CHAIN, "provisional");
    if (!built.ok) throw new Error("request");
    expect(summarizeCasesRequest(built.request)).toMatchObject({
      closed: false,
      answered: 2,
      unanswered: 0,
      openItems: 0,
      undecidedAssumptions: 1,
    });
    expect(summarizeCasesRequest(makeRequest())).toBeNull();
  });
});

describe("review work on cases and where the next step lives", () => {
  it("sees a decision, a comment or an edit on a test case, and nothing else", () => {
    const withCases = makeCompleted();
    const fresh = createReviewState(withCases);
    expect(hasCaseReviewWork(fresh)).toBe(false);
    const decided = applyReviewAction(fresh, withCases, { type: "set_decision", kind: "finding", id: "F-001", decision: "approved" });
    expect(hasCaseReviewWork(decided)).toBe(false);
    const reviewedCase = applyReviewAction(fresh, withCases, { type: "set_decision", kind: "testCase", id: "TC-001", decision: "approved" });
    expect(hasCaseReviewWork(reviewedCase)).toBe(true);
  });

  it("points the progress line at the view where the action is", () => {
    const review = act(createReviewState(response), answer, answerProblem, confirmAssumption, reject("F-002"), reject("F-003"));
    expect(progressTarget(response, createReviewState(response), EMPTY_CHAIN)).toBe("questions");
    expect(progressTarget(response, review, EMPTY_CHAIN)).toBe("questions");
    expect(progressTarget(response, review, improved(review, [{ findingId: "F-001", status: "still_open" }]))).toBe("problems");
    expect(progressTarget(response, review, improved(review, [resolved("F-001")]))).toBe("test-cases");
  });
});

describe("CH-47, CH-49: the answers used and the note of an automatic closure", () => {
  const afterRoundOne = () => {
    const built = buildClarifiedRequest(
      makeRequest({ language: "es" }),
      response,
      act(createReviewState(response), answer, answerProblem),
    );
    if (!built.ok) throw new Error("clarified request");
    return built.request;
  };
  const minorOnly = () => act(createReviewState(response), answer, answerProblem, confirmAssumption, reject("F-003"));

  it("counts the answers of earlier rounds in the closure preview, never 0 when they exist", () => {
    const preview = buildClosurePreview(response, createReviewState(response), EMPTY_CHAIN, afterRoundOne());
    expect(preview).toMatchObject({ answeredQuestions: 0, earlierAnswers: 2, answersUsed: 2 });
  });

  it("adds the answers of the current round to those of the earlier ones", () => {
    const preview = buildClosurePreview(response, act(createReviewState(response), answer), EMPTY_CHAIN, afterRoundOne());
    expect(preview).toMatchObject({ answeredQuestions: 1, earlierAnswers: 2, answersUsed: 3 });
    expect(buildClosurePreview(response, act(createReviewState(response), answer), EMPTY_CHAIN, makeRequest())).toMatchObject({
      earlierAnswers: 0,
      answersUsed: 1,
    });
  });

  function automaticChain(closedBy: "manual" | "auto", closed = true) {
    const review = minorOnly();
    const base = improved(review, [resolved("F-001")]);
    const built = buildCasesRequest(afterRoundOne(), response, review, base, closed ? "closed" : "provisional");
    if (!built.ok) throw new Error("cases request");
    const chain: ChainState = { ...base, cases: { request: built.request, closed, closedBy, analysis: response, meta: makeVerify().meta } };
    return { review, chain };
  }

  it("builds the note for cases of an automatic closure: the sentence, the answers used and the accepted limitations", () => {
    const { review, chain } = automaticChain("auto");
    const note = buildAutomaticClosureNote(response, review, chain);
    expect(note).toMatchObject({
      text: "Los casos se generaron automáticamente porque no quedaban preguntas ni problemas abiertos.",
      // The answer to the question of the rejected F-003 is not applied any more (CH-53): 1 now, 2 earlier.
      answers: { current: 1, earlier: 2, total: 3 },
    });
    expect(note?.limitations).toEqual([{ kind: "minor_finding", findingId: "F-002", text: "Rounding is not defined." }]);
  });

  it("has no note for manual or provisional cases", () => {
    const manual = automaticChain("manual");
    expect(buildAutomaticClosureNote(response, manual.review, manual.chain)).toBeNull();
    const provisional = automaticChain("auto", false);
    expect(buildAutomaticClosureNote(response, provisional.review, provisional.chain)).toBeNull();
    expect(buildAutomaticClosureNote(response, createReviewState(response), EMPTY_CHAIN)).toBeNull();
  });
});
