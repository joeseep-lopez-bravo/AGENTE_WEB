import { gherkinCheckMessageEs, type CoverageItem, type ResponseMeta, type TestCase } from "@contract";

/**
 * The coverage items of the two-stage design (K-11): which item each case covers, whether the main flow has a case,
 * and the plain-Spanish reading of the checks the agent could not satisfy. Pure: the screens and the exports share it.
 */

export const MAIN_FLOW_COVERED_TEXT = "Flujo principal cubierto";
export const MAIN_FLOW_MISSING_TEXT = "Falta el flujo principal";
export const PARTIAL_COVERAGE_TITLE = "Cobertura parcial";
export const PARTIAL_COVERAGE_INTRO =
  "El agente no pudo completar todas las comprobaciones de cobertura, ni siquiera tras un intento de corrección. Revise estos puntos antes de confiar en los casos:";

export interface CoverageItemRow {
  readonly item: CoverageItem;
  /** Cases that cover the item, in the order of the response. */
  readonly testCaseIds: readonly string[];
}

export interface CoverageOverview {
  readonly rows: readonly CoverageItemRow[];
  readonly itemCount: number;
  /** Items with at least one case. */
  readonly coveredCount: number;
  /** `covered` when the main-flow item has a case; `missing` when it has none or there is no such item. */
  readonly mainFlow: "covered" | "missing";
  /** What the agent said: `unknown` when the response carries items but no summary. */
  readonly status: "complete" | "partial" | "unknown";
  /** The checks that failed, as the agent wrote them (`code: message`). */
  readonly failedChecks: readonly string[];
  /** The same checks as plain sentences, without repeats, for the person who reads the screen or the file. */
  readonly problems: readonly string[];
  readonly knowledgeVersion?: string;
  readonly knowledgeModules: readonly string[];
}

const GENERIC_CHECK_SENTENCE = "El agente señaló una comprobación de cobertura que esta pantalla no reconoce y que no se pudo cumplir.";

/** One sentence per check code the agent can report (validators of the two stages). */
const CHECK_SENTENCES: Readonly<Record<string, string>> = {
  main_flow_missing: "Falta el flujo principal de la historia: ningún elemento de cobertura lo representa.",
  main_flow_multiple: "El análisis marcó más de un flujo principal en la historia.",
  criterion_uncovered: "Hay criterios de aceptación sin ningún elemento de cobertura ni una brecha declarada.",
  criterion_declared_gap_but_testable: "Hay criterios con un valor o una regla concreta que el agente declaró como brecha en lugar de probarlos.",
  missing_signal_boundary: "La historia fija límites numéricos y no hay elementos de valores límite para ellos.",
  missing_signal_decision: "Varias reglas o condiciones deciden juntas un resultado y ningún elemento de tabla de decisión las cubre.",
  missing_signal_transition: "La historia describe estados o eventos y no hay elementos de transición.",
  duplicate_item_id: "Hay elementos de cobertura con el mismo identificador.",
  boundary_without_group: "Hay valores límite que no indican a qué límite pertenecen.",
  boundary_unpaired: "Hay límites a los que les falta uno de sus dos lados (el valor válido o el inválido).",
  technique_minimum: "Una técnica no llegó a su mínimo de elementos (por ejemplo, dos para partición o valores límite).",
  too_few_items: "Hay menos elementos de cobertura que criterios de aceptación.",
  too_many_items: "Hay más elementos de cobertura de los razonables para esta historia.",
  case_missing: "Hay elementos de cobertura sin su caso de prueba.",
  orphan_case: "Hay casos de prueba que no corresponden a ningún elemento de cobertura.",
  duplicate_case_id: "Hay casos de prueba con el mismo identificador.",
  duplicate_case_for_item: "Hay elementos de cobertura con más de un caso de prueba.",
  technique_mismatch: "Hay casos de prueba cuya técnica no coincide con la de su elemento de cobertura.",
  source_refs_outside_item: "Hay casos de prueba que citan fuentes distintas de las de su elemento de cobertura.",
};

const REPAIR_STAGE = /^targeted_repair_stage_([12])$/;
/** The code is the text before the first colon, in lower snake case. Anchored and linear: the agent's text can be long. */
const CODE_PREFIX = /^([a-z][a-z0-9_]{0,63})\s*:/;

/** The plain sentence for one entry of `meta.coverage.failedChecks`. An unknown or malformed entry gets a generic sentence. */
export function describeCoverageCheck(entry: string): string {
  const code = CODE_PREFIX.exec(entry)?.[1];
  if (code === undefined) {
    return GENERIC_CHECK_SENTENCE;
  }
  const stage = REPAIR_STAGE.exec(code)?.[1];
  if (stage !== undefined) {
    return stage === "1"
      ? "La corrección automática del análisis de pruebas (etapa 1) no se pudo completar."
      : "La corrección automática del diseño de los casos (etapa 2) no se pudo completar.";
  }
  return CHECK_SENTENCES[code] ?? gherkinCheckMessageEs(code) ?? GENERIC_CHECK_SENTENCE;
}

/** Plain sentences for a list of checks, each said once and in the order of the first appearance. */
export function describeCoverageChecks(entries: readonly string[]): string[] {
  return [...new Set(entries.map(describeCoverageCheck))];
}

/**
 * What the Cobertura view and the exports say about the coverage items. `null` when the response has none and no failed
 * check, which is every response of the single-call modes: nothing is shown and nothing is written for them.
 */
export function buildCoverageOverview(meta: ResponseMeta, testCases: readonly TestCase[]): CoverageOverview | null {
  const items = meta.coverageItems ?? [];
  const failedChecks = meta.coverage?.failedChecks ?? [];
  if (items.length === 0 && failedChecks.length === 0) {
    return null;
  }
  const rows = items.map((item): CoverageItemRow => ({
    item,
    testCaseIds: testCases.filter((testCase) => testCase.coverageItemId === item.id).map((testCase) => testCase.id),
  }));
  return {
    rows,
    itemCount: rows.length,
    coveredCount: rows.filter((row) => row.testCaseIds.length > 0).length,
    mainFlow: rows.some((row) => row.item.kind === "main_flow" && row.testCaseIds.length > 0) ? "covered" : "missing",
    status: meta.coverage?.status ?? "unknown",
    failedChecks,
    problems: describeCoverageChecks(failedChecks),
    ...(meta.knowledgeVersion === undefined ? {} : { knowledgeVersion: meta.knowledgeVersion }),
    knowledgeModules: meta.knowledgeModules ?? [],
  };
}

/** Where the coverage of a result lives: the response of the cases when there is one, else the response itself. */
export function coverageMetaOf(response: { readonly meta: ResponseMeta }, casesMeta: ResponseMeta | undefined): ResponseMeta {
  return casesMeta ?? response.meta;
}
