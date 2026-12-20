import { CONTRACT_VERSION, type ErrorCode, type ReviewResponse } from "@hackaton/qa-agent";
import { OPERATION_BODY_LIMIT_LABEL } from "./bodyLimits.js";
import type { ContractResponse } from "./ports.js";

/** The `failed` shape is the same in the review, improve and verify contracts. */
export type FailedResponse = Extract<ReviewResponse, { status: "failed" }>;

/** A contract `failed` response. Every non-success the server produces itself goes through here. */
export function contractFailure(code: ErrorCode, message: string, retryable: boolean): FailedResponse {
  return { status: "failed", contractVersion: CONTRACT_VERSION, error: { code, message, retryable } };
}

export const messages = {
  invalidRequest: "La solicitud no es válida.",
  malformedBody: "La solicitud no es válida: el cuerpo no es un JSON legible.",
  badAddress: "La solicitud no es válida: la dirección no es correcta.",
  unsupportedMediaType: "El servicio solo acepta solicitudes con contenido application/json.",
  bodyTooLarge: `La solicitud supera el tamaño máximo permitido (${OPERATION_BODY_LIMIT_LABEL}).`,
  busy: "Hay demasiadas revisiones en curso en este momento. Espere a que termine una e inténtelo de nuevo.",
  internal: "No se pudo completar la revisión por un error interno del servicio.",
  notFound: "La ruta solicitada no existe.",
  hostNotAllowed: "El servicio solo responde a solicitudes dirigidas a esta computadora (127.0.0.1 o localhost).",
  originNotAllowed: "El servicio solo acepta solicitudes hechas desde su propia página.",
} as const;

/** The two messages the server writes itself for an operation: no free slot, and an unexpected error. */
export interface OperationMessages {
  readonly busy: string;
  readonly internal: string;
}

export const reviewMessages: OperationMessages = { busy: messages.busy, internal: messages.internal };

export const improveMessages: OperationMessages = {
  busy: "Hay demasiadas operaciones en curso en este momento. Espere a que termine una e inténtelo de nuevo.",
  internal: "No se pudo completar la historia mejorada por un error interno del servicio.",
};

export const verifyMessages: OperationMessages = {
  busy: "Hay demasiadas operaciones en curso en este momento. Espere a que termine una e inténtelo de nuevo.",
  internal: "No se pudo completar la verificación por un error interno del servicio.",
};

/**
 * What the browser is told about an upstream failure. The text ICA sends back is never forwarded: it can be
 * long, can quote what was sent, and is not meant for the end user. The code and the retry flag stay exact.
 */
const failureMessages: Partial<Record<ErrorCode, string>> = {
  ica_auth_failed: "El servicio de IA rechazó las credenciales del servidor. Revise la configuración de la clave.",
  ica_bad_request: "El servicio de IA rechazó la solicitud.",
  ica_unavailable: "El servicio de IA no está disponible en este momento. Inténtelo de nuevo.",
  timeout: "El servicio de IA no respondió a tiempo. Inténtelo de nuevo.",
  invalid_model_output: "El modelo devolvió una respuesta que no cumple el contrato. Inténtelo de nuevo.",
};

const tokenLimitMessage =
  "La respuesta del modelo se cortó por el límite de tokens de salida. Aumente QA_AGENT_MAX_TOKENS en el servidor e inténtelo de nuevo.";

const MAX_REASONS = 3;
const MAX_REASON_LENGTH = 200;
const REASONS_AFTER_ATTEMPTS = /after \d+ attempts?: ([\s\S]+)$/;

/**
 * The rules a model reply broke (CH-42). They are the agent's own validation messages, so the ids and rule names are
 * ours; they are cut short, stripped of control characters and sent as plain text, never as the upstream service's text.
 */
function contractReasons(agentMessage: string): string[] {
  const match = REASONS_AFTER_ATTEMPTS.exec(agentMessage);
  if (match === null) return [];
  return (match[1] ?? "")
    .split(" | ")
    .map((reason) => reason.replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim())
    .filter((reason) => reason.length > 0)
    .slice(0, MAX_REASONS)
    .map((reason) => (reason.length > MAX_REASON_LENGTH ? `${reason.slice(0, MAX_REASON_LENGTH)}…` : reason));
}

const invalidOutputWithReasons = (reasons: readonly string[]): string =>
  `El modelo devolvió una respuesta que no cumple el contrato, también tras un intento de reparación. Reglas incumplidas: ${reasons.join(" | ")}`;

/**
 * The two-stage design of the cases (K-12) says which stage failed at the start of its own message:
 * "The test analysis (stage 1) failed. ..." or "The test design (stage 2) failed. ...". The marker is read only
 * from the start of the agent's text, so nothing a model or a user wrote can pose as a stage.
 */
const STAGE_MARKER = /^The test (?:analysis|design) \(stage ([12])\) failed\./;

const stageLabels = {
  1: "el análisis de pruebas (etapa 1 de 2)",
  2: "el diseño de los casos (etapa 2 de 2)",
} as const;

const stageOf = (agentMessage: string): 1 | 2 | undefined => {
  const marker = STAGE_MARKER.exec(agentMessage)?.[1];
  return marker === "1" ? 1 : marker === "2" ? 2 : undefined;
};

const stageInvalidOutput = (stage: 1 | 2, reasons: readonly string[]): string => {
  const base = `No se pudo completar ${stageLabels[stage]}: el modelo devolvió una respuesta que no cumple el contrato, también tras un intento de reparación.`;
  return reasons.length > 0 ? `${base} Reglas incumplidas: ${reasons.join(" | ")}` : `${base} Inténtelo de nuevo.`;
};

const stageTokenLimit = (stage: 1 | 2): string =>
  `La respuesta del modelo se cortó por el límite de tokens de salida durante ${stageLabels[stage]}. Aumente QA_AGENT_MAX_TOKENS en el servidor e inténtelo de nuevo.`;

/** Replaces the message of an upstream failure. `input_invalid` keeps its message: it names only the user's own fields. */
export function sanitizeFailure<T extends ContractResponse>(response: T, internalMessage: string = messages.internal): T {
  const candidate: ContractResponse = response;
  if (candidate.status !== "failed") return response;
  // The agent's own cut-off notice carries only a number. The operator needs its advice, so it is restated, not forwarded.
  const cutOff =
    candidate.error.code === "invalid_model_output" && candidate.error.message.includes("QA_AGENT_MAX_TOKENS");
  const reasons = candidate.error.code === "invalid_model_output" && !cutOff ? contractReasons(candidate.error.message) : [];
  const stage = candidate.error.code === "invalid_model_output" ? stageOf(candidate.error.message) : undefined;
  const message =
    candidate.error.code === "internal_error"
      ? internalMessage
      : cutOff
        ? stage === undefined
          ? tokenLimitMessage
          : stageTokenLimit(stage)
        : stage !== undefined
          ? stageInvalidOutput(stage, reasons)
          : reasons.length > 0
            ? invalidOutputWithReasons(reasons)
            : failureMessages[candidate.error.code];
  if (message === undefined) return response;
  return { ...candidate, error: { ...candidate.error, message } } as T;
}
