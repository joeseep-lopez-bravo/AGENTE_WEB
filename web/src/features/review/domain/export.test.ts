import { describe, expect, it } from "vitest";
import { CONTRACT_VERSION } from "@contract";
import {
  buildExportDocument,
  buildJsonExport,
  buildMarkdownExport,
  escapeMarkdown,
  escapeMarkdownQuote,
  exportFileName,
  type ExportInput,
} from "./export";
import {
  applyBulkDecision,
  applyReviewAction,
  createReviewState,
  setAssumptionCorrection,
  setAssumptionState,
  setComment,
  setDecision,
  setQuestionAnswer,
  setQuestionNotApplicable,
} from "./reviewState";
import { makeAnalysis, makeCompleted, makeImproved, makeRequest, makeTestCase, makeVerify } from "../../../test/builders";
import { EMPTY_CHAIN, identifyNewProblems, improvementBasis, mergeCases, reviewWithCases, type ChainState } from "./chain";
import { closureFingerprint } from "./closure";

// Built from local time on purpose: the header date is the exporter's local date, whatever the machine's zone.
const exportedAt = new Date(2026, 11, 17, 13, 30);

function input(overrides: Partial<ExportInput> = {}): ExportInput {
  const response = overrides.response ?? makeCompleted();
  return {
    request: makeRequest(),
    response,
    review: createReviewState(response),
    reviewerName: "Ana Pérez",
    exportedAt,
    scope: "full",
    ...overrides,
  };
}

function reviewed(): ExportInput {
  const response = makeCompleted();
  let review = createReviewState(response);
  review = setDecision(review, "testCase", "TC-001", "approved");
  review = setComment(review, "testCase", "TC-001", "Looks right.");
  review = setDecision(review, "testCase", "TC-002", "rejected");
  review = setDecision(review, "finding", "F-001", "approved");
  review = setComment(review, "finding", "F-001", "Ask the PO.");
  return input({ response, review });
}

describe("JSON export (W-20, W-21)", () => {
  it("is valid JSON with the required header", () => {
    const doc = JSON.parse(buildJsonExport(reviewed()));
    expect(doc.header).toMatchObject({
      reviewer: "Ana Pérez",
      date: "2026-12-17",
      exportedAt: exportedAt.toISOString(),
      model: "test-model",
      contractVersion: CONTRACT_VERSION,
      dataClassification: "synthetic",
      aiGenerated: true,
      reviewedByHuman: false,
      scope: "full",
    });
    expect(doc.header.reviewProgress.decided).toBe(3);
    expect(doc.header.reviewProgress.total).toBe(doc.findings.length + doc.testCases.length);
    expect(doc.header.statement).toContain("generado por IA");
    expect(doc.header.statement).toContain("Ana Pérez");
  });

  it("records the state and comment of every item", () => {
    const doc = JSON.parse(buildJsonExport(reviewed()));
    const tc = (id: string) => doc.testCases.find((t: { id: string }) => t.id === id);
    const finding = (id: string) => doc.findings.find((f: { id: string }) => f.id === id);
    expect(tc("TC-001").review).toMatchObject({ decision: "approved", comment: "Looks right." });
    expect(tc("TC-002").review).toMatchObject({ decision: "rejected", comment: "" });
    expect(tc("TC-003").review).toMatchObject({ decision: "pending" });
    expect(finding("F-001").review).toEqual({ decision: "approved", comment: "Ask the PO." });
    expect(doc.counts.testCases).toEqual({ pending: 1, approved: 1, rejected: 1, total: 3 });
    expect(doc.testCases).toHaveLength(3);
    expect(doc.findings).toHaveLength(3);
  });

  it("states that the reviewer was not named when the name is blank", () => {
    const doc = JSON.parse(buildJsonExport({ ...reviewed(), reviewerName: "   " }));
    expect(doc.header.reviewer).toBeNull();
    expect(doc.header.statement).toContain("sin nombre indicado");
  });

  it("exports approved test cases only, with just the assumptions they use", () => {
    const response = makeCompleted();
    let review = createReviewState(response);
    review = setDecision(review, "testCase", "TC-002", "approved");
    const doc = JSON.parse(buildJsonExport(input({ response, review, scope: "approved_test_cases" })));
    expect(doc.header.scope).toBe("approved_test_cases");
    expect(doc.testCases.map((t: { id: string }) => t.id)).toEqual(["TC-002"]);
    expect(doc.assumptions.map((a: { id: string }) => a.id)).toEqual(["A-001"]);
    expect(doc).not.toHaveProperty("findings");
    expect(doc).not.toHaveProperty("coverageGaps");

    const none = JSON.parse(
      buildJsonExport(input({ scope: "approved_test_cases" })),
    );
    expect(none.testCases).toEqual([]);
    expect(none.assumptions).toEqual([]);
  });

  it("exports the edited version and keeps the original", () => {
    const response = makeCompleted();
    const review = applyReviewAction(createReviewState(response), response, {
      type: "edit_test_case",
      id: "TC-001",
      patch: { title: "Edited title" },
    });
    const doc = buildExportDocument(input({ response, review }));
    const edited = doc.testCases.find((t) => t.id === "TC-001");
    expect(edited?.title).toBe("Edited title");
    expect(edited?.review.edited).toBe(true);
    expect(edited?.review.original?.title).toBe("Case TC-001");
    expect(doc.testCases.find((t) => t.id === "TC-002")?.review.original).toBeNull();
  });
});

