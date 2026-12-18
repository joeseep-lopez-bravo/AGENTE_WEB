import { EXPECTED_WAIT_SECONDS, type CasesPreview } from "../index";
import { ReviewedCasesWarning } from "./ClosureDialog";
import { Dialog } from "./Dialog";

interface ProvisionalCasesDialogProps {
  /** What will be sent, in counts. */
  readonly preview: CasesPreview;
  readonly basis: "improved" | "original";
  /** The improvement is out of date: the cases would rest on older answers. */
  readonly improvementOutdated: boolean;
  readonly replacesReviewedCases: boolean;
  readonly onExportFirst: () => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Warns that provisional cases may change and previews what is sent (CH-27). */
export function ProvisionalCasesDialog({
  preview,
  basis,
  improvementOutdated,
  replacesReviewedCases,
  onExportFirst,
  onConfirm,
  onCancel,
}: ProvisionalCasesDialogProps) {
  return (
    <Dialog
      title="Generar casos provisionales"
      description={`Se espera entre ${EXPECTED_WAIT_SECONDS.min} y ${EXPECTED_WAIT_SECONDS.max} segundos y puede cancelar en cualquier momento.`}
      testIdPrefix="provisional"
      wide
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="button button-secondary" data-autofocus data-test-id="provisional-cancel" onClick={onCancel}>
            Cancelar
          </button>
          <button type="button" className="button button-primary" data-test-id="provisional-confirm" onClick={onConfirm}>
            Generar casos provisionales
          </button>
        </>
      }
    >
      <div className="notice notice-warning" role="note" data-test-id="provisional-warning">
        <strong>Estos casos pueden cambiar.</strong> La historia no está cerrada: los casos que dependan de algo sin resolver
        llevarán la etiqueta «Provisional» y dirán de qué dependen. Cuando cierre la historia conviene generarlos de nuevo.
      </div>
      {improvementOutdated ? (
        <div className="notice notice-warning" role="note" data-test-id="provisional-outdated">
          La historia mejorada se redactó con respuestas anteriores a sus últimos cambios. Los casos se basarán en ella tal como
          está.
        </div>
      ) : null}
      <ul className="preview-summary" data-test-id="provisional-summary">
        <li>Historia: {basis === "improved" ? "la historia mejorada" : "la historia original"}, con sus criterios.</li>
        <li>
          {plural(preview.answered, "respuesta", "respuestas")} y {plural(preview.notApplicable, "pregunta en «No aplica»", "preguntas en «No aplica»")}.
        </li>
        <li>
          {plural(preview.openItems, "punto abierto que los casos pueden citar", "puntos abiertos que los casos pueden citar")}.
        </li>
        <li>
          Supuestos: {plural(preview.confirmedAssumptions, "confirmado", "confirmados")},{" "}
          {plural(preview.incorrectAssumptions, "incorrecto", "incorrectos")}, {preview.undecidedAssumptions} sin decidir.
        </li>
      </ul>
      {replacesReviewedCases ? <ReviewedCasesWarning prefix="provisional" onExportFirst={onExportFirst} /> : null}
    </Dialog>
  );
}
