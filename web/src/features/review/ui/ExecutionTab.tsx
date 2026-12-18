import { useState } from "react";
import {
  CASE_STATUS_LABEL,
  CONNECTION_LOST_MESSAGE,
  DRIFT_BLOCKED_NOTE,
  EXPLORATION_LABEL,
  IMAGES_NOTICE,
  REFUSED_STEP_NOTE,
  RUN_NOTICE,
  RUN_SOURCE_LABEL,
  RUN_STATUS_LABEL,
  STEP_STATUS_LABEL,
  buildPlaywrightSpecFile,
  buildRunReportJson,
  buildRunReportText,
  describeCaseProgress,
  describeStepKind,
  describeStepLine,
  formatRunDuration,
  formatTokens,
  GIVE_UP_NOTE,
  hasUsefulObservation,
  isDriftReason,
  isGiveUpNote,
  runExportFileName,
  tokenUsageOf,
  totalsOf,
  tracedCasesOf,
  type CaseProgress,
  type RunSnapshot,
  type RunSource,
  type StepProgress,
} from "../index";
import { useSessionApi, useRunState } from "./context";
import { downloadTextFile } from "./download";
import { testId } from "./ids";
import { StepImage } from "./StepImage";

/** Reuses the chips of the review: green, red, yellow and the neutral one, each with its word beside it. */
function chipClass(status: CaseProgress["status"] | StepProgress["status"]): string {
  switch (status) {
    case "passed":
    case "ok":
      return "chip chip-approved";
    case "failed":
      return "chip chip-rejected";
    case "blocked":
    case "refused":
      return "chip chip-provisional";
    default:
      return "chip";
  }
}

function StepItem({ caseId, runId, step }: { readonly caseId: string; readonly runId: string | null; readonly step: StepProgress }) {
  const { runs } = useSessionApi();
  const base = testId("execution-step", caseId, step.index);
  const screenshotUrl = step.screenshot === undefined || runId === null || runs === null ? "" : runs.service.evidenceUrl(runId, step.screenshot);
  return (
    <li className="run-step" data-test-id={base}>
      <span className={chipClass(step.status)} data-test-id={`${base}-status`}>
        <span className="sr-only">Estado: </span>
        {STEP_STATUS_LABEL[step.status]}
      </span>{" "}
      <span className="chip" data-test-id={`${base}-advances`}>
        {describeStepKind(step)}
      </span>{" "}
      <span>
        {step.index}. {describeStepLine(step)}
      </span>
      <p className="hint" data-test-id={`${base}-reason`}>
        <strong>Razón del agente:</strong> {step.reason}
      </p>
      {isGiveUpNote(step) ? (
        <p className="hint" data-test-id={`${base}-giveup`}>
          {GIVE_UP_NOTE}
        </p>
      ) : step.status === "refused" ? (
        <p className="hint" data-test-id={`${base}-refused`}>
          {REFUSED_STEP_NOTE}
        </p>
      ) : null}
      {!isGiveUpNote(step) && (step.status === "failed" || step.status === "refused") && step.observed !== undefined ? (
        <p className="hint" data-test-id={`${base}-observed`}>
          Observado: {step.observed}
        </p>
      ) : null}
      {hasUsefulObservation(step) ? (
        <p className="hint" data-test-id={`${base}-strategy`}>
          Cómo se cerró: {step.observed}
        </p>
      ) : null}
      <StepImage base={base} step={step} src={screenshotUrl} />
    </li>
  );
}

