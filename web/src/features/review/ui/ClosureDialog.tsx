import { EXPECTED_WAIT_SECONDS, MINOR_ONLY_NOTICE, type ClosurePreview } from "../index";
import { Dialog } from "./Dialog";

interface ClosureDialogProps {
  readonly preview: ClosurePreview;
  /** The story the cases are about: the improved one when it exists. */
  readonly basis: "improved" | "original";
  /** Cases already reviewed would be replaced by pending ones. */
  readonly replacesReviewedCases: boolean;
  readonly onExportFirst: () => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Preview of what closing the story means, with the limitations the person accepts, before cases are generated (CH-27). */
export function ClosureDialog({ preview, basis, replacesReviewedCases, onExportFirst, onConfirm, onCancel }: ClosureDialogProps) {
  const closedFindings = preview.resolvedFindings + preview.rejectedFindings;
  const notApplicable = preview.acceptedLimitations.filter((limitation) => limitation.kind === "not_applicable_question");
  const minor = preview.acceptedLimitations.filter((limitation) => limitation.kind === "minor_finding");
  return (
    <Dialog
      title="Cerrar la historia y generar casos"
      description={`Cerrar es decisión suya: el agente nunca cierra una historia. Se generarán los casos de prueba de ${basis === "improved" ? "la historia mejorada" : "la historia original"}. Se espera entre ${EXPECTED_WAIT_SECONDS.min} y ${EXPECTED_WAIT_SECONDS.max} segundos.`}
      testIdPrefix="close-story"
      wide
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="button button-secondary" data-autofocus data-test-id="close-story-cancel" onClick={onCancel}>
            Cancelar
          </button>
          <button type="button" className="button button-primary" data-test-id="close-story-confirm" onClick={onConfirm}>
            Cerrar historia y generar casos
          </button>
        </>
      }
    >
      <ul className="preview-summary" data-test-id="close-story-summary">
        <li data-test-id="close-story-answers">
          {plural(preview.answersUsed, "pregunta respondida", "preguntas respondidas")}
          {preview.earlierAnswers > 0
            ? ` (${preview.earlierAnswers} de ${preview.earlierAnswers === 1 ? "una ronda anterior" : "rondas anteriores"})`
            : ""}
          .
        </li>
        <li>{plural(closedFindings, "problema resuelto o descartado", "problemas resueltos o descartados")}.</li>
        <li>
          Supuestos: {plural(preview.confirmedAssumptions, "confirmado", "confirmados")},{" "}
          {plural(preview.incorrectAssumptions, "incorrecto", "incorrectos")}.
        </li>
      </ul>
      {preview.onlyMinorFindingsOpen ? (
        <p data-test-id="close-story-minor-only">
          <strong>{MINOR_ONLY_NOTICE}.</strong>
        </p>
      ) : null}
      {preview.acceptedLimitations.length === 0 ? (
        <p data-test-id="close-story-no-limitations">No hay limitaciones aceptadas: no quedó ningún punto en «No aplica».</p>
      ) : (
        <div data-test-id="close-story-limitations">
          {notApplicable.length === 0 ? null : (
            <>
              <p>
                <strong>Limitaciones aceptadas.</strong> Estos puntos quedaron en «No aplica» y la historia se cierra sin
                decidirlos:
              </p>
              <ul data-test-id="close-story-not-applicable">
                {notApplicable.map((limitation) => (
                  <li key={limitation.questionId}>
                    {limitation.questionId}: {limitation.text}
                  </li>
                ))}
              </ul>
            </>
          )}
          {minor.length === 0 ? null : (
            <>
              <p>
                {notApplicable.length === 0 ? <strong>Limitaciones aceptadas. </strong> : null}
                Estas observaciones menores siguen abiertas y pasan como limitaciones aceptadas:
              </p>
              <ul data-test-id="close-story-minor-findings">
                {minor.map((limitation) => (
                  <li key={limitation.findingId}>
                    Observación menor {limitation.findingId}: {limitation.text}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {replacesReviewedCases ? <ReviewedCasesWarning prefix="close-story" onExportFirst={onExportFirst} /> : null}
    </Dialog>
  );
}

/** Generating cases again replaces them, and the new ones start pending: say so before it happens. */
export function ReviewedCasesWarning({ prefix, onExportFirst }: { readonly prefix: string; readonly onExportFirst: () => void }) {
  return (
    <div className="notice notice-warning" role="note" data-test-id={`${prefix}-risk`}>
      <p>
        <strong>Ya revisó casos de prueba.</strong> Los casos nuevos reemplazan a los actuales y empiezan pendientes: se pierden
        sus aprobaciones, rechazos, comentarios y ediciones. Exporte primero si quiere conservarlos.
      </p>
      <button
        type="button"
        className="button button-small button-secondary"
        data-test-id={`${prefix}-export-first`}
        onClick={onExportFirst}
      >
        Exportar primero
      </button>
    </div>
  );
}
