import { useState } from "react";
import { motion } from "motion/react";
import {
  Activity,
  CheckCircle2,
  Clock,
  Cpu,
  Eye,
  FileCode,
  FileDown,
  FileJson,
  FileText,
  Globe,
  Layers,
  RotateCcw,
  XCircle,
} from "lucide-react";
import {
  CASE_STATUS_LABEL,
  CONNECTION_LOST_MESSAGE,
  DRIFT_BLOCKED_NOTE,
  EXPLORATION_LABEL,
  GIVE_UP_NOTE,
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
  describeRow,
  describeStepKind,
  describeStepLine,
  formatRunDuration,
  formatTokens,
  hasUsefulObservation,
  isDriftReason,
  isGiveUpNote,
  runExportFileName,
  tokenUsageOf,
  totalsOf,
  tracedCasesOf,
  verificationView,
  type CaseProgress,
  type RowProgress,
  type RunSnapshot,
  type RunSource,
  type StepProgress,
} from "../index";
import { useRunState, useSessionApi } from "./context";
import type { CaseResult } from "@contract";
import { downloadTextFile } from "./download";
import { HtmlReportDialog } from "./HtmlReportDialog";
import { testId } from "./ids";
import { StepImage } from "./StepImage";

const EXECUTIVE_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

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

function StepItem({
  caseId,
  runId,
  step,
}: {
  readonly caseId: string;
  readonly runId: string | null;
  readonly step: StepProgress;
}) {
  const { runs } = useSessionApi();
  const base = testId("execution-step", caseId, step.index);
  const screenshotUrl =
    step.screenshot === undefined || runId === null || runs === null ? "" : runs.service.evidenceUrl(runId, step.screenshot);
  const verification = verificationView(step);
  return (
    <li className={`run-step run-step-${step.status}`} data-test-id={base}>
      <div className="run-step-head">
        <span className={chipClass(step.status)} data-test-id={`${base}-status`}>
          <span className="sr-only">Estado: </span>
          {STEP_STATUS_LABEL[step.status]}
        </span>{" "}
        <span className="chip" data-test-id={`${base}-advances`}>
          {describeStepKind(step)}
        </span>{" "}
        <span className="run-step-title">
          {step.index}. {describeStepLine(step)}
        </span>
      </div>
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
      {verification === null ? null : (
        <p className="hint" data-test-id={`${base}-verified`}>
          <strong>{verification.headline}</strong>
          {verification.interpretation === undefined ? null : <> {verification.interpretation}</>}
        </p>
      )}
      <StepImage base={base} step={step} src={screenshotUrl} />
    </li>
  );
}

interface DetailProps {
  readonly base: string;
  readonly caseId: string;
  readonly runId: string | null;
  readonly steps: readonly StepProgress[];
  readonly failure: CaseResult["failure"];
  /** The label of the list for a screen reader: the case, or the row of an outline. */
  readonly listLabel: string;
  readonly stepKeyPrefix?: string;
}

/** The steps of a case or of one row of an outline, and why it failed. */
function RunDetail({ base, caseId, runId, steps, failure, listLabel, stepKeyPrefix = caseId }: DetailProps) {
  const { runs } = useSessionApi();
  const screenshotUrl =
    failure?.screenshot === undefined || runId === null || runs === null ? "" : runs.service.evidenceUrl(runId, failure.screenshot);
  return (
    <>
      {steps.length === 0 ? null : (
        <ol className="run-steps" aria-label={listLabel}>
          {steps.map((step) => (
            <StepItem key={step.index} caseId={stepKeyPrefix} runId={runId} step={step} />
          ))}
        </ol>
      )}
      {failure === undefined ? null : (
        <div className="notice notice-error" role="note" data-test-id={`${base}-failure`}>
          <p>
            <strong>Falló en el paso {failure.stepIndex}:</strong> {failure.description}
          </p>
          <div className="failure-diff-grid">
            <p className="failure-diff-box" data-test-id={`${base}-expected`}>
              <strong>Esperado:</strong> {failure.expected}
            </p>
            <p className="failure-diff-box" data-test-id={`${base}-observed`}>
              <strong>Observado:</strong> {failure.observed}
            </p>
          </div>
          {screenshotUrl === "" ? null : (
            <img
              className="run-screenshot"
              src={screenshotUrl}
              loading="lazy"
              alt={`Captura de pantalla de la aplicación en el momento en que falló el paso ${failure.stepIndex} del caso ${caseId}`}
              data-test-id={`${base}-screenshot`}
            />
          )}
        </div>
      )}
    </>
  );
}

