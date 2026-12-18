import { useId, useState } from "react";
import {
  buildJsonExport,
  buildMarkdownExport,
  buildStatement,
  countDecisions,
  exportFileName,
  hasCases,
  reviewProgress,
  type CompletedState,
  type ExportScope,
} from "../index";
import { useSessionApi } from "./context";
import { Dialog } from "./Dialog";
import { downloadTextFile } from "./download";

interface ExportDialogProps {
  readonly state: CompletedState;
  readonly reviewerName: string;
  readonly onReviewerNameChange: (name: string) => void;
  readonly onClose: () => void;
}

/** Export as Markdown or JSON, from the result header (W-20, W-21). Exporting marks the work as exported. */
export function ExportDialog({ state, reviewerName, onReviewerNameChange, onClose }: ExportDialogProps) {
  const { controller, clock } = useSessionApi();
  const nameId = useId();
  const scopeHintId = useId();
  const withCases = hasCases(state.response, state.chain);
  const approvedCases = countDecisions(state.review, "testCase").approved;
  // With approved cases the export is the file that is loaded later to run them (X-32): that scope is the default.
  const [approvedOnly, setApprovedOnly] = useState(() => withCases && approvedCases > 0);
  const [lastExport, setLastExport] = useState("");
  const { improvement, cases } = state.chain;
  const includes = [
    improvement === null ? null : "la historia mejorada con sus cambios y su verificación",
    cases === null ? null : cases.closed ? "los casos de la historia cerrada" : "los casos provisionales, marcados como tales",
  ].filter((part) => part !== null);

  const run = (format: "md" | "json") => {
    const scope: ExportScope = withCases && approvedOnly ? "approved_test_cases" : "full";
    const exportedAt = new Date(clock.now());
    const input = {
      request: state.request,
      response: state.response,
      review: state.review,
      reviewerName,
      exportedAt,
      scope,
      round: state.round,
      chain: state.chain,
    };
    const content = format === "md" ? buildMarkdownExport(input) : buildJsonExport(input);
    const fileName = exportFileName(format, scope, exportedAt);
    downloadTextFile(fileName, content, format === "md" ? "text/markdown;charset=utf-8" : "application/json;charset=utf-8", clock);
    controller.markExported();
    // The status line is a live region inside the dialog, which is where a screen reader is listening.
    setLastExport(`Archivo ${fileName} generado en su equipo.`);
  };

  return (
    <Dialog
      title="Exportar la revisión"
      testIdPrefix="export"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="button button-primary" data-test-id="export-markdown" onClick={() => run("md")}>
            Exportar Markdown
          </button>
          <button type="button" className="button button-primary" data-test-id="export-json" onClick={() => run("json")}>
            Exportar JSON
          </button>
          <button type="button" className="button button-secondary" data-test-id="export-close" onClick={onClose}>
            Cerrar
          </button>
        </>
      }
    >
      <p className="notice" role="note" data-test-id="export-statement">
        {buildStatement(reviewerName, reviewProgress(state.review))}
      </p>
      <p className="hint">
        El archivo se genera en este navegador y no se envía a ningún servidor. Puede contener el texto de la historia: trátelo
        según su clasificación.
      </p>
      {includes.length === 0 ? null : (
        <p className="hint" data-test-id="export-includes">
          Incluye {includes.join(" y ")}.
        </p>
      )}
      <div className="field">
        <label htmlFor={nameId}>Nombre de quien revisa (opcional)</label>
        <input
          id={nameId}
          type="text"
          value={reviewerName}
          data-autofocus
          data-test-id="export-reviewer-name"
          onChange={(event) => onReviewerNameChange(event.currentTarget.value)}
        />
      </div>
      {withCases ? (
        <div className="field" data-test-id="export-scope">
          <label className="checkbox">
            <input
              type="checkbox"
              checked={approvedOnly}
              aria-describedby={scopeHintId}
              data-test-id="export-approved-only"
              onChange={(event) => setApprovedOnly(event.currentTarget.checked)}
            />
            Solo casos aprobados (para ejecutarlos después)
          </label>
          <p id={scopeHintId} className="hint" data-test-id="export-scope-hint">
            {approvedOnly
              ? "El archivo lleva únicamente los casos aprobados, sin los pendientes ni los rechazados. Es el que se carga después con «Ejecutar casos guardados» en la pantalla de inicio."
              : "El archivo lleva toda la revisión, con el estado de cada elemento: sirve como documentación. Marque la casilla para exportar solo los casos aprobados."}
          </p>
        </div>
      ) : null}
      <p role="status" className="muted" data-test-id="export-status">
        {lastExport}
      </p>
    </Dialog>
  );
}
