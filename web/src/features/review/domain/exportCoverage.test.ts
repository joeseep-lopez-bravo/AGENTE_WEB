import { describe, expect, it } from "vitest";
import type { CompletedResponse, CoverageItem, ResponseMeta } from "@contract";
import { EMPTY_CHAIN, mergeCases, reviewWithCases, type ChainState } from "./chain";
import { buildExportDocument, buildJsonExport, buildMarkdownExport, type ExportInput, type ExportScope } from "./export";
import { createReviewState, setDecision, type ReviewState } from "./reviewState";
import { parseSavedCases } from "./savedCases";
import { parseMarkdownCases } from "./savedCasesMarkdown";
import { makeAnalysis, makeCompleted, makeRequest, makeTestCase } from "../../../test/builders";

/**
 * K-11: both exports carry the coverage item and the risk of each case, the JSON carries the coverage summary, the
 * Markdown carries a "Cobertura" table, and the readers of the files take the item back. The results are built the way
 * the application builds them: the cases response is merged into the analysis, and its own `meta` is kept in the chain.
 */

const SENTINEL = "Zq7-SENTINEL-value";
const story = { kind: "story" } as const;
const ac1 = { kind: "acceptance_criterion", id: "AC-1" } as const;
const ac2 = { kind: "acceptance_criterion", id: "AC-2" } as const;

const ITEMS: readonly CoverageItem[] = [
  { id: "CI-001", sourceRefs: [story, ac1], technique: "acceptance_criteria_based", kind: "main_flow", description: "A shopper pays with a gold card | and gets 15% off", risk: "high" },
  { id: "CI-002", sourceRefs: [ac2], technique: "boundary_value_analysis", kind: "boundary", description: "Exactly 100.00 is the limit", risk: "medium", group: "limit of AC-2" },
  { id: "CI-003", sourceRefs: [ac2], technique: "boundary_value_analysis", kind: "boundary", description: "Just below 100.00 is not discounted", risk: "low", group: "limit of AC-2" },
];

const CASES_META: ResponseMeta = {
  model: "cases-model",
  attempts: 3,
  knowledgeVersion: "1.0.0",
  knowledgeModules: ["acceptance-criteria", "boundary-value-analysis"],
  coverageItems: [...ITEMS],
  coverage: {
    items: 3,
    covered: 2,
    mainFlowCovered: true,
    status: "partial",
    failedChecks: ["case_missing: CI-003 has no case", "something_new: SECRET-AGENT-TEXT", "targeted_repair_stage_2: the model did not answer"],
  },
};

function build(scope: ExportScope, options: { meta?: ResponseMeta; executionTestData?: ExportInput["executionTestData"] } = {}) {
  const request = makeRequest();
  const analysis: CompletedResponse = makeAnalysis();
  const cases: CompletedResponse = makeCompleted({
    mode: "cases",
    findings: [],
    questions: [],
    assumptions: [],
    coverageGaps: [],
    testCases: [
      makeTestCase("TC-001", { title: "Pays with a gold card", sourceRefs: [story, ac1], technique: "acceptance_criteria_based", coverageItemId: "CI-001", riskLevel: "high" }),
      makeTestCase("TC-002", { title: "Pays exactly 100.00", sourceRefs: [ac2], technique: "boundary_value_analysis", type: "boundary", coverageItemId: "CI-002", riskLevel: "medium" }),
    ],
    meta: options.meta ?? CASES_META,
  });
  const merged = mergeCases(analysis, cases);
  const chain: ChainState = { ...EMPTY_CHAIN, cases: { request, closed: true, closedBy: "manual", analysis, meta: cases.meta } };
  let review: ReviewState = reviewWithCases(createReviewState(analysis), merged);
  review = setDecision(review, "testCase", "TC-001", "approved");
  review = setDecision(review, "testCase", "TC-002", "approved");
  const input: ExportInput = {
    request,
    response: merged,
    review,
    reviewerName: "Ana Pérez",
    exportedAt: new Date(2026, 11, 17, 13, 30),
    scope,
    chain,
    ...(options.executionTestData === undefined ? {} : { executionTestData: options.executionTestData }),
  };
  return { input, merged };
}