/** One row of a Scenario Outline: «Ejemplo 1 de 3», its verdict, its steps and, if it failed, why (G-14). */
function RowItem({ caseId, row, runId }: { readonly caseId: string; readonly row: RowProgress; readonly runId: string | null }) {
  const base = testId("execution-case", caseId, "row", row.index);
  const label = describeRow(row);
  return (
    <li className={`run-row run-row-${row.status}`} data-test-id={base}>
      <div className="run-row-head">
        <span data-test-id={`${base}-label`}>{label}</span>
        <span className={chipClass(row.status)} data-test-id={`${base}-verdict`}>
          <span className="sr-only">Estado: </span>
          {CASE_STATUS_LABEL[row.status]}
        </span>
      </div>
      {describeCaseProgress(row) === null ? null : (
        <p className="hint" data-test-id={`${base}-progress`}>
          {describeCaseProgress(row)}
        </p>
      )}
      {row.result?.reason === undefined ? null : (
        <p className="hint" data-test-id={`${base}-reason`}>
          {row.status === "blocked" ? "Por qué no se ejecutó" : "Motivo (detalle técnico)"}: {row.result.reason}
        </p>
      )}
      <RunDetail
        base={base}
        caseId={caseId}
        runId={runId}
        steps={row.steps}
        failure={row.result?.failure}
        listLabel={`Pasos del caso ${caseId}, ${label.toLowerCase()}`}
        stepKeyPrefix={`${caseId}-row-${row.index}`}
      />
    </li>
  );
}

function CaseItem({ item, runId }: { readonly item: CaseProgress; readonly runId: string | null }) {
  const base = testId("execution-case", item.caseId);
  const { result } = item;
  return (
    <motion.li
      className={`row run-case run-case-${item.status}`}
      data-test-id={base}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: EXECUTIVE_EASE }}
    >
      <div className="row-main">
        <p className="row-text">
          <strong>{item.caseId}</strong> · {item.title}
        </p>
        <span className={chipClass(item.status)} data-test-id={`${base}-verdict`}>
          <span className="sr-only">Estado: </span>
          {CASE_STATUS_LABEL[item.status]}
        </span>
      </div>
      {item.rows !== undefined || describeCaseProgress(item) === null ? null : (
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
          {item.status === "blocked" && !isDriftReason(result.reason) ? "Por qué se detuvo" : "Motivo (detalle técnico)"}:{" "}
          {result.reason}
        </p>
      )}
      {item.rows === undefined ? (
        <RunDetail base={base} caseId={item.caseId} runId={runId} steps={item.steps} failure={result?.failure} listLabel={`Pasos del caso ${item.caseId}`} />
      ) : (
        <ol className="run-steps" aria-label={`Ejemplos del caso ${item.caseId}`} data-test-id={`${base}-rows`}>
          {item.rows.map((row) => (
            <RowItem key={row.index} caseId={item.caseId} row={row} runId={runId} />
          ))}
        </ol>
      )}
    </motion.li>
  );
}

function Summary({ run, source }: { readonly run: RunSnapshot; readonly source: RunSource }) {
  const totals = totalsOf(run);
  const usage = run.result?.usage;
  const budget = tokenUsageOf(run);
  return (
    <ul
      className="plain-list run-summary run-telemetry-grid"
      aria-label="Resumen de la ejecución"
      data-test-id="execution-summary"
    >
      <li className="telemetry-card" data-test-id="execution-source">
        <strong>
          <Layers size={13} aria-hidden="true" />
          Origen de los casos:
        </strong>{" "}
        {RUN_SOURCE_LABEL[source]}
      </li>
      <li className="telemetry-card">
        <strong>
          <Activity size={13} aria-hidden="true" />
          Estado:
        </strong>{" "}
        <span data-test-id="execution-status">{RUN_STATUS_LABEL[run.status]}</span>
      </li>
      <li className="telemetry-card" data-test-id="execution-totals">
        <strong>
          <CheckCircle2 size={13} aria-hidden="true" />
          Resultado:
        </strong>{" "}
        {totals.passed} pasaron, {totals.failed} fallaron, {totals.blocked} bloqueados.
      </li>
      <li className="telemetry-card" data-test-id="execution-duration">
        <strong>
          <Clock size={13} aria-hidden="true" />
          Duración:
        </strong>{" "}
        {formatRunDuration(run.durationMs)}
      </li>
      <li className="telemetry-card" data-test-id="execution-model">
        <strong>
          <Cpu size={13} aria-hidden="true" />
          Modelo:
        </strong>{" "}
        {run.model}
      </li>
      {usage === undefined ? null : (
        <li className="telemetry-card" data-test-id="execution-tokens">
          <strong>
            <Activity size={13} aria-hidden="true" />
            Tokens:
          </strong>{" "}
          {formatTokens(usage.totalTokens)} ({formatTokens(usage.promptTokens)} de entrada,{" "}
          {formatTokens(usage.completionTokens)} de salida)
          {run.result === undefined ? null : ` en ${run.result.modelCalls} decisiones del agente`}
        </li>
      )}
      {budget === null ? null : (
        <li className="telemetry-card" data-test-id="execution-budget">
          <strong>
            <Cpu size={13} aria-hidden="true" />
            Presupuesto de tokens:
          </strong>{" "}
          {formatTokens(budget.used)} de {formatTokens(budget.budget)} ({budget.percent} %)
          {budget.exhausted
            ? ". Se agotó: el caso en curso y los siguientes quedaron bloqueados, y se conservaron los resultados obtenidos."
            : ""}
          <progress className="budget-meter" max={100} value={budget.percent} aria-hidden="true" />
        </li>
      )}
      <li className="telemetry-card" data-test-id="execution-exploration">
        <strong>
          <Globe size={13} aria-hidden="true" />
          Exploración de la aplicación:
        </strong>{" "}
        {EXPLORATION_LABEL[run.progress.exploration]}
        {run.progress.exploration === "ok" ? ` (${run.progress.pagesExplored} páginas leídas)` : ""}
      </li>
      <li className="telemetry-card">
        <strong>
          <Eye size={13} aria-hidden="true" />
          Navegador visible:
        </strong>{" "}
        {run.headed ? "sí" : "no"}
      </li>
    </ul>
  );
}

