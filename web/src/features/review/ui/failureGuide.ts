import type { FailureInfo, ProcessingJob } from "../index";

export interface FailureGuide {
  /** Where in the flow it happened. */
  readonly step: string;
  /** Who detected the problem. */
  readonly origin: string;
  /** What to do next. */
  readonly action: string;
}

const UNKNOWN_FIELDS = /Unrecognized keys?|no reconoce estos campos/i;
/** The server's answer to a `model` it does not list (M-05): «El modelo «x» no está disponible. Modelos permitidos: …». */
const MODEL_NOT_ALLOWED = /no está disponible/i;

function stepOf(job: ProcessingJob, round: number): string {
  switch (job.kind) {
    case "review":
      return round <= 1 ? "Revisión de la historia (ronda 1)" : `Revisión de la historia, ronda ${round}`;
    case "improve":
      return job.step === "improving"
        ? "Historia mejorada, paso 1 de 2: redacción de la propuesta"
        : "Historia mejorada, paso 2 de 2: verificación de la propuesta";
    case "cases":
      return "Generación de casos de prueba";
  }
}

const ORIGIN: Readonly<Record<FailureInfo["code"], string>> = {
  input_invalid: "El servidor rechazó la solicitud que envió la aplicación.",
  ica_auth_failed: "El servicio del modelo (ICA) no aceptó la clave del servidor.",
  ica_unavailable: "El servicio del modelo (ICA) no respondió o está saturado.",
  ica_bad_request: "El servicio del modelo (ICA) rechazó la solicitud que le envió el servidor.",
  timeout: "El modelo tardó más del tiempo permitido.",
  invalid_model_output:
    "El modelo respondió, pero su salida no cumplió el contrato del agente, ni siquiera tras un intento de reparación.",
  internal_error: "El servidor falló de forma inesperada.",
  invalid_response: "El servidor respondió, pero la respuesta no cumple el contrato y la aplicación la descartó.",
  service_unreachable: "La aplicación no pudo contactar con el servidor.",
};

const ACTION: Readonly<Record<Exclude<FailureInfo["code"], "input_invalid">, string>> = {
  ica_auth_failed: "Compruebe la variable ICA_API_KEY del servidor y arránquelo de nuevo.",
  ica_unavailable: "Espere un momento e inténtelo de nuevo.",
  ica_bad_request: "Contacte al equipo con el código y el mensaje de esta pantalla.",
  timeout: "Reintente. Con historias largas suba ICA_TIMEOUT_MS en el servidor.",
  invalid_model_output: "Reintente. Si se repite con la misma historia, acórtela o contacte al equipo.",
  internal_error: "Reintente. Si persiste, revise el registro del servidor.",
  invalid_response:
    "Reintente. Si persiste, la aplicación y el servidor pueden ser de versiones distintas: reinícielo con «npm start».",
  service_unreachable:
    "Compruebe que el servidor está en marcha («npm start») y que abrió esta página desde su dirección.",
};

/** Where a failure happened, who detected it and what to do (CH-40, CH-41). */
export function describeFailure(job: ProcessingJob, round: number, error: FailureInfo): FailureGuide {
  const step = stepOf(job, round);

  if (error.code === "input_invalid") {
    if (UNKNOWN_FIELDS.test(error.message)) {
      return {
        step,
        origin: `${ORIGIN.input_invalid} Los campos que nombra el mensaje los añadió la aplicación: no viene de lo que usted escribió.`,
        action:
          "Parece una diferencia de versión entre la aplicación y el servidor. Detenga el servidor y arránquelo de nuevo con «npm start»: recompila el agente, la web y el servidor.",
      };
    }
    if (MODEL_NOT_ALLOWED.test(error.message)) {
      return {
        step,
        origin: ORIGIN.input_invalid,
        action:
          "Parece que el servidor no permite el modelo elegido. Elija otro en «Modelo» (en «Detalles técnicos» del resultado o en el formulario), o pida a quien administra el servidor que lo agregue a QA_AGENT_SELECTABLE_MODELS.",
      };
    }
    return {
      step,
      origin: ORIGIN.input_invalid,
      action:
        "Revise los campos que nombra el mensaje. Si no son de su historia, reinicie el servidor con «npm start».",
    };
  }

  return {
    step,
    origin: ORIGIN[error.code],
    action:
      error.code === "invalid_model_output" && /Reglas incumplidas/i.test(error.message)
        ? "Reintente. Si se repite con la misma historia, envíe al equipo el mensaje técnico de abajo: nombra las reglas incumplidas por el modelo."
        : ACTION[error.code],
  };
}