describe("Markdown export (W-20, W-21)", () => {
  it("includes the header, states and comments", () => {
    const md = buildMarkdownExport(reviewed());
    expect(md).toContain("Revisor: Ana Pérez");
    expect(md).toContain("Fecha: 2026-12-17");
    expect(md).toContain("Modelo: test-model");
    expect(md).toContain(`Versión del contrato: ${CONTRACT_VERSION}`);
    expect(md).toContain("Clasificación de datos: sintéticos");
    expect(md).toContain("Revisión parcial por Ana Pérez");
    expect(md).toContain("### TC-001");
    expect(md).toContain("Estado de la revisión: **Aprobado**");
    expect(md).toContain("Comentario: Looks right.");
    expect(md).toContain("Estado de la revisión: **Rechazado**");
    expect(md).toContain("Estado de la revisión: **Pendiente**");
    expect(md).toContain("Comentario: Ask the PO.");
  });

  it("shows an unknown expected result as explicitly unknown with its missing information", () => {
    const response = makeCompleted({
      testCases: [
        makeTestCase("TC-001", { expectedResult: null, missingInformation: ["Rounding rule."] }),
      ],
      assumptions: [],
    });
    const md = buildMarkdownExport(input({ response }));
    expect(md).toContain("Resultado esperado: **desconocido**");
    expect(md).toContain("Rounding rule.");
  });

  it("exports only approved test cases when asked", () => {
    const response = makeCompleted();
    const review = setDecision(createReviewState(response), "testCase", "TC-001", "approved");
    const md = buildMarkdownExport(input({ response, review, scope: "approved_test_cases" }));
    expect(md).toContain("### TC-001");
    expect(md).not.toContain("### TC-002");
    expect(md).not.toContain("## Hallazgos");
    expect(md).toContain("solo casos de prueba aprobados");
  });

  it("escapes Markdown and HTML-like content from untrusted fields", () => {
    const hostile = "<script>alert(1)</script> [click](http://evil.test) **bold** `code` | cell";
    const response = makeCompleted({
      findings: [
        {
          id: "F-001",
          severity: "major",
          category: "incomplete",
          sourceRef: { kind: "story" },
          quote: hostile,
          explanation: hostile,
        },
      ],
      testCases: [makeTestCase("TC-001", { title: hostile, steps: [hostile] })],
    });
    const request = makeRequest({ title: hostile, story: `# heading\n- item\n${hostile}` });
    const review = setComment(createReviewState(response), "testCase", "TC-001", hostile);
    const md = buildMarkdownExport(input({ request, response, review, reviewerName: hostile }));

    expect(md).not.toContain("<script>");
    expect(md).not.toContain("[click](");
    expect(md).not.toContain("**bold**");
    expect(md).toContain("\\<script\\>alert\\(1\\)\\</script\\>");
    expect(md).toContain("\\[click\\]\\(http://evil.test\\)");
    expect(md).toContain("\\*\\*bold\\*\\*");
    expect(md).toContain("\\`code\\`");
    expect(md).toContain("\\| cell");
    expect(md).not.toMatch(/^# heading/m);
    expect(md).not.toMatch(/^- item/m);
  });
});

describe("escapeMarkdown", () => {
  it("escapes special characters and neutralizes block starters", () => {
    expect(escapeMarkdown("a_b*c")).toBe("a\\_b\\*c");
    expect(escapeMarkdown("# title")).toBe("\\# title");
    expect(escapeMarkdown("- item")).toBe("\\- item");
    expect(escapeMarkdown("1. first")).toBe("1\\. first");
    expect(escapeMarkdown("a & b")).toBe("a \\& b");
  });

  it("collapses line breaks so text cannot open a new block", () => {
    expect(escapeMarkdown("line one\n# heading")).toBe("line one \\# heading");
  });

  it("escapes every line of a quote block", () => {
    expect(escapeMarkdownQuote("a\n\n- b")).toBe("> a\n>\n> \\- b");
  });

  it("leaves ordinary text and numbers readable", () => {
    expect(escapeMarkdown("Gold members get 15.50 off")).toBe("Gold members get 15.50 off");
  });
});

describe("exportFileName", () => {
  it("builds a dated name per format and scope", () => {
    expect(exportFileName("md", "full", exportedAt)).toBe("revision-qa-2026-12-17.md");
    expect(exportFileName("json", "approved_test_cases", exportedAt)).toBe(
      "revision-qa-2026-12-17-casos-aprobados.json",
    );
  });
});

describe("the statement follows the review progress", () => {
  const decideAll = (review: ReturnType<typeof createReviewState>, response: ReturnType<typeof makeCompleted>) =>
    applyBulkDecision(
      applyBulkDecision(review, "finding", response.findings.map((finding) => finding.id), "approved"),
      "testCase",
      response.testCases.map((testCase) => testCase.id),
      "rejected",
    );

  it("does not claim a human review when nothing has been decided", () => {
    const doc = buildExportDocument(input());
    expect(doc.header.statement).toContain("sin revisión humana");
    expect(doc.header.statement).not.toMatch(/revisado por/);
    expect(doc.header.reviewedByHuman).toBe(false);
    expect(doc.header.reviewProgress.decided).toBe(0);
  });

  it("reports a partial review with its counts and the reviewer", () => {
    const doc = buildExportDocument(reviewed());
    expect(doc.header.statement).toContain("Revisión parcial");
    expect(doc.header.statement).toContain("Ana Pérez");
    expect(doc.header.statement).toContain(`3 de ${doc.header.reviewProgress.total}`);
    expect(doc.header.reviewedByHuman).toBe(false);
  });

  it("says reviewed only once every item has a decision", () => {
    const response = makeCompleted();
    const doc = buildExportDocument(input({ response, review: decideAll(createReviewState(response), response) }));
    expect(doc.header.statement).toContain("revisado por Ana Pérez");
    expect(doc.header.reviewedByHuman).toBe(true);
  });

  it("names the exporter as unnamed instead of leaving the reviewer blank", () => {
    const response = makeCompleted();
    const doc = buildExportDocument(
      input({ response, reviewerName: "  ", review: decideAll(createReviewState(response), response) }),
    );
    expect(doc.header.statement).toContain("sin nombre indicado");
    expect(doc.header.reviewer).toBeNull();
  });

  it("has nothing to review when the response has no findings and no cases", () => {
    const response = { ...makeCompleted(), findings: [], testCases: [] };
    const doc = buildExportDocument(input({ response, review: createReviewState(response) }));
    expect(doc.header.statement).toContain("No hay elementos que revisar");
    expect(doc.header.reviewedByHuman).toBe(false);
  });

  it("writes the statement in Markdown without stray backslashes", () => {
    expect(buildMarkdownExport(input())).not.toMatch(/\\[()]/);
  });
});

describe("the date of the export", () => {
  it("is the local date, not the UTC date, for the header and the file name", () => {
    const lateEvening = new Date(2026, 11, 17, 23, 30);
    const doc = buildExportDocument(input({ exportedAt: lateEvening }));

    expect(doc.header.date).toBe("2026-12-17");
    expect(doc.header.exportedAt).toBe(lateEvening.toISOString());
    expect(exportFileName("md", "full", lateEvening)).toBe("revision-qa-2026-12-17.md");
  });
});

describe("W-20: questions and assumptions in the export", () => {
  const questionsResponse = makeCompleted({
    questions: [
      { id: "Q-001", text: "Is there a minimum order?", sourceRef: { kind: "acceptance_criterion", id: "AC-1" } },
      { id: "Q-002", text: "What is the rounding rule?", sourceRef: { kind: "story" } },
      { id: "Q-003", text: "Who owns the coupon catalog?", sourceRef: { kind: "story" } },
    ],
  });

  function withAnswers(): ExportInput {
    const response = questionsResponse;
    let review = createReviewState(response);
    review = setQuestionAnswer(review, "Q-001", "No minimum.");
    review = setQuestionNotApplicable(review, "Q-002", true);
    review = setAssumptionState(review, "A-001", "incorrect");
    review = setAssumptionCorrection(review, "A-001", "Round up to the next cent.");
    return input({ response, review });
  }

  it("W-20: the JSON carries every question with its status, answer, source and linked finding", () => {
    const doc = JSON.parse(buildJsonExport(withAnswers()));
    expect(doc.questions).toEqual([
      {
        id: "Q-001",
        text: "Is there a minimum order?",
        sourceRef: { kind: "acceptance_criterion", id: "AC-1" },
        findingId: "F-001",
        status: "answered",
        answer: "No minimum.",
        contractId: "Q-001",
        origin: "agent_list",
      },
      {
        id: "Q-002",
        text: "What is the rounding rule?",
        sourceRef: { kind: "story" },
        findingId: null,
        status: "not_applicable",
        answer: "",
        contractId: "Q-002",
        origin: "agent_list",
      },
      {
        id: "Q-003",
        text: "Who owns the coupon catalog?",
        sourceRef: { kind: "story" },
        findingId: null,
        status: "pending",
        answer: "",
        contractId: "Q-003",
        origin: "agent_list",
      },
      {
        id: "Q-F-003",
        text: "Conflicts with the story.",
        sourceRef: { kind: "acceptance_criterion", id: "AC-2" },
        findingId: "F-003",
        status: "pending",
        answer: "",
        contractId: "Q-004",
        origin: "finding_without_question",
      },
    ]);
    expect(doc.counts.questions).toEqual({ pending: 2, answered: 1, notApplicable: 1, total: 4 });
  });

  it("W-20, W-36: the JSON carries the confirmation state and correction of each assumption", () => {
    const doc = JSON.parse(buildJsonExport(withAnswers()));
    expect(doc.assumptions).toEqual([
      {
        id: "A-001",
        statement: "Discounts are rounded to cents.",
        sourceRef: { kind: "story" },
        review: { state: "incorrect", correction: "Round up to the next cent." },
      },
    ]);
    expect(doc.counts.assumptions).toEqual({ unreviewed: 0, confirmed: 0, incorrect: 1, total: 1 });
  });

  it("W-20: the Markdown lists each question with its status and answer", () => {
    const md = buildMarkdownExport(withAnswers());
    expect(md).toContain("## Preguntas");
    expect(md).toContain("- Q-001 (Fuente: AC-1, hallazgo F-001): Is there a minimum order?");
    expect(md).toContain("  - Estado: **Respondida**");
    expect(md).toContain("  - Respuesta: No minimum.");
    expect(md).toContain("  - Estado: **No aplica**");
    expect(md).toContain("  - Estado: **Pendiente**");
    expect(md).toContain("  - Respuesta: (sin respuesta)");
    expect(md).toContain("- Preguntas: 1 respondidas, 1 no aplican, 2 pendientes (de 4)");
    expect(md).toContain("- Q-F-003 (Problema sin pregunta, Fuente: AC-2, hallazgo F-003): Conflicts with the story.");
  });

  it("W-20, W-36: the Markdown lists the confirmation of each assumption and the correction", () => {
    const md = buildMarkdownExport(withAnswers());
    expect(md).toContain("- A-001 (Historia): Discounts are rounded to cents.");
    expect(md).toContain("  - Confirmación: **Incorrecto**");
    expect(md).toContain("  - Corrección: Round up to the next cent.");
  });

  it("W-36: an unreviewed assumption says so and has no correction line", () => {
    const md = buildMarkdownExport(input());
    expect(md).toContain("  - Confirmación: **Sin revisar**");
    expect(md).not.toContain("Corrección:");
  });

  it("W-20: escapes answers and corrections in the Markdown", () => {
    const hostile = "<script>alert(1)</script> [x](http://evil.test)\n# heading\n- item";
    let review = createReviewState(questionsResponse);
    review = setQuestionAnswer(review, "Q-001", hostile);
    review = setAssumptionState(review, "A-001", "incorrect");
    review = setAssumptionCorrection(review, "A-001", hostile);
    const md = buildMarkdownExport(input({ response: questionsResponse, review }));
    expect(md).not.toContain("<script>");
    expect(md).not.toContain("[x](");
    expect(md).not.toMatch(/^# heading/m);
    expect(md).not.toMatch(/^- item/m);
    expect(md).toContain("\\<script\\>");
  });

  it("CH-54 (was W-21): answering a question counts its problem as reviewed, and the statement follows the progress", () => {
    const before = buildExportDocument(input({ response: questionsResponse }));
    const after = buildExportDocument(withAnswers());
    expect(after.header.reviewProgress.total).toBe(before.header.reviewProgress.total);
    expect(after.header.reviewProgress.decided).toBeGreaterThan(before.header.reviewProgress.decided);
    expect(after.header.statement).not.toBe(before.header.statement);
  });

  it("W-20: the approved-only export has no questions but keeps the confirmation of the assumptions it uses", () => {
    const base = withAnswers();
    const review = setDecision(base.review, "testCase", "TC-002", "approved");
    const doc = JSON.parse(buildJsonExport({ ...base, review, scope: "approved_test_cases" }));
    expect(doc).not.toHaveProperty("questions");
    expect(doc.counts).not.toHaveProperty("questions");
    expect(doc.assumptions).toHaveLength(1);
    expect(doc.assumptions[0].review).toEqual({ state: "incorrect", correction: "Round up to the next cent." });
    const md = buildMarkdownExport({ ...base, review, scope: "approved_test_cases" });
    expect(md).not.toContain("## Preguntas");
  });
});

describe("W-35: the export mentions the round", () => {
  it("W-35: the JSON header always carries the round, 1 by default", () => {
    expect(buildExportDocument(input()).header.round).toBe(1);
    expect(buildExportDocument(input({ round: 3 })).header.round).toBe(3);
  });

  it("W-35: the Markdown mentions the round only after the first one", () => {
    expect(buildMarkdownExport(input())).not.toContain("Ronda de revisión");
    expect(buildMarkdownExport(input({ round: 2 }))).toContain("- Ronda de revisión: 2");
  });
});

describe("chain export (CH-16, CH-18, CH-24, CH-28)", () => {
  const analysis = makeAnalysis({
    questions: [
      ...makeCompleted().questions,
      { id: "Q-002", text: "Who owns the coupon catalog?", sourceRef: { kind: "story" } },
    ],
  });

  function chainInput(options: { verified?: boolean; confirmed?: boolean; provisional?: boolean | null; closedBy?: "manual" | "auto" } = {}) {
    let review = createReviewState(analysis);
    review = applyReviewAction(review, analysis, { type: "set_answer", id: "Q-001", answer: "No minimum." });
    review = applyReviewAction(review, analysis, { type: "set_question_not_applicable", id: "Q-002", notApplicable: true });
    let chain: ChainState = {
      ...EMPTY_CHAIN,
      improvement: {
        improved: makeImproved({ openItems: [{ sourceId: "Q-002", text: "Who owns the catalog?" }] }),
        basis: improvementBasis(analysis, EMPTY_CHAIN, review),
        verification:
          options.verified === false
            ? { status: "unverified", error: { code: "timeout", message: "Verification took too long.", retryable: true } }
            : {
                status: "verified",
                verdicts: [{ findingId: "F-001", status: "resolved", quote: "with no minimum order" }],
                newProblems: identifyNewProblems([{ severity: "minor", explanation: "Rounding is open.", quote: "15% off" }]),
                meta: makeVerify().meta,
              },
      },
    };
    let response = analysis;
    if (options.confirmed === true) {
      chain = { ...chain, confirmedClosure: closureFingerprint(analysis, review, chain) };
    }
    if (options.provisional !== null && options.provisional !== undefined) {
      const cases = makeCompleted({
        mode: "cases",
        findings: [],
        questions: [],
        testCases: [
          options.provisional
            ? makeTestCase("TC-001", { provisional: true, dependsOn: ["Q-001", "A-001"], assumptionIds: ["A-001"] })
            : makeTestCase("TC-001"),
        ],
      });
      response = mergeCases(analysis, cases);
      review = reviewWithCases(review, response);
      chain = {
        ...chain,
        cases: { request: makeRequest(), closed: !options.provisional, closedBy: options.closedBy ?? "manual", analysis, meta: cases.meta },
      };
    }
    return input({ response, review, chain });
  }

  it("without cases the Markdown says so and has no coverage section", () => {
    const markdown = buildMarkdownExport(chainInput());
    expect(markdown).toContain("Casos de prueba: sin generar");
    expect(markdown).toContain("(todavía no se han generado");
    expect(markdown).not.toContain("## Brechas de cobertura");
    expect(JSON.parse(buildJsonExport(chainInput())).header.casesStatus).toBe("none");
  });

  it("exports the improved story as a proposal with changes, open items and verification", () => {
    const markdown = buildMarkdownExport(chainInput());
    expect(markdown).toContain("## Historia mejorada");
    expect(markdown).toContain("Propuesta pendiente de revisión humana");
    expect(markdown).toContain("1 de 1 problema resuelto, 1 nuevo, 0 sin resolver");
    expect(markdown).toContain("Aplica su respuesta a Q-001");
    expect(markdown).toContain("Sigue sin decidir");
    expect(markdown).toContain("Q-002: Who owns the catalog?");
    expect(markdown).toContain("F-001: Resuelto. Cita: with no minimum order");
    expect(markdown).toContain("NP-001 (Menor, Pendiente)");

    const doc = JSON.parse(buildJsonExport(chainInput()));
    expect(doc.improvedStory).toMatchObject({ status: "proposed", reviewedByHuman: false, upToDate: true });
    expect(doc.improvedStory.changes[0]).toMatchObject({ kind: "answer", sourceId: "Q-001", description: "Aplica su respuesta a Q-001" });
    expect(doc.verification).toMatchObject({ status: "verified", error: null });
  });

  it("flags a failed verification as not verified with its error", () => {
    const markdown = buildMarkdownExport(chainInput({ verified: false }));
    expect(markdown).toContain("No verificada: Verification took too long.");
    expect(markdown).not.toContain("### Problemas nuevos");
    expect(JSON.parse(buildJsonExport(chainInput({ verified: false }))).verification).toMatchObject({
      status: "unverified",
      error: { code: "timeout" },
    });
  });

  it("reports the closure: open, confirmed, and the accepted limitations", () => {
    expect(buildMarkdownExport(chainInput())).toContain("Estado: **abierta**");
    const doc = JSON.parse(buildJsonExport(chainInput({ confirmed: true })));
    expect(doc.closure.acceptedLimitations).toEqual([
      { kind: "not_applicable_question", questionId: "Q-002", text: "Who owns the coupon catalog?", findingIds: [] },
      { kind: "minor_finding", findingId: "F-002", text: "Rounding is not defined." },
    ]);
    expect(doc.closure.confirmed).toBe(true);
    expect(JSON.parse(buildJsonExport(chainInput())).closure.confirmed).toBe(false);
  });

  it("CH-49: marks the closure as automatic or manual, in Markdown and JSON", () => {
    const auto = chainInput({ provisional: false, closedBy: "auto" });
    expect(buildMarkdownExport(auto)).toContain("- Cierre: automático");
    expect(JSON.parse(buildJsonExport(auto)).closure.by).toBe("auto");

    const manual = chainInput({ provisional: false, closedBy: "manual" });
    expect(buildMarkdownExport(manual)).toContain("- Cierre: manual");
    expect(JSON.parse(buildJsonExport(manual)).closure.by).toBe("manual");
  });

  it("CH-49: says nothing about who closed a story that was never closed, and a human confirmation alone is manual", () => {
    expect(buildMarkdownExport(chainInput())).not.toContain("Cierre:");
    expect(JSON.parse(buildJsonExport(chainInput())).closure).not.toHaveProperty("by");
    expect(JSON.parse(buildJsonExport(chainInput({ confirmed: true }))).closure.by).toBe("manual");
    expect(JSON.parse(buildJsonExport(chainInput({ provisional: true }))).closure).not.toHaveProperty("by");
  });

  it("CH-35: lists an open minor finding as an accepted limitation, apart from the No aplica points", () => {
    const markdown = buildMarkdownExport(chainInput());
    expect(markdown).toContain("Limitaciones aceptadas (preguntas marcadas como no aplica):");
    expect(markdown).toContain("- Q-002: Who owns the coupon catalog?");
    expect(markdown).toContain("Limitaciones aceptadas (observaciones menores sin resolver):");
    expect(markdown).toContain("- Observación menor F-002: Rounding is not defined.");
    expect(markdown).not.toContain("Observación menor Q-002");
  });

  it("CH-35: escapes the text of a minor finding in Markdown", () => {
    const hostile = makeAnalysis({
      findings: [{ ...makeCompleted().findings[1]!, explanation: "<script>alert(1)</script> [x](javascript:1)" }],
      questions: [],
      assumptions: [],
    });
    const review = createReviewState(hostile);
    const markdown = buildMarkdownExport(input({ response: hostile, review, chain: EMPTY_CHAIN }));
    expect(markdown).not.toContain("<script>");
    expect(markdown).toContain("Observación menor F-002:");
  });

  it("marks provisional cases and what they depend on, in Markdown and JSON; closed cases carry no label", () => {
    const provisional = chainInput({ provisional: true });
    const markdown = buildMarkdownExport(provisional);
    expect(markdown).toContain("**Provisional**");
    expect(markdown).toContain("Depende de: Q-001, A-001");
    expect(markdown).toContain("Casos de prueba (provisionales)");
    const doc = JSON.parse(buildJsonExport(provisional));
    expect(doc.header.casesStatus).toBe("provisional");
    expect(doc.testCases[0]).toMatchObject({ provisional: true, dependsOn: ["Q-001", "A-001"] });

    const closed = buildMarkdownExport(chainInput({ provisional: false }));
    expect(closed).not.toContain("Provisional");
    expect(closed).toContain("derivaron de la historia mejorada");
  });

  it("the approved-only export keeps the provisional mark and leaves out the improvement", () => {
    const base = chainInput({ provisional: true });
    const review = applyReviewAction(base.review, base.response, { type: "set_decision", kind: "testCase", id: "TC-001", decision: "approved" });
    const scoped = { ...base, review, scope: "approved_test_cases" as const };
    const doc = JSON.parse(buildJsonExport(scoped));
    expect(doc.improvedStory).toBeUndefined();
    expect(doc.closure).toBeUndefined();
    expect(doc.testCases[0]).toMatchObject({ provisional: true });
    expect(buildMarkdownExport(scoped)).toContain("**Provisional**");
  });

  it("the human review statement follows the findings and cases that were decided or answered, not the chain", () => {
    const doc = JSON.parse(buildJsonExport(chainInput()));
    expect(doc.header.reviewedByHuman).toBe(false);
    // CH-54: F-001 has its question answered, so it counts as reviewed; nothing else was decided.
    expect(doc.header.reviewProgress).toEqual({ decided: 1, total: 3 });
  });
});

describe("the model of each stage in the export (M-08)", () => {
  const meta = (model: string) => ({ model, attempts: 1 });
  const analysis = makeAnalysis({ meta: meta("model-a") });

  function staged(options: { verified?: boolean; cases?: boolean } = {}) {
    const review = createReviewState(analysis);
    let chain: ChainState = {
      ...EMPTY_CHAIN,
      improvement: {
        improved: makeImproved({ meta: meta("model-b") }),
        basis: improvementBasis(analysis, EMPTY_CHAIN, review),
        verification:
          options.verified === false
            ? { status: "unverified", error: { code: "timeout", message: "Too long.", retryable: true } }
            : { status: "verified", verdicts: [], newProblems: [], meta: meta("model-c") },
      },
    };
    let response = analysis;
    if (options.cases === true) {
      const cases = makeCompleted({ mode: "cases", findings: [], questions: [], meta: meta("model-d") });
      response = mergeCases(analysis, cases);
      chain = { ...chain, cases: { request: makeRequest(), closed: false, closedBy: "manual", analysis, meta: cases.meta } };
    }
    return input({ response, review: createReviewState(response), chain });
  }

  it("names the model of the analysis, the improvement, the verification and the cases", () => {
    const doc = JSON.parse(buildJsonExport(staged({ cases: true })));
    expect(doc.header.model).toBe("model-a");
    expect(doc.header.models).toEqual({ analysis: "model-a", improvement: "model-b", verification: "model-c", cases: "model-d" });

    const markdown = buildMarkdownExport(staged({ cases: true }));
    expect(markdown).toContain("- Modelo: model-a");
    expect(markdown).toContain("- Modelo de la mejora: model-b");
    expect(markdown).toContain("- Modelo de la verificación: model-c");
    expect(markdown).toContain("- Modelo de los casos: model-d");
  });

  it("lists only the stages that exist: an analysis alone, and a verification that did not complete", () => {
    expect(JSON.parse(buildJsonExport(input({ response: analysis }))).header.models).toEqual({ analysis: "model-a" });
    expect(JSON.parse(buildJsonExport(staged({ verified: false }))).header.models).toEqual({
      analysis: "model-a",
      improvement: "model-b",
    });
    const markdown = buildMarkdownExport(input({ response: analysis }));
    expect(markdown).not.toContain("Modelo de la mejora");
    expect(markdown).not.toContain("Modelo de los casos");
  });

  it("escapes a model id in Markdown like any other text", () => {
    const markdown = buildMarkdownExport(input({ response: makeAnalysis({ meta: meta("model_a*") }) }));
    expect(markdown).toContain("- Modelo: model\\_a\\*");
  });
});