export function ExecutionTab() {
  const { runs, clock } = useSessionApi();
  const state = useRunState();
  const [exportStatus, setExportStatus] = useState("");
  const [htmlOpen, setHtmlOpen] = useState(false);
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
    const input = {
      run,
      baseUrl: view.baseUrl,
      source: view.source,
      editedCaseIds: view.editedCaseIds,
      gherkin: view.gherkin,
      exportedAt: new Date(clock.now()),
    };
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
          <button
            type="button"
            className="button button-small button-secondary"
            data-test-id="execution-retry"
            onClick={() => runs.controller.retryConnection()}
          >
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
        <p role="status" className="processing-status" data-test-id="execution-starting">
          <span className="spinner" aria-hidden="true" />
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
            <XCircle size={15} aria-hidden="true" />
            {view.cancelling ? "Cancelando…" : "Cancelar la ejecución"}
          </button>
          <span className="hint">
            Al cancelar, el navegador se cierra en unos segundos y se conservan los resultados ya obtenidos.
          </span>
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
        <section
          className="execution-export-card"
          aria-labelledby="execution-export-heading"
          data-test-id="execution-export"
        >
          <h3 id="execution-export-heading" className="panel-title">
            Exportar entregables de ejecución
          </h3>
          <div className="button-row">
            <button
              type="button"
              className="button button-secondary"
              aria-disabled={plans.length === 0}
              data-test-id="execution-export-spec"
              onClick={() => download("spec")}
            >
              <FileCode size={15} aria-hidden="true" />
              Descargar script de Playwright
            </button>
            <button
              type="button"
              className="button button-secondary"
              data-test-id="execution-export-json"
              onClick={() => download("json")}
            >
              <FileJson size={15} aria-hidden="true" />
              Descargar informe (JSON)
            </button>
            <button
              type="button"
              className="button button-secondary"
              data-test-id="execution-export-txt"
              onClick={() => download("txt")}
            >
              <FileText size={15} aria-hidden="true" />
              Descargar informe (texto)
            </button>
            <button
              type="button"
              className="button button-secondary"
              aria-haspopup="dialog"
              data-test-id="execution-export-html"
              onClick={() => setHtmlOpen(true)}
            >
              <FileDown size={15} aria-hidden="true" />
              Descargar informe (HTML)
            </button>
            <button
              type="button"
              className="button button-secondary"
              data-test-id="execution-run-again"
              onClick={() => runs.controller.openConfig()}
            >
              <RotateCcw size={15} aria-hidden="true" />
              Ejecutar de nuevo
            </button>
          </div>
          <p className="hint">
            El script se escribe con lo que el agente hizo y funcionó, más las comprobaciones que el ejecutor aceptó (sin
            las propuestas rechazadas), y lee los datos de prueba de variables de entorno <code>TEST_DATA_NOMBRE</code>:
            no contiene ningún valor. Ambos archivos se generan en este navegador y dicen que todo veredicto está
            pendiente de revisión humana.
          </p>
          <p className="hint" data-test-id="execution-export-html-hint">
            El informe HTML es un solo archivo con todos los pasos y sus imágenes: se abre sin conexión y no ejecuta nada.
          </p>
          <p role="status" className="muted" data-test-id="execution-export-status">
            {exportStatus}
          </p>
        </section>
      ) : null}
      {htmlOpen && finished && run !== null && view.runId !== null ? (
        <HtmlReportDialog
          runId={view.runId}
          run={run}
          baseUrl={view.baseUrl}
          source={view.source}
          editedCaseIds={view.editedCaseIds}
          gherkin={view.gherkin}
          onClose={(message) => {
            setHtmlOpen(false);
            if (message !== undefined) {
              setExportStatus(message);
            }
          }}
        />
      ) : null}
    </div>
  );
}