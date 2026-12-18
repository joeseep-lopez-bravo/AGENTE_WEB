import { describe, expect, it } from "vitest";
import type { FailureInfo, ProcessingJob } from "../index";
import { describeFailure } from "./failureGuide";

const failure = (code: FailureInfo["code"], message = "Detalle.", retryable = false): FailureInfo => ({
  code,
  message,
  retryable,
});

const review: ProcessingJob = { kind: "review" };

describe("CH-40: where a failure happened", () => {
  it("M-05: says the chosen model is not allowed and how to change it when the server rejects it", () => {
    const guide = describeFailure(
      review,
      1,
      failure("input_invalid", "El modelo «gpt-x» no está disponible. Modelos permitidos: gpt-6.1-terra."),
    );
    expect(guide.origin).toContain("El servidor rechazó la solicitud que envió la aplicación");
    expect(guide.action).toContain("el servidor no permite el modelo elegido");
    expect(guide.action).toContain("«Modelo»");
    expect(guide.action).toContain("QA_AGENT_SELECTABLE_MODELS");
  });

  it("keeps the wording of an unknown-fields rejection and of any other rejected input", () => {
    expect(describeFailure(review, 1, failure("input_invalid", "El servidor no reconoce estos campos: model")).action).toContain(
      "diferencia de versión",
    );
    expect(describeFailure(review, 1, failure("input_invalid", "La historia es demasiado larga.")).action).toContain(
      "Revise los campos que nombra el mensaje",
    );
  });

  it("names the round of a review", () => {
    expect(describeFailure(review, 1, failure("timeout")).step).toBe("Revisión de la historia (ronda 1)");
    expect(describeFailure(review, 3, failure("timeout")).step).toBe("Revisión de la historia, ronda 3");
  });

  it("names the step of the improvement and the generation of cases", () => {
    const improving = { kind: "improve", step: "improving" } as unknown as ProcessingJob;
    const verifying = { kind: "improve", step: "verifying" } as unknown as ProcessingJob;
    const cases = { kind: "cases" } as unknown as ProcessingJob;
    expect(describeFailure(improving, 2, failure("timeout")).step).toBe(
      "Historia mejorada, paso 1 de 2: redacción de la propuesta",
    );
    expect(describeFailure(verifying, 2, failure("timeout")).step).toBe(
      "Historia mejorada, paso 2 de 2: verificación de la propuesta",
    );
    expect(describeFailure(cases, 2, failure("timeout")).step).toBe("Generación de casos de prueba");
  });

  it.each([
    ["input_invalid", "El servidor rechazó la solicitud que envió la aplicación"],
    ["ica_auth_failed", "no aceptó la clave"],
    ["ica_unavailable", "no respondió o está saturado"],
    ["ica_bad_request", "rechazó la solicitud que le envió el servidor"],
    ["timeout", "tardó más del tiempo permitido"],
    ["invalid_model_output", "su salida no cumplió el contrato del agente"],
    ["internal_error", "falló de forma inesperada"],
    ["invalid_response", "la aplicación la descartó"],
    ["service_unreachable", "no pudo contactar con el servidor"],
  ] as const)("says who detected %s", (code, expected) => {
    expect(describeFailure(review, 1, failure(code)).origin).toContain(expected);
  });
});

describe("CH-41: what to do next", () => {
  it("explains unknown fields as a version difference and says to restart with npm start", () => {
    const english = failure("input_invalid", 'La solicitud no es válida. (raíz): Unrecognized keys: "round", "askedQuestions"');
    const spanish = failure("input_invalid", "La solicitud no es válida. el servidor no reconoce estos campos: round, askedQuestions.");
    for (const error of [english, spanish]) {
      const guide = describeFailure(review, 2, error);
      expect(guide.origin).toContain("no viene de lo que usted escribió");
      expect(guide.action).toContain("diferencia de versión");
      expect(guide.action).toContain("npm start");
    }
  });

  it("points a different rejected request to the fields the message names", () => {
    const guide = describeFailure(review, 1, failure("input_invalid", "La solicitud no es válida. title: Too long"));
    expect(guide.origin).not.toContain("no viene de lo que usted escribió");
    expect(guide.action).toContain("campos que nombra el mensaje");
  });

  it.each([
    ["ica_auth_failed", "ICA_API_KEY"],
    ["timeout", "ICA_TIMEOUT_MS"],
    ["service_unreachable", "npm start"],
    ["invalid_response", "npm start"],
  ] as const)("gives an action with the setting to check for %s", (code, expected) => {
    expect(describeFailure(review, 1, failure(code)).action).toContain(expected);
  });

  it("CH-42: points to the broken rules when the message names them", () => {
    const withRules = failure("invalid_model_output", "El modelo devolvió una respuesta que no cumple el contrato. Reglas incumplidas: Finding F-003 quote is not found verbatim in AC-2.");
    const guide = describeFailure(review, 2, withRules);
    expect(guide.action).toContain("reglas incumplidas");
    expect(guide.action).toContain("equipo");
    const without = describeFailure(review, 2, failure("invalid_model_output", "El modelo devolvió una salida no válida."));
    expect(without.action).not.toContain("reglas incumplidas");
  });

  it("always gives a non-empty step, origin and action", () => {
    for (const code of [
      "input_invalid", "ica_auth_failed", "ica_unavailable", "ica_bad_request", "timeout",
      "invalid_model_output", "internal_error", "invalid_response", "service_unreachable",
    ] as const) {
      const guide = describeFailure(review, 1, failure(code));
      expect(guide.step.length).toBeGreaterThan(0);
      expect(guide.origin.length).toBeGreaterThan(0);
      expect(guide.action.length).toBeGreaterThan(0);
    }
  });
});
