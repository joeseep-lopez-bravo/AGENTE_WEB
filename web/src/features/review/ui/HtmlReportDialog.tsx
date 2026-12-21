import { useEffect, useId, useRef, useState } from "react";
import {
  HTML_REPORT_CANCELLED_MESSAGE,
  HTML_REPORT_DIALOG_NOTES,
  HTML_REPORT_FAILED_MESSAGE,
  HTML_REPORT_PROGRESS_MESSAGE,
  HTML_REPORT_TOO_LARGE_MESSAGE,
  MAX_HTML_REPORT_BYTES,
  REPORT_FIELD_LABEL,
  REPORT_FIELD_MAX_LENGTH,
  buildRunReportHtml,
  evidenceIdsOf,
  htmlReportFileName,
  htmlReportSuccessMessage,
  inlineEvidenceImages,
  validateReportFields,
  type ExecutionHtmlInput,
  type ReportFieldErrors,
  type ReportFieldName,
  type ReportFields,
  type ReportGherkin,
  type RunSnapshot,
  type RunSource,
} from "../index";
import { useAnnounce, useSessionApi } from "./context";
import { Dialog } from "./Dialog";
import { downloadTextFile } from "./download";

interface HtmlReportDialogProps {
  readonly runId: string;
  readonly run: RunSnapshot;
  readonly baseUrl: string;
  readonly source: RunSource;
  readonly editedCaseIds: readonly string[];
  /** The Gherkin lines of the cases that have them, for the report. */
  readonly gherkin?: Readonly<Record<string, ReportGherkin>>;
  /** Called when the dialog closes. `message` is what to say next to the export buttons when a file was saved. */
  readonly onClose: (message?: string) => void;
}

type Phase =
  | { readonly kind: "form" }
  | { readonly kind: "working"; readonly done: number; readonly total: number }
  | { readonly kind: "failed"; readonly message: string };

const FIELD_ORDER: readonly ReportFieldName[] = ["title", "responsible", "reference"];

const isAbortError = (error: unknown): boolean => typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";

/**
 * The small dialog before the HTML report (X-74): three optional plain-text fields, then «Generar y descargar». It reads
 * the images of the run (progress and Cancel, which aborts the reads), builds the file in this browser and saves it. A
 * failure shows its Spanish message with a retry.
 */
export function HtmlReportDialog({ runId, run, baseUrl, source, editedCaseIds, gherkin = {}, onClose }: HtmlReportDialogProps) {
  const { runs, clock } = useSessionApi();
  const announce = useAnnounce();
  const baseId = useId();
  const formRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const [fields, setFields] = useState<ReportFields>({ title: "", responsible: "", reference: "" });
  const [errors, setErrors] = useState<ReportFieldErrors | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "form" });
  const [notice, setNotice] = useState("");

  // Leaving the dialog (or the page) stops the reads.
  useEffect(() => () => controllerRef.current?.abort(), []);

  // The buttons differ by phase: focus goes to the safe one of the new phase, never to the page behind.
  useEffect(() => {
    document.querySelector<HTMLElement>('[data-test-id="html-report-dialog"] [data-autofocus]')?.focus();
  }, [phase.kind]);

  useEffect(() => {
    if (errors !== null && Object.keys(errors).length > 0) {
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    }
  }, [errors]);

  if (runs === null) {
    return null;
  }
  const service = runs.service;
  const working = phase.kind === "working";

  const generate = async () => {
    if (working) {
      return;
    }
    const found = validateReportFields(fields);
    if (Object.keys(found).length > 0) {
      setErrors(found);
      return;
    }
    setErrors(null);
    setNotice("");
    const controller = new AbortController();
    controllerRef.current = controller;
    const exportedAt = new Date(clock.now());
    const input: ExecutionHtmlInput = {
      run,
      baseUrl,
      source,
      editedCaseIds,
      gherkin,
      exportedAt,
      title: fields.title,
      responsible: fields.responsible,
      reference: fields.reference,
    };
    const ids = evidenceIdsOf(input);
    setPhase({ kind: "working", done: 0, total: ids.length });
    try {
      const outcome = await inlineEvidenceImages({
        service,
        clock,
        runId,
        ids,
        signal: controller.signal,
        // The document around the images, so that the 100 MB limit is about the whole file.
        overheadBytes: buildRunReportHtml(input, new Map()).length,
        onProgress: (done, total) => setPhase({ kind: "working", done, total }),
      });
      if (controller.signal.aborted) {
        return;
      }
      if (!outcome.ok) {
        setPhase({ kind: "failed", message: outcome.message });
        return;
      }
      const html = buildRunReportHtml(input, outcome.images);
      if (html.length > MAX_HTML_REPORT_BYTES) {
        setPhase({ kind: "failed", message: HTML_REPORT_TOO_LARGE_MESSAGE });
        return;
      }
      const fileName = htmlReportFileName(exportedAt);
      downloadTextFile(fileName, html, "text/html;charset=utf-8", clock);
      const message = htmlReportSuccessMessage(fileName);
      announce(message);
      onClose(message);
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        return;
      }
      setPhase({ kind: "failed", message: HTML_REPORT_FAILED_MESSAGE });
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    }
  };

  /** Cancelling while it works aborts the reads and goes back to the form; otherwise it closes. */
  const cancel = () => {
    if (working) {
      controllerRef.current?.abort();
      controllerRef.current = null;
      setNotice(HTML_REPORT_CANCELLED_MESSAGE);
      announce(HTML_REPORT_CANCELLED_MESSAGE);
      setPhase({ kind: "form" });
      return;
    }
    onClose();
  };

  const footer =
    phase.kind === "working" ? (
      <button type="button" className="button button-secondary" data-autofocus data-test-id="html-report-cancel" onClick={cancel}>
        Cancelar
      </button>
    ) : phase.kind === "failed" ? (
      <>
        <button type="button" className="button button-secondary" data-test-id="html-report-close" onClick={cancel}>
          Cerrar
        </button>
        <button type="button" className="button button-primary" data-autofocus data-test-id="html-report-retry" onClick={() => void generate()}>
          Reintentar
        </button>
      </>
    ) : (
      <>
        <button type="button" className="button button-secondary" data-autofocus data-test-id="html-report-cancel" onClick={cancel}>
          Cancelar
        </button>
        <button type="button" className="button button-primary" data-test-id="html-report-generate" onClick={() => void generate()}>
          Generar y descargar
        </button>
      </>
    );

  return (
    <Dialog
      title="Informe de ejecución en HTML"
      description="Un solo archivo con todos los pasos y sus imágenes, para abrir o compartir sin conexión."
      testIdPrefix="html-report"
      wide
      onClose={cancel}
      footer={footer}
    >
      <div ref={formRef}>
        <ul className="plain-list" aria-label="Qué contiene y qué tener en cuenta" data-test-id="html-report-notes">
          {HTML_REPORT_DIALOG_NOTES.map((line) => (
            <li key={line}>
              <p className="notice" role="note">
                {line}
              </p>
            </li>
          ))}
        </ul>

        {phase.kind === "working" ? (
          <div data-test-id="html-report-progress-block">
            <p role="status" data-test-id="html-report-progress">
              {HTML_REPORT_PROGRESS_MESSAGE(phase.done, phase.total)}
            </p>
            <progress className="budget-meter" max={Math.max(phase.total, 1)} value={phase.done} aria-hidden="true" />
          </div>
        ) : (
          <>
            {FIELD_ORDER.map((name) => {
              const id = `${baseId}-${name}`;
              const errorId = `${id}-error`;
              const error = errors?.[name];
              return (
                <div className="field" key={name}>
                  <label htmlFor={id}>{REPORT_FIELD_LABEL[name]}</label>
                  <input
                    id={id}
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={fields[name]}
                    aria-describedby={error === undefined ? undefined : errorId}
                    {...(error === undefined ? {} : { "aria-invalid": true as const })}
                    data-test-id={`html-report-${name}`}
                    onChange={(event) => setFields({ ...fields, [name]: event.currentTarget.value })}
                  />
                  <p className="hint">Hasta {REPORT_FIELD_MAX_LENGTH} caracteres, solo texto.</p>
                  {error === undefined ? null : (
                    <p id={errorId} className="field-error" data-test-id={`html-report-${name}-error`}>
                      Error: {error}
                    </p>
                  )}
                </div>
              );
            })}
            {notice === "" ? null : (
              <p role="status" className="hint" data-test-id="html-report-notice-status">
                {notice}
              </p>
            )}
          </>
        )}

        {phase.kind === "failed" ? (
          <p className="notice notice-error" role="alert" data-test-id="html-report-error">
            {phase.message}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