describe("JSON export (K-11)", () => {
  it("keeps coverageItemId and riskLevel on every case, in both scopes", () => {
    for (const scope of ["full", "approved_test_cases"] as const) {
      const doc = JSON.parse(buildJsonExport(build(scope).input));
      expect(doc.testCases.map((testCase: { id: string; coverageItemId: string; riskLevel: string }) => [testCase.id, testCase.coverageItemId, testCase.riskLevel])).toEqual([
        ["TC-001", "CI-001", "high"],
        ["TC-002", "CI-002", "medium"],
      ]);
    }
  });

  it("writes the coverage summary and each item with the cases that cover it, from the meta of the cases response", () => {
    const { coverage } = buildExportDocument(build("full").input);
    expect(coverage).toMatchObject({ status: "partial", items: 3, covered: 2, mainFlowCovered: true, knowledgeVersion: "1.0.0", knowledgeModules: ["acceptance-criteria", "boundary-value-analysis"] });
    expect(coverage?.failedChecks).toEqual(CASES_META.coverage?.failedChecks);
    expect(coverage?.coverageItems.map((entry) => [entry.id, entry.testCaseIds])).toEqual([
      ["CI-001", ["TC-001"]],
      ["CI-002", ["TC-002"]],
      ["CI-003", []],
    ]);
    expect(coverage?.coverageItems[1]).toMatchObject({ kind: "boundary", technique: "boundary_value_analysis", risk: "medium", group: "limit of AC-2" });
  });

  it("leaves the coverage out of the approved-only scope: the cases carry their own item", () => {
    expect(buildExportDocument(build("approved_test_cases").input).coverage).toBeUndefined();
  });

  it("writes nothing new for a response without coverage items, so the older files are unchanged", () => {
    const doc = buildExportDocument(build("full", { meta: { model: "cases-model", attempts: 1 } }).input);
    expect(doc.coverage).toBeUndefined();
    expect("coverage" in JSON.parse(buildJsonExport(build("full", { meta: { model: "cases-model", attempts: 1 } }).input))).toBe(false);
  });
});

describe("Markdown export (K-11)", () => {
  it("adds an 'Elemento de cobertura' and a 'Riesgo' line to each case", () => {
    const md = buildMarkdownExport(build("full").input);
    const block = md.slice(md.indexOf("### TC-001"), md.indexOf("### TC-002"));
    expect(block).toContain("- Elemento de cobertura: CI-001\n- Riesgo: Alto\n");
    expect(md.slice(md.indexOf("### TC-002"))).toContain("- Elemento de cobertura: CI-002\n- Riesgo: Medio\n");
  });

  it("adds a 'Cobertura' section: state, main flow, counts, the checks in plain Spanish and one table row per item", () => {
    const md = buildMarkdownExport(build("full").input);
    const section = md.slice(md.indexOf("## Cobertura\n"));
    expect(section).toContain("- Estado: parcial");
    expect(section).toContain("- Flujo principal cubierto");
    expect(section).toContain("- Elementos de cobertura: 3, con caso de prueba: 2");
    expect(section).toContain("- Conocimiento usado (versión 1.0.0): acceptance-criteria, boundary-value-analysis");
    expect(section).toContain("Hay elementos de cobertura sin su caso de prueba.");
    expect(section).toContain("La corrección automática del diseño de los casos \\(etapa 2\\) no se pudo completar.");
    expect(section).toContain("| Elemento | Tipo | Técnica | Riesgo | Descripción | Casos de prueba |");
    expect(section).toContain("| CI-001 | Flujo principal | Basada en criterios de aceptación | Alto | A shopper pays with a gold card \\| and gets 15% off | TC-001 |");
    expect(section).toContain("| CI-003 | Valor límite | Análisis de valores límite | Bajo | Just below 100.00 is not discounted | (ninguno) |");
  });

  it("never copies the agent's text of an unknown check, only a generic sentence", () => {
    const md = buildMarkdownExport(build("full").input);
    expect(md).not.toContain("SECRET-AGENT-TEXT");
    expect(md).toContain("no reconoce");
  });

  it("says the main flow is missing when no case covers it", () => {
    const meta: ResponseMeta = { ...CASES_META, coverageItems: [{ ...ITEMS[0]!, id: "CI-009", kind: "acceptance", sourceRefs: [ac1] }, ITEMS[1]!, ITEMS[2]!] };
    const md = buildMarkdownExport(build("full", { meta }).input);
    expect(md).toContain("- Falta el flujo principal");
  });

  it("leaves the approved-only file with the case lines and no Cobertura section", () => {
    const md = buildMarkdownExport(build("approved_test_cases").input);
    expect(md).toContain("- Elemento de cobertura: CI-001");
    expect(md).not.toContain("## Cobertura");
  });

  it("writes no Cobertura section and no case line for a response without coverage", () => {
    const { input } = build("full", { meta: { model: "cases-model", attempts: 1 } });
    const plain = { ...input, response: { ...input.response, testCases: input.response.testCases.map(({ coverageItemId: _c, riskLevel: _r, ...rest }) => rest) } };
    const md = buildMarkdownExport(plain);
    expect(md).not.toContain("## Cobertura");
    expect(md).not.toContain("Elemento de cobertura");
    expect(md).not.toContain("- Riesgo:");
  });
});

