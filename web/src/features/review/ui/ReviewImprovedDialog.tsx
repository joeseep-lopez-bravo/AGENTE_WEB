import { CHAIN_LABEL } from "../index";
import { Dialog } from "./Dialog";

interface ReviewImprovedDialogProps {
  /** The round the new review will be. */
  readonly nextRound: number;
  /** Unexported work that the new round starts without (decisions, answers, the proposal itself). */
  readonly workAtRisk: boolean;
  readonly onExportFirst: () => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

/** Confirms a new analysis round over the improved story (CH-17). It starts clean, so it says what it leaves behind. */
export function ReviewImprovedDialog({ nextRound, workAtRisk, onExportFirst, onConfirm, onCancel }: ReviewImprovedDialogProps) {
  return (
    <Dialog
      title={CHAIN_LABEL.reviewImproved}
      description={`Se hace una revisión nueva e independiente de la historia mejorada, como ronda ${nextRound}. El agente la analiza desde cero, sin sus respuestas anteriores, pero recibe las preguntas ya hechas para no repetirlas. La historia original y el resultado actual se conservan hasta que la revisión termine; si la cancela, vuelve a este resultado.`}
      testIdPrefix="review-improved"
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="button button-secondary" data-autofocus data-test-id="review-improved-cancel" onClick={onCancel}>
            Cancelar
          </button>
          <button type="button" className="button button-primary" data-test-id="review-improved-confirm" onClick={onConfirm}>
            Revisar la historia mejorada
          </button>
        </>
      }
    >
      {workAtRisk ? (
        <div className="notice notice-warning" role="note" data-test-id="review-improved-risk">
          <p>
            <strong>Tiene trabajo sin exportar.</strong> Cuando la nueva revisión termine, sus respuestas, decisiones y la
            propuesta actual se reemplazan por el resultado nuevo. Exporte primero si quiere conservarlos.
          </p>
          <button
            type="button"
            className="button button-small button-secondary"
            data-test-id="review-improved-export-first"
            onClick={onExportFirst}
          >
            Exportar primero
          </button>
        </div>
      ) : null}
    </Dialog>
  );
}
