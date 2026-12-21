import { useId, useRef, useState } from "react";
import {
  EXECUTION_TEST_DATA_CHECKBOX_LABEL,
  EXECUTION_TEST_DATA_EXPORT_WARNING,
  MAX_TEST_DATA_ROWS,
  buildFeatureExport,
  buildJsonExport,
  buildMarkdownExport,
  buildStatement,
  countDecisions,
  exportFileName,
  gherkinCasesToExport,
  hasCases,
  reviewProgress,
  validateTestDataRows,
  type CompletedState,
  type ExecutionTestDataEntry,
  type ExportScope,
  type RowErrors,
} from "../index";
import { useExamples, useSessionApi } from "./context";
import { Dialog } from "./Dialog";
import { downloadTextFile } from "./download";
import { TestDataEditor, useTestDataRows } from "./TestDataEditor";

interface ExportDialogProps {
  readonly state: CompletedState;
  readonly reviewerName: string;
  readonly onReviewerNameChange: (name: string) => void;
  readonly onClose: () => void;
}

/** Export as Markdown or JSON, from the result header (W-20, W-21). Exporting marks the work as exported. */
export function ExportDialog({ state, reviewerName, onReviewerNameChange, onClose }: ExportDialogProps) {
  const { controller, clock, testData } = useSessionApi();
  const { typed: typedExamples } = useExamples();
  const nameId = useId();
  const scopeHintId = useId();
  const dataHintId = useId();
  // The test data are never in the file unless the person asks for it, and the box is off again every time the dialog opens (X-84).
  const [includeData, setIncludeData] = useState(false);
  const { rows, setRows, clear: clearTestData } = useTestDataRows(testData);
  const [dataErrors, setDataErrors] = useState<Readonly<Record<string, RowErrors>> | undefined>(undefined);
  const dataRef = useRef<HTMLDivElement>(null);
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

  const run = (format: "md" | "json" | "feature") => {
    const scope: ExportScope = withCases && approvedOnly ? "approved_test_cases" : "full";
    let executionTestData: readonly ExecutionTestDataEntry[] | undefined;
    if (includeData) {
      const checked = validateTestDataRows(rows);
      if (Object.keys(checked.rowErrors).length > 0) {
        setDataErrors(checked.rowErrors);
        window.setTimeout(() => dataRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
        return;
      }
      setDataErrors(undefined);
      executionTestData = checked.entries;
    }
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
      ...(executionTestData === undefined ? {} : { executionTestData }),
      // The tables the person completed go in the file only with the test data, under the same box (G-15).
      ...(executionTestData === undefined ? {} : { executionExamples: typedExamples }),
    };
    if (format === "feature") {
      const feature = buildFeatureExport(input);
      if (feature === null) {
        return;
      }
      downloadTextFile(feature.fileName, feature.content, "text/plain;charset=utf-8", clock);
      controller.markExported();
      setLastExport(`Archivo ${feature.fileName} generado en su equipo.`);
      return;
    }
    const content = format === "md" ? buildMarkdownExport(input) : buildJsonExport(input);
    const fileName = exportFileName(format, scope, exportedAt);
    downloadTextFile(fileName, content, format === "md" ? "text/markdown;charset=utf-8" : "application/json;charset=utf-8", clock);
    controller.markExported();
    // The status line is a live region inside the dialog, which is where a screen reader is listening.
    setLastExport(`Archivo ${fileName} generado en su equipo.`);
  };
  // ".feature" is offered only when at least one case of the file has Gherkin (G-06).
  const hasFeature =
    withCases &&
    gherkinCasesToExport({
      request: state.request,
      response: state.response,
      review: state.review,
      reviewerName,
      exportedAt: new Date(clock.now()),
      scope: approvedOnly ? "approved_test_cases" : "full",
      chain: state.chain,
    }).length > 0;

  return (
    <Dialog
      title="Exportar la revisión"
      testIdPrefix="export"
      extraWide
      onClose={onClose}
      footer={
        <>
          <button type="button" className="button button-primary" data-test-id="export-markdown" onClick={() => run("md")}>
            Exportar Markdown
          </button>
          <button type="button" className="button button-primary" data-test-id="export-json" onClick={() => run("json")}>
            Exportar JSON
          </button>
          {hasFeature ? (
            <button type="button" className="button button-primary" data-test-id="export-feature" onClick={() => run("feature")}>
              Exportar .feature
            </button>
          ) : null}
          <button type="button" className="button button-secondary" data-test-id="export-close" onClick={onClose}>
            Cerrar
          </button>
        </>
      }
    >
      <p className="notice" role="note" data-test-id="export-statement">
        {buildStatement(reviewerName, reviewProgress(state.review, state.response))}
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
      <div className="field" data-test-id="export-data-section" ref={dataRef}>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={includeData}
            aria-describedby={dataHintId}
            data-test-id="export-include-data"
            onChange={(event) => setIncludeData(event.currentTarget.checked)}
          />
          {EXECUTION_TEST_DATA_CHECKBOX_LABEL}
        </label>
        <p id={dataHintId} className="notice notice-warning" role="note" data-test-id="export-data-warning">
          {EXECUTION_TEST_DATA_EXPORT_WARNING}
        </p>
        {includeData ? (
          <TestDataEditor
            idPrefix="export-data"
            hintTestId="export-data-hint"
            hint={`Estos datos se escribirán en el archivo exportado, con su valor, y son los mismos que pide el diálogo de ejecución.${hasFeature ? " También se escriben los valores de las tablas de ejemplos que haya completado." : ""}`}
            rows={rows}
            onRowsChange={(next) => {
              setDataErrors(undefined);
              setRows(next);
            }}
            onClear={clearTestData}
            errors={dataErrors}
            maxRows={MAX_TEST_DATA_ROWS}
          />
        ) : null}
      </div>
      <p role="status" className="muted" data-test-id="export-status">
        {lastExport}
      </p>
    </Dialog>
  );
}
