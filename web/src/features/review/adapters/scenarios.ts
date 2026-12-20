import type { ReviewRequest } from "@contract";
import {
  blockedAuthorizationResponse,
  completedEsResponse,
  completedMinorOnlyResponse,
  completedMajorNoQuestionResponse,
  completedRichResponse,
  completedSaucedemoAdvancedResponse,
  completedSaucedemoBasicResponse,
  completedUnknownExpectedResponse,
  failedPermanentResponse,
  failedRetryableResponse,
  invalidContractResponse,
  loginQuoteVariantsRequest,
  notTestableResponse,
  recordedDiscountRulesRequest,
  recordedLoginAmbiguousRequest,
  recordedNoCriteriaRequest,
} from "../../../fixtures/responses";
import { getExampleStory } from "../../../fixtures/stories";

export type ScenarioExpectation =
  | "completed"
  | "blocked"
  | "failed"
  | "invalid_response"
  | "unreachable"
  | "hang";

export type ScenarioBehavior =
  | { readonly kind: "respond"; readonly body: unknown }
  /** The call never settles on its own; only abort or the 7-minute stop end it. */
  | { readonly kind: "hang" }
  /** The call rejects, like a network error. */
  | { readonly kind: "unreachable" };

export interface Scenario {
  readonly id: string;
  /** Spanish label for the developer selector. */
  readonly label: string;
  readonly description: string;
  /** The request that matches this scenario's response. */
  readonly request: ReviewRequest;
  readonly expectation: ScenarioExpectation;
  /** The review call. For a completed body, `analysis` and `cases` requests get it derived by mode. */
  readonly behavior: ScenarioBehavior;
  /** Overrides for the improvement chain; a step with no override answers with a derived success. */
  readonly chain?: {
    readonly improve?: ScenarioBehavior;
    readonly verify?: ScenarioBehavior;
  };
}

// Pure annotations: these calls have no side effects, so the production bundle can drop this whole
// module (and every fixture response it references) when nothing uses it.
// The recorded responses quote these three stories (they are not offered in the picker any more); the SauceDemo
// scenarios below pair a simulated response with the picker's own basic and advanced examples.
const discountRules = recordedDiscountRulesRequest;
const loginAmbiguous = recordedLoginAmbiguousRequest;
const noCriteria = recordedNoCriteriaRequest;
const saucedemoBasic = /* @__PURE__ */ getExampleStory("saucedemo-login-exitoso");
const saucedemoAdvanced = /* @__PURE__ */ getExampleStory("saucedemo-compra-completa");