function CaseItem({ item, runId }: { readonly item: CaseProgress; readonly runId: string | null }) {
  const { runs } = useSessionApi();
  const base = testId("execution-case", item.caseId);
  const { result } = item;
  const failure = result?.failure;
  const screenshotUrl =
    failure?.screenshot === undefined || runId === null || runs === null ? "" : runs.service.evidenceUrl(runId, failure.screenshot);
  return (
    <li className="row run-case" data-test-id={base}>
      <div className="row-main">
        <p className="row-text">
          <strong>{item.caseId}</strong> · {item.title}
        </p>
        <span className={chipClass(item.status)} data-test-id={`${base}-verdict`}>
          <span className="sr-only">Estado: </span>
          {CASE_STATUS_LABEL[item.status]}
        </span>
      </div>
      {describeCaseProgress(item) === null ? null : (
        <p className="hint" data-test-id={`${base}-progress`}>
          {describeCaseProgress(item)}
        </p>
      )}
      {item.status === "blocked" && isDriftReason(result?.reason) ? (
        <p className="notice notice-warning" role="note" data-test-id={`${base}-drift`}>
          {DRIFT_BLOCKED_NOTE}
        </p>
      ) : null}
      {result?.reason === undefined ? null : (
        <p className="hint" data-test-id={`${base}-reason`}>
          {item.status === "blocked" && !isDriftReason(result.reason) ? "Por qué se detuvo" : "Motivo (detalle técnico)"}: {result.reason}
        </p>
      )}
      {item.steps.length === 0 ? null : (
        <ol className="run-steps" aria-label={`Pasos del caso ${item.caseId}`}>
          {item.steps.map((step) => (
            <StepItem key={step.index} caseId={item.caseId} runId={runId} step={step} />
          ))}
        </ol>
      )}
      {failure === undefined ? null : (
        <div className="notice notice-error" role="note" data-test-id={`${base}-failure`}>
          <p>
            <strong>Falló en el paso {failure.stepIndex}:</strong> {failure.description}
          </p>
          <p data-test-id={`${base}-expected`}>
            <strong>Esperado:</strong> {failure.expected}
          </p>
          <p data-test-id={`${base}-observed`}>
            <strong>Observado:</strong> {failure.observed}
          </p>
          {screenshotUrl === "" ? null : (
            <img
              className="run-screenshot"
              src={screenshotUrl}
              loading="lazy"
              alt={`Captura de pantalla de la aplicación en el momento en que falló el paso ${failure.stepIndex} del caso ${item.caseId}`}
              data-test-id={`${base}-screenshot`}
            />
          )}
        </div>
      )}
    </li>
  );
}

function Summary({ run, source }: { readonly run: RunSnapshot; readonly source: RunSource }) {
  const totals = totalsOf(run);
  const usage = run.result?.usage;
  const budget = tokenUsageOf(run);
  return (
    <ul className="plain-list run-summary" aria-label="Resumen de la ejecución" data-test-id="execution-summary">
      <li data-test-id="execution-source">
        <strong>Origen de los casos:</strong> {RUN_SOURCE_LABEL[source]}
      </li>
      <li>
        <strong>Estado:</strong> <span data-test-id="execution-status">{RUN_STATUS_LABEL[run.status]}</span>
      </li>
      <li data-test-id="execution-totals">
        <strong>Resultado:</strong> {totals.passed} pasaron, {totals.failed} fallaron, {totals.blocked} bloqueados.
      </li>
      <li data-test-id="execution-duration">
        <strong>Duración:</strong> {formatRunDuration(run.durationMs)}
      </li>
      <li data-test-id="execution-model">
        <strong>Modelo:</strong> {run.model}
      </li>
      {usage === undefined ? null : (
        <li data-test-id="execution-tokens">
          <strong>Tokens:</strong> {formatTokens(usage.totalTokens)} ({formatTokens(usage.promptTokens)} de entrada, {formatTokens(usage.completionTokens)} de salida)
          {run.result === undefined ? null : ` en ${run.result.modelCalls} decisiones del agente`}
        </li>
      )}
      {budget === null ? null : (
        <li data-test-id="execution-budget">
          <strong>Presupuesto de tokens:</strong> {formatTokens(budget.used)} de {formatTokens(budget.budget)} ({budget.percent} %)
          {budget.exhausted ? ". Se agotó: el caso en curso y los siguientes quedaron bloqueados, y se conservaron los resultados obtenidos." : ""}
        </li>
      )}
      <li data-test-id="execution-exploration">
        <strong>Exploración de la aplicación:</strong> {EXPLORATION_LABEL[run.progress.exploration]}
        {run.progress.exploration === "ok" ? ` (${run.progress.pagesExplored} páginas leídas)` : ""}
      </li>
      <li>
        <strong>Navegador visible:</strong> {run.headed ? "sí" : "no"}
      </li>
    </ul>
  );
}