describe("the readers of the files take the coverage item back (K-11)", () => {
  it("JSON: the approved cases come back with coverageItemId and riskLevel, and the new top-level coverage is ignored", () => {
    const result = parseSavedCases(buildJsonExport(build("full").input), "casos.json");
    expect(result.ok).toBe(true);
    const cases = result.ok ? result.load.cases : [];
    expect(cases.map((testCase) => [testCase.id, testCase.coverageItemId, testCase.riskLevel])).toEqual([
      ["TC-001", "CI-001", "high"],
      ["TC-002", "CI-002", "medium"],
    ]);
  });

  it("Markdown: the same, and the Cobertura table does not become cases or break the reading", () => {
    const md = buildMarkdownExport(build("full").input);
    const parsed = parseMarkdownCases(md);
    expect(parsed.blocks).toBe(2);
    expect(parsed.unreadable).toBe(0);
    expect(parsed.entries.map(({ testCase }) => [testCase.id, testCase.coverageItemId, testCase.riskLevel])).toEqual([
      ["TC-001", "CI-001", "high"],
      ["TC-002", "CI-002", "medium"],
    ]);
    const viaFile = parseSavedCases(md, "casos.md");
    expect(viaFile.ok && viaFile.load.cases.map((testCase) => testCase.coverageItemId)).toEqual(["CI-001", "CI-002"]);
  });

  it("Markdown: a value that is not an item id or a risk is ignored, the case still loads, and an unknown line is skipped", () => {
    const md = buildMarkdownExport(build("full").input)
      .replace("- Elemento de cobertura: CI-001", "- Elemento de cobertura: not-an-id")
      .replace("- Riesgo: Alto", "- Riesgo: Altísimo\n- Línea de una versión futura: algo");
    const parsed = parseMarkdownCases(md);
    expect(parsed.unreadable).toBe(0);
    const first = parsed.entries[0]!.testCase;
    expect(first.id).toBe("TC-001");
    expect(first.coverageItemId).toBeUndefined();
    expect(first.riskLevel).toBeUndefined();
  });

  it("an older file without these lines loads as before", () => {
    const md = buildMarkdownExport(build("full").input)
      .split("\n")
      .filter((line) => !line.startsWith("- Elemento de cobertura:") && !line.startsWith("- Riesgo:"))
      .join("\n");
    const parsed = parseMarkdownCases(md);
    expect(parsed.entries.map(({ testCase }) => testCase.coverageItemId)).toEqual([undefined, undefined]);
  });
});

describe("test data never reach the coverage (X-27, K-11)", () => {
  const data = [{ name: "contrasena", value: SENTINEL }];

  it("is absent from every export when the data were not asked for", () => {
    for (const scope of ["full", "approved_test_cases"] as const) {
      const { input } = build(scope);
      expect(buildJsonExport(input)).not.toContain(SENTINEL);
      expect(buildMarkdownExport(input)).not.toContain(SENTINEL);
    }
  });

  it("appears only in its own section when asked for: not in the coverage, the case lines or the table", () => {
    const { input } = build("full", { executionTestData: data });
    const doc = JSON.parse(buildJsonExport(input));
    const { executionTestData: _data, executionTestDataNotice: _notice, ...rest } = doc;
    expect(JSON.stringify(rest)).not.toContain(SENTINEL);
    expect(JSON.stringify(doc.coverage)).not.toContain(SENTINEL);
    const md = buildMarkdownExport(input);
    const at = md.indexOf("## Datos de prueba de la ejecución");
    expect(at).toBeGreaterThan(md.indexOf("## Cobertura"));
    expect(md.slice(0, at)).not.toContain(SENTINEL);
    expect(md.slice(at)).toContain(SENTINEL);
  });
});