export const SCENARIOS = [
  {
    id: "completed-saucedemo-basic",
    label: "SauceDemo básico: inicio de sesión (4 casos)",
    description:
      "Revisión en español de la historia básica de SauceDemo (inicio de sesión exitoso): una observación menor y 4 casos. Cargue el ejemplo «Básico - Inicio de sesión exitoso en SauceDemo» para que las citas coincidan.",
    request: saucedemoBasic,
    expectation: "completed",
    behavior: { kind: "respond", body: completedSaucedemoBasicResponse },
  },
  {
    id: "completed-saucedemo-advanced",
    label: "SauceDemo avanzado: compra completa (10 casos)",
    description:
      "Revisión en español de la historia avanzada de SauceDemo (compra completa): dos hallazgos, una pregunta, un supuesto y 10 casos con los textos reales del sitio. Cargue el ejemplo «Avanzado - Compra completa con resumen de importes en SauceDemo» para que las citas coincidan.",
    request: saucedemoAdvanced,
    expectation: "completed",
    behavior: { kind: "respond", body: completedSaucedemoAdvancedResponse },
  },
  {
    id: "completed-rich",
    label: "Completada, rica (17 casos)",
    description: "Revisión en inglés con hallazgos, preguntas, supuestos, 17 casos y brechas de cobertura.",
    request: discountRules,
    expectation: "completed",
    behavior: { kind: "respond", body: completedRichResponse },
  },
  {
    id: "completed-es",
    label: "Completada, en español",
    description: "Revisión en español de una historia ambigua y contradictoria.",
    request: loginAmbiguous,
    expectation: "completed",
    behavior: { kind: "respond", body: completedEsResponse },
  },
  {
    id: "completed-unknown-expected",
    label: "Completada, con casos límite de datos",
    description:
      "Resultado esperado desconocido, citas que difieren por mayúsculas, espacios y comillas, una cita ausente del texto y un criterio sin cobertura.",
    request: loginQuoteVariantsRequest,
    expectation: "completed",
    behavior: { kind: "respond", body: completedUnknownExpectedResponse },
  },
  {
    id: "completed-minor-only",
    label: "Completada, solo observaciones menores",
    description:
      "Dos observaciones menores, sin preguntas ni supuestos: la historia se puede cerrar y pasan como limitaciones aceptadas. Con la generación automática activada, los casos se generan solos al llegar el resultado.",
    request: discountRules,
    expectation: "completed",
    behavior: { kind: "respond", body: completedMinorOnlyResponse },
  },
  {
    id: "completed-major-no-question",
    label: "Completada, problema mayor sin pregunta",
    description:
      "Un problema mayor sin pregunta y sin preguntas en la lista: aparece en la pestaña Preguntas como «Problema sin pregunta» para que se pueda resolver.",
    request: discountRules,
    expectation: "completed",
    behavior: { kind: "respond", body: completedMajorNoQuestionResponse },
  },
  {
    id: "chain-verify-failed",
    label: "Cadena: la verificación falla",
    description:
      "La historia mejorada se redacta bien, pero el paso de verificación falla: debe quedar como no verificada.",
    request: loginAmbiguous,
    expectation: "completed",
    behavior: { kind: "respond", body: completedEsResponse },
    chain: { verify: { kind: "respond", body: failedRetryableResponse } },
  },
  {
    id: "chain-blocked-answer",
    label: "Cadena: la mejora se bloquea",
    description: "La mejora se bloquea antes de llamar al modelo (por ejemplo, por la autorización de los datos).",
    request: loginAmbiguous,
    expectation: "completed",
    behavior: { kind: "respond", body: completedEsResponse },
    chain: { improve: { kind: "respond", body: blockedAuthorizationResponse } },
  },
  {
    id: "not-testable",
    label: "No testeable",
    description: "Historia sin criterios de aceptación: valoración no testeable y sin casos.",
    request: noCriteria,
    expectation: "completed",
    behavior: { kind: "respond", body: notTestableResponse },
  },
  {
    id: "blocked-authorization",
    label: "Bloqueada, autorización",
    description: "Falta autorización para datos autorizados.",
    request: discountRules,
    expectation: "blocked",
    behavior: { kind: "respond", body: blockedAuthorizationResponse },
  },
  {
    id: "failed-retryable",
    label: "Fallo reintentable",
    description: "Error de tiempo de espera del modelo, reintentable.",
    request: discountRules,
    expectation: "failed",
    behavior: { kind: "respond", body: failedRetryableResponse },
  },
  {
    id: "failed-permanent",
    label: "Fallo no reintentable",
    description: "Solicitud rechazada por el servicio del modelo, sin reintento.",
    request: discountRules,
    expectation: "failed",
    behavior: { kind: "respond", body: failedPermanentResponse },
  },
  {
    id: "invalid-contract",
    label: "Respuesta que viola el contrato",
    description: "Respuesta con un supuesto no declarado: debe mostrarse como fallo, nunca como resultado.",
    request: discountRules,
    expectation: "invalid_response",
    behavior: { kind: "respond", body: invalidContractResponse },
  },
  {
    id: "service-unreachable",
    label: "Servicio inalcanzable",
    description: "La llamada falla como un error de red: fallo reintentable.",
    request: discountRules,
    expectation: "unreachable",
    behavior: { kind: "unreachable" },
  },
  {
    id: "hang",
    label: "Sin respuesta",
    description: "La llamada nunca termina. Sirve para probar la parada a los 7 minutos y la cancelación.",
    request: discountRules,
    expectation: "hang",
    behavior: { kind: "hang" },
  },
] as const satisfies readonly Scenario[];

export type ScenarioId = (typeof SCENARIOS)[number]["id"];

export const DEFAULT_SCENARIO_ID: ScenarioId = "completed-rich";

export const SCENARIO_IDS: readonly ScenarioId[] = /* @__PURE__ */ SCENARIOS.map((scenario) => scenario.id);

export function getScenario(id: ScenarioId): Scenario {
  const scenario = SCENARIOS.find((item) => item.id === id);
  if (scenario === undefined) {
    throw new Error(`Unknown scenario: ${id}`);
  }
  return scenario;
}

export function isScenarioId(value: string): value is ScenarioId {
  return SCENARIO_IDS.some((id) => id === value);
}

export interface ScenarioStore {
  get(): ScenarioId;
  set(id: ScenarioId): void;
  subscribe(listener: () => void): () => void;
}

/** Mutable "active scenario" holder. The dev-only selector (stage 2) writes to it. */
export function createScenarioStore(initial: ScenarioId = DEFAULT_SCENARIO_ID): ScenarioStore {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set(id) {
      if (id === current) {
        return;
      }
      current = id;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