/** The "Ejecución" view (X-22): progress while the run goes on, then the result and the exports (X-23). */
export function ExecutionTab() {
  const { runs, clock } = useSessionApi();
  const state = useRunState();
  const [exportStatus, setExportStatus] = useState("");
  const view = state.view;
  if (runs === null || view === null) {
    return <p className="muted">Todavía no hay ninguna ejecución.</p>;
  }
  const { run } = view;
  const running = state.phase === "running";
  const finished = state.phase === "finished";
  const plans = run === null ? [] : tracedCasesOf(run.result);

  const download = (kind: "spec" | "json" | "txt") => {
    if (run === null) {
      return;
    }
    const input = { run, baseUrl: view.baseUrl, source: view.source, editedCaseIds: view.editedCaseIds, exportedAt: new Date(clock.now()) };
    const fileName = runExportFileName(kind, input.exportedAt);
    if (kind === "spec") {
      const spec = buildPlaywrightSpecFile(input);
      if (!spec.ok) {
        setExportStatus(spec.reason);
        return;
      }
      downloadTextFile(fileName, spec.content, "text/plain;charset=utf-8", clock);
    } else if (kind === "json") {
      downloadTextFile(fileName, buildRunReportJson(input), "application/json;charset=utf-8", clock);
    } else {
      downloadTextFile(fileName, buildRunReportText(input), "text/plain;charset=utf-8", clock);
    }
    setExportStatus(`Archivo ${fileName} generado en su equipo.`);
  };

  return (
    <div data-test-id="view-execution">
      <p className="notice" role="note" data-test-id="execution-notice">
        {RUN_NOTICE}
      </p>
      <p className="hint" data-test-id="execution-images-notice">
        {IMAGES_NOTICE}
      </p>

      {view.connection === "lost" ? (
        <div className="notice notice-warning" role="alert" data-test-id="execution-connection-lost">
          <p>{CONNECTION_LOST_MESSAGE}</p>
          <button type="button" className="button button-small button-secondary" data-test-id="execution-retry" onClick={() => runs.controller.retryConnection()}>
            Reintentar
          </button>
        </div>
      ) : null}
      {view.problem === null ? null : (
        <p className="notice notice-warning" role="note" data-test-id="execution-problem">
          {view.problem}
        </p>
      )}
      {run?.error === undefined ? null : (
        <p className="notice notice-error" role="alert" data-test-id="execution-error">
          {run.error}
        </p>
      )}

      {run === null ? (
        <p role="status" data-test-id="execution-starting">
          Iniciando la ejecución…
        </p>
      ) : (
        <Summary run={run} source={view.source} />
      )}

      {running ? (
        <div className="button-row">
          <button
            type="button"
            className="button button-secondary"
            aria-disabled={view.cancelling}
            data-test-id="execution-cancel"
            onClick={() => runs.controller.cancel()}
          >
            {view.cancelling ? "Cancelando…" : "Cancelar la ejecución"}
          </button>
          <span className="hint">Al cancelar, el navegador se cierra en unos segundos y se conservan los resultados ya obtenidos.</span>
        </div>
      ) : null}

      {run === null ? null : (
        <ul className="row-list" aria-label="Casos ejecutados" data-test-id="execution-cases">
          {run.progress.cases.map((item) => (
            <CaseItem key={item.caseId} item={item} runId={view.runId} />
          ))}
        </ul>
      )}

      {finished && run !== null ? (
        <section aria-labelledby="execution-export-heading" data-test-id="execution-export">
          <h3 id="execution-export-heading">Exportar</h3>
          <div className="button-row">
            <button
              type="button"
              className="button button-secondary"
              aria-disabled={plans.length === 0}
              data-test-id="execution-export-spec"
              onClick={() => download("spec")}
            >
              Descargar script de Playwright
            </button>
            <button type="button" className="button button-secondary" data-test-id="execution-export-json" onClick={() => download("json")}>
              Descargar informe (JSON)
            </button>
            <button type="button" className="button button-secondary" data-test-id="execution-export-txt" onClick={() => download("txt")}>
              Descargar informe (texto)
            </button>
            <button type="button" className="button button-secondary" data-test-id="execution-run-again" onClick={() => runs.controller.openConfig()}>
              Ejecutar de nuevo
            </button>
          </div>
          <p className="hint">
            El script se escribe con lo que el agente hizo y funcionó, más las comprobaciones que el ejecutor aceptó (sin las propuestas
            rechazadas), y lee los datos de prueba de variables de entorno <code>TEST_DATA_NOMBRE</code>: no contiene ningún valor.
            Ambos archivos se generan en este navegador y dicen que todo veredicto está pendiente de revisión humana.
          </p>
          <p role="status" className="muted" data-test-id="execution-export-status">
            {exportStatus}
          </p>
        </section>
      ) : null}
    </div>
  );
}
