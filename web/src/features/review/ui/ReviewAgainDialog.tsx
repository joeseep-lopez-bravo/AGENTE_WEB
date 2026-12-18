import { describeConvergenceWarning } from "../index";
import { Dialog } from "./Dialog";

interface ReviewAgainDialogProps {
  /** The clarifications that will be appended to the context: shown as the preview (W-33). */
  readonly block: string;
  readonly answeredCount: number;
  readonly assumptionCount: number;
  /** The round this review would start (CH-38). */
  readonly nextRound: number;
  /** Unexported decisions that the new round would lose (W-34). */
  readonly decisionsAtRisk: boolean;
  readonly onExportFirst: () => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Preview of what will be sent for the next round, with the warning about decisions that would be lost. */
export function ReviewAgainDialog({
  block,
  answeredCount,
  assumptionCount,
  nextRound,
  decisionsAtRisk,
  onExportFirst,
  onConfirm,
  onCancel,
}: ReviewAgainDialogProps) {
  const warning = describeConvergenceWarning(nextRound);
  const assumptions = assumptionCount === 0 ? "" : ` y ${plural(assumptionCount, "supuesto revisado", "supuestos revisados")}`;
  return (
    <Dialog
      title="Revisar de nuevo con sus respuestas"
      description={`Se enviará una nueva revisión con la misma historia y criterios, más ${plural(answeredCount, "respuesta", "respuestas")}${assumptions}. Esto es lo que se agrega al contexto:`}
      testIdPrefix="review-again"
      wide
      onClose={onCancel}
      footer={
        <>
          <button
            type="button"
            className="button button-secondary"
            data-autofocus
            data-test-id="review-again-cancel"
            onClick={onCancel}
          >
            Cancelar
          </button>
          <button type="button" className="button button-primary" data-test-id="review-again-confirm" onClick={onConfirm}>
            Revisar de nuevo
          </button>
        </>
      }
    >
      {warning === null ? null : (
        <div className="notice notice-warning" role="note" data-test-id="review-again-rounds-warning">
          <p>
            {warning.roundsPassed === null ? null : (
              <>
                <strong data-test-id="review-again-rounds-passed">{warning.roundsPassed}</strong>{" "}
              </>
            )}
            <span data-test-id="review-again-rounds-advice">{warning.advice}</span>
          </p>
        </div>
      )}
      {decisionsAtRisk ? (
        <div className="notice notice-warning" role="note" data-test-id="review-again-risk">
          <p>
            <strong>Tiene decisiones sin exportar.</strong> Aprobaciones, rechazos, comentarios o ediciones se perderán: la
            nueva revisión empieza sin ellos. Exporte primero si quiere conservarlos.
          </p>
          <button
            type="button"
            className="button button-small button-secondary"
            data-test-id="review-again-export-first"
            onClick={onExportFirst}
          >
            Exportar primero
          </button>
        </div>
      ) : null}
      <pre className="preview" tabIndex={0} aria-label="Aclaraciones que se enviarán" data-test-id="review-again-preview">
        {block}
      </pre>
    </Dialog>
  );
}
