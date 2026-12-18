import type { ImproveRequest } from "@contract";
import {
  EXPECTED_IMPROVEMENT_STEP_SECONDS,
  CHAIN_LABEL,
  formatImproveRequestPreview,
  summarizeImproveRequest,
} from "../index";
import { Dialog } from "./Dialog";

interface ImproveDialogProps {
  /** What will be sent: the same request `buildImproveRequest` made. */
  readonly request: ImproveRequest;
  /** A proposal already exists and this run replaces it. */
  readonly replacesExisting: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function minutes(seconds: number): string {
  return String(seconds / 60).replace(".", ",");
}

/** Preview of exactly what the improvement run sends, before anything is sent (CH-11). */
export function ImproveDialog({ request, replacesExisting, onConfirm, onCancel }: ImproveDialogProps) {
  const summary = summarizeImproveRequest(request);
  const open = summary.unanswered + summary.notApplicable;
  const min = minutes(EXPECTED_IMPROVEMENT_STEP_SECONDS.min * 2);
  const max = minutes(EXPECTED_IMPROVEMENT_STEP_SECONDS.max * 2);
  return (
    <Dialog
      title={CHAIN_LABEL.proposeImproved}
      description={`El agente redacta una propuesta con sus respuestas y después la verifica por su cuenta. Son dos pasos: tardan entre ${min} y ${max} minutos en total y puede cancelar en cualquier momento.`}
      testIdPrefix="improve"
      wide
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="button button-secondary" data-autofocus data-test-id="improve-cancel" onClick={onCancel}>
            Cancelar
          </button>
          <button type="button" className="button button-primary" data-test-id="improve-confirm" onClick={onConfirm}>
            Proponer historia mejorada
          </button>
        </>
      }
    >
      {replacesExisting ? (
        <div className="notice notice-warning" role="note" data-test-id="improve-replaces">
          Ya hay una propuesta. La nueva la reemplaza, y se descartan su verificación, sus decisiones sobre problemas nuevos y
          el cierre confirmado.
        </div>
      ) : null}
      <ul className="preview-summary" data-test-id="improve-summary">
        <li>
          Se aplican {plural(summary.answered, "respuesta", "respuestas")} a la historia.
        </li>
        <li>
          {open === 0
            ? "No queda ninguna pregunta sin decidir."
            : `${plural(open, "pregunta queda", "preguntas quedan")} sin respuesta o en «No aplica»: pasan a puntos abiertos, el agente no inventa texto para ellas.`}
        </li>
        <li>
          Supuestos: {plural(summary.confirmedAssumptions, "confirmado", "confirmados")},{" "}
          {plural(summary.incorrectAssumptions, "incorrecto", "incorrectos")}, {summary.undecidedAssumptions} sin decidir.
        </li>
        <li>
          {plural(summary.findings, "problema del análisis", "problemas del análisis")} y la historia original con sus criterios
          viajan como contexto, sin cambios.
        </li>
      </ul>
      <pre className="preview" tabIndex={0} aria-label="Decisiones que se enviarán" data-test-id="improve-preview">
        {formatImproveRequestPreview(request)}
      </pre>
    </Dialog>
  );
}
