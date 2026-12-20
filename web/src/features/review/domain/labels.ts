import type {
  CompletedResponse,
  CoverageItem,
  ErrorCode,
  Finding,
  SourceRef,
  TestCase,
} from "@contract";
import type { AssumptionState, QuestionStatus } from "./questions";
import type { ReviewDecision } from "./reviewState";

/** Spanish UI copy for contract enums. Shared by the screens and the exports. */

export const DECISION_LABEL: Readonly<Record<ReviewDecision, string>> = {
  pending: "Pendiente",
  approved: "Aprobado",
  rejected: "Rechazado",
};

/** Names of the result views (W-09 to W-13, CH-13). */
export const VIEW_LABEL = {
  problems: "Problemas",
  questions: "Preguntas",
  improved: "Historia mejorada",
  testCases: "Casos de prueba",
  coverage: "Cobertura",
} as const;

/** The same names keyed by the id the result screen gives each view. */
export const RESULT_VIEW_LABEL = {
  problems: VIEW_LABEL.problems,
  questions: VIEW_LABEL.questions,
  improved: VIEW_LABEL.improved,
  "test-cases": VIEW_LABEL.testCases,
  coverage: VIEW_LABEL.coverage,
} as const;

/** Labels of the four header counts (W-09). */
export const COUNT_LABEL = {
  problems: "Problemas",
  questions: "Preguntas",
  testCases: "Casos de prueba",
  criteriaWithoutTest: "Criterios sin prueba",
} as const;

/** Short action and state words used across the result views. */
export const ACTION_LABEL = {
  undo: "Deshacer",
  noTest: "Sin prueba",
} as const;

export const QUESTION_STATUS_LABEL: Readonly<Record<QuestionStatus, string>> = {
  pending: "Pendiente",
  answered: "Respondida",
  not_applicable: "No aplica",
  discarded: "Descartada",
};

/**
 * Decision labels of a problem (CH-50, CH-55): a problem is discarded or pending. "Aprobado" exists only for an
 * older file that carries an approved problem; the interface never produces it.
 */
export const FINDING_DECISION_LABEL: Readonly<Record<ReviewDecision, string>> = {
  pending: "Pendiente",
  approved: "Aprobado",
  rejected: "Descartado",
};

/** Kind label of a blocker or major finding that carries no question and is resolved in the Questions tab (CH-44). */
export const PROBLEM_WITHOUT_QUESTION_LABEL = "Problema sin pregunta";

/** `unreviewed` is the default: the assumption is still something to confirm (W-36). */
export const ASSUMPTION_STATE_LABEL: Readonly<Record<AssumptionState, string>> = {
  unreviewed: "Sin revisar",
  confirmed: "Confirmado",
  incorrect: "Incorrecto",
};

/** Said next to every verdict: what the agent returns is never a final decision (W-09, W-19). */
export const PROPOSAL_NOTICE = "Propuesta del agente, pendiente de revisión humana.";

export const ASSESSMENT_LABEL: Readonly<Record<CompletedResponse["assessment"], string>> = {
  ready: "Lista para probar",
  needs_changes: "Requiere cambios",
  not_testable: "No testeable",
};

/** Plain-language meaning of each assessment (W-09). */
export const ASSESSMENT_MEANING: Readonly<Record<CompletedResponse["assessment"], string>> = {
  ready: "La historia es clara y se puede probar. Las propuestas siguen necesitando revisión humana.",
  needs_changes:
    "La historia se puede probar en parte, pero tiene ambigüedades o vacíos que conviene resolver antes de confiar en los casos.",
  not_testable:
    "La historia no tiene información suficiente para derivar casos de prueba fiables. Resuelva las preguntas primero.",
};

export const SEVERITY_LABEL: Readonly<Record<Finding["severity"], string>> = {
  blocker: "Bloqueante",
  major: "Mayor",
  minor: "Menor",
};

export const CATEGORY_LABEL: Readonly<Record<Finding["category"], string>> = {
  ambiguity: "Ambigüedad",
  incomplete: "Incompleto",
  inconsistency: "Inconsistencia",
  untestable: "No testeable",
  missing_rule: "Regla faltante",
};

export const TECHNIQUE_LABEL: Readonly<Record<TestCase["technique"], string>> = {
  equivalence_partitioning: "Partición de equivalencia",
  boundary_value_analysis: "Análisis de valores límite",
  decision_table: "Tabla de decisión",
  state_transition: "Transición de estados",
  acceptance_criteria_based: "Basada en criterios de aceptación",
  error_guessing: "Adivinación de errores",
  checklist_based: "Basada en listas de comprobación",
  exploratory: "Exploratoria",
};

export const TEST_TYPE_LABEL: Readonly<Record<TestCase["type"], string>> = {
  positive: "Positivo",
  negative: "Negativo",
  boundary: "Límite",
};

export const PRIORITY_LABEL: Readonly<Record<TestCase["priority"], string>> = {
  high: "Alta",
  medium: "Media",
  low: "Baja",
};

/** The risk of the coverage item a case comes from (K-11). Shown as "Riesgo alto" on screen and "Riesgo: Alto" in the files. */
export const RISK_LABEL: Readonly<Record<NonNullable<TestCase["riskLevel"]>, string>> = {
  high: "Alto",
  medium: "Medio",
  low: "Bajo",
};

/** What a coverage item is about (K-05). */
export const COVERAGE_KIND_LABEL: Readonly<Record<CoverageItem["kind"], string>> = {
  main_flow: "Flujo principal",
  acceptance: "Criterio de aceptación",
  partition: "Partición",
  boundary: "Valor límite",
  decision_rule: "Regla de decisión",
  transition: "Transición",
  negative: "Caso negativo",
};

export const BLOCKED_REASON_LABEL: Readonly<Record<string, string>> = {
  // No longer emitted by the agent (product decision: test data only); kept for older servers and saved files.
  credentials_detected: "Se detectaron posibles credenciales",
  authorization_missing: "Falta la autorización para estos datos",
  model_not_permitted: "El modelo no está permitido",
};

/** Codes the interface itself adds on top of the contract's `ErrorCode`. */
export type LocalErrorCode = "invalid_response" | "service_unreachable";

export const ERROR_CODE_LABEL: Readonly<Record<ErrorCode | LocalErrorCode, string>> = {
  input_invalid: "Entrada no válida",
  ica_auth_failed: "Falló la autenticación con el servicio del modelo",
  ica_unavailable: "El servicio del modelo no está disponible",
  ica_bad_request: "El servicio del modelo rechazó la solicitud",
  timeout: "Se agotó el tiempo de espera",
  invalid_model_output: "El modelo devolvió una salida no válida",
  internal_error: "Error interno",
  invalid_response: "La respuesta no cumple el contrato",
  service_unreachable: "No se pudo contactar con el servicio",
};

export function formatSourceRef(ref: SourceRef): string {
  switch (ref.kind) {
    case "story":
      return "Historia";
    case "context":
      return "Contexto";
    case "acceptance_criterion":
      return ref.id ?? "Criterio de aceptación";
  }
}

/** The two steps of an improvement run (CH-12). */
export const IMPROVEMENT_STEP_LABEL = {
  improving: "Paso 1 de 2: redactando la historia mejorada",
  verifying: "Paso 2 de 2: verificando la propuesta",
} as const;

/** The step of a cases run (CH-29). */
export const CASES_STEP_LABEL = {
  closed: "Generando los casos de prueba de la historia cerrada",
  provisional: "Generando casos de prueba provisionales",
} as const;

/** Copy of the chain (CH-13 to CH-28). */
export const CHAIN_LABEL = {
  proposeImproved: "Proponer historia mejorada",
  copyImproved: "Copiar historia mejorada",
  reviewImproved: "Revisar esta historia mejorada",
  closeAndGenerate: "Cerrar historia y generar casos",
  generateProvisional: "Generar casos provisionales",
  casesLocked: "Se generan cuando la historia esté cerrada",
  improvedPending: "Propuesta pendiente de revisión humana",
  notVerified: "No verificada",
  provisional: "Provisional",
  stillUndecided: "Sigue sin decidir",
  autoCasesSetting: "Generar los casos automáticamente cuando no queden preguntas ni problemas abiertos",
  autoStarted: "Se inició automáticamente porque no quedan preguntas ni problemas abiertos.",
  autoCasesNote: "Los casos se generaron automáticamente porque no quedaban preguntas ni problemas abiertos.",
} as const;

export const VERDICT_STATUS_LABEL = {
  resolved: "Resuelto",
  partially_resolved: "Parcialmente resuelto",
  still_open: "Sigue abierto",
} as const;

export const CHANGE_KIND_LABEL = {
  answer: "Respuesta aplicada",
  assumption: "Supuesto aplicado",
  reword: "Redacción más clara",
} as const;
