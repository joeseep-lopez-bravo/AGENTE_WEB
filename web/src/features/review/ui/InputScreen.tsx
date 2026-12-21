import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import {
  ArrowRight,
  BookOpen,
  FileText,
  Globe,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  EXAMPLE_STORIES,
  GHERKIN_CHECKBOX_HINT,
  GHERKIN_CHECKBOX_LABEL,
  INPUT_LIMITS,
  addCriterion,
  criterionIdAt,
  importRequestJson,
  removeCriterion,
  requestToDraft,
  updateCriterion,
  validateDraft,
  type InputError,
  type InputState,
  type RequestDraft,
  type ResultLanguage,
  type SavedCasesLoad,
} from "../index";
import { useGherkinChoice, useSessionApi } from "./context";
import { DevScenarioSelector } from "./devTools";
import { Disclosure } from "./Disclosure";
import { FocusHeading } from "./FocusHeading";
import { ModelSelect } from "./ModelSelect";
import { SavedCasesPicker } from "./SavedCasesPicker";

const MAX_IMPORT_BYTES = 200_000;

interface TextFieldProps {
  readonly id: string;
  readonly testId: string;
  readonly label: string;
  readonly value: string;
  readonly limit: number;
  readonly error: string | undefined;
  readonly onChange: (value: string) => void;
  readonly multiline?: boolean;
  readonly rows?: number;
  readonly required?: boolean;
  readonly hint?: string;
}

function TextField({
  id,
  testId,
  label,
  value,
  limit,
  error,
  onChange,
  multiline = false,
  rows = 4,
  required = false,
  hint,
}: TextFieldProps) {
  const counterId = `${id}-counter`;
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const over = value.length > limit;
  const describedBy = [hint === undefined ? null : hintId, counterId, error === undefined ? null : errorId]
    .filter((part): part is string => part !== null)
    .join(" ");
  const shared = {
    id,
    value,
    "data-test-id": testId,
    "aria-describedby": describedBy,
    "aria-invalid": error === undefined ? undefined : (true as const),
    "aria-required": required ? (true as const) : undefined,
  };
  return (
    <div className="field">
      <label htmlFor={id}>
        {label}
        {required ? <span className="muted"> (obligatorio)</span> : <span className="muted"> (opcional)</span>}
      </label>
      {hint === undefined ? null : (
        <p id={hintId} className="hint">
          {hint}
        </p>
      )}
      {multiline ? (
        <textarea {...shared} rows={rows} onChange={(event) => onChange(event.currentTarget.value)} />
      ) : (
        <input {...shared} type="text" onChange={(event) => onChange(event.currentTarget.value)} />
      )}
      <div className="field-meta">
        <span id={counterId} className={over ? "counter counter-over" : "counter"} data-test-id={`${testId}-counter`}>
          {value.length} de {limit} caracteres{over ? " (supera el máximo)" : ""}
        </span>
        {error === undefined ? null : (
          <p id={errorId} className="field-error" data-test-id={`${testId}-error`}>
            Error: {error}
          </p>
        )}
      </div>
    </div>
  );
}

function errorMessage(
  errors: readonly InputError[],
  match: (error: InputError) => boolean,
  showAll: boolean,
): string | undefined {
  const found = errors.find((error) => match(error) && (showAll || error.code === "too_long"));
  return found?.message;
}

export function InputScreen({
  state,
  onSavedCases,
  focusOnReturn = false,
}: {
  readonly state: InputState;
  readonly onSavedCases?: (load: SavedCasesLoad) => void;
  readonly focusOnReturn?: boolean;
}) {
  const { controller, scenarioStore, examples = EXAMPLE_STORIES } = useSessionApi();
  const gherkin = useGherkinChoice();
  const { draft } = state;
  const formRef = useRef<HTMLFormElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const [focusCriterionKey, setFocusCriterionKey] = useState<number | null>(null);
  const [submitAttempts, setSubmitAttempts] = useState(0);
  const [importMessage, setImportMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const importId = useId();

  const errors = validateDraft(draft);
  const change = (next: RequestDraft) => controller.dispatch({ type: "draft_changed", draft: next });

  useEffect(() => {
    if (focusCriterionKey !== null) {
      document.getElementById(`criterion-input-${focusCriterionKey}`)?.focus();
      setFocusCriterionKey(null);
    }
  }, [focusCriterionKey]);

  useEffect(() => {
    if (submitAttempts > 0) {
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    }
  }, [submitAttempts]);

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    controller.submit();
    if (errors.length > 0) {
      setSubmitAttempts((count) => count + 1);
    }
  };

  const onAddCriterion = () => {
    const next = addCriterion(draft);
    if (next !== draft) {
      change(next);
      setFocusCriterionKey(next.nextCriterionKey - 1);
    }
  };

  const onImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (file === undefined) {
      return;
    }
    if (file.size > MAX_IMPORT_BYTES) {
      setImportMessage({ kind: "error", text: "El archivo es demasiado grande para ser una solicitud." });
    } else {
      const result = importRequestJson(await file.text());
      if (result.ok) {
        change(result.draft);
        if (result.gherkin !== undefined) {
          gherkin.set(result.gherkin);
        }
        setImportMessage({ kind: "ok", text: `Solicitud importada desde ${file.name}.` });
      } else {
        setImportMessage({ kind: "error", text: result.message });
      }
    }
    input.value = "";
  };

  const showAll = state.showErrors;
  const criterionLimitReached = draft.criteria.length >= INPUT_LIMITS.maxCriteria;
  const hasErrors = errors.length > 0;

  return (
    <section aria-labelledby="input-heading" data-test-id="screen-input">
      <div className="workspace-hero">
        <div className="workspace-hero-copy">
          <span className="hero-eyebrow" aria-hidden="true">
            <Sparkles size={13} />
            Aseguramiento de Calidad Asistido por IA
          </span>
          <FocusHeading id="input-heading" testId="input-heading" focusOnMount={state.runId > 0 || focusOnReturn}>
            Nueva revisión de historia de usuario
          </FocusHeading>
          <p className="hero-lead">
            Detecte ambigüedades funcionales, estructure criterios verificables y ejecute suites de casos de prueba con
            trazabilidad completa.
          </p>
        </div>
        <div className="notice governance-seal" role="note" data-test-id="data-notice">
          <ShieldCheck size={19} aria-hidden="true" />
          <div>
            <strong>Solo datos sintéticos.</strong> No ingrese datos de clientes ni datos personales. Esta
            versión no admite datos reales ni autorizados.
          </div>
        </div>
      </div>

      <div className="input-workspace">
        <div className="input-main-col">
          <form
            ref={formRef}
            className="panel"
            noValidate
            onSubmit={onSubmit}
            aria-label="Datos de la historia"
            data-test-id="review-form"
          >
            <div className="form-section-head">
              <span className="section-icon-box" aria-hidden="true">
                <FileText size={18} />
              </span>
              <div>
                <h3 className="panel-title">Especificación funcional</h3>
                <p className="hint">Ingrese la definición principal de la historia que auditará el agente.</p>
              </div>
            </div>

            <TextField
              id="input-title"
              testId="input-title"
              label="Título"
              value={draft.title}
              limit={INPUT_LIMITS.title}
              required
              error={errorMessage(errors, (error) => error.field.kind === "title", showAll)}
              onChange={(title) => change({ ...draft, title })}
            />
            <TextField
              id="input-story"
              testId="input-story"
              label="Historia de usuario"
              value={draft.story}
              limit={INPUT_LIMITS.story}
              required
              multiline
              rows={6}
              error={errorMessage(errors, (error) => error.field.kind === "story", showAll)}
              onChange={(story) => change({ ...draft, story })}
            />

            <fieldset className="criteria" aria-describedby="criteria-hint">
              <legend>Criterios de aceptación</legend>
              <p id="criteria-hint" className="hint">
                Opcional. Hasta {INPUT_LIMITS.maxCriteria} criterios; los identificadores (AC-1, AC-2...) se asignan solos.
              </p>
              {errorMessage(errors, (error) => error.field.kind === "criteria", showAll) === undefined ? null : (
                <p className="field-error" data-test-id="criteria-error">
                  Error: {errorMessage(errors, (error) => error.field.kind === "criteria", showAll)}
                </p>
              )}
              {draft.criteria.map((criterion, index) => {
                const criterionId = criterionIdAt(index);
                return (
                  <div className="criterion-row" key={criterion.key} data-test-id={`criterion-row-${index + 1}`}>
                    <TextField
                      id={`criterion-input-${criterion.key}`}
                      testId={`criterion-${index + 1}-text`}
                      label={`Criterio ${criterionId}`}
                      value={criterion.text}
                      limit={INPUT_LIMITS.criterion}
                      required
                      multiline
                      rows={2}
                      error={errorMessage(
                        errors,
                        (error) => error.field.kind === "criterion" && error.field.key === criterion.key,
                        showAll,
                      )}
                      onChange={(text) => change(updateCriterion(draft, criterion.key, text))}
                    />
                    <button
                      type="button"
                      className="button button-small button-secondary"
                      data-test-id={`criterion-${index + 1}-remove`}
                      aria-label={`Eliminar criterio ${criterionId}`}
                      onClick={() => {
                        change(removeCriterion(draft, criterion.key));
                        addButtonRef.current?.focus();
                      }}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      Eliminar
                    </button>
                  </div>
                );
              })}
              <button
                ref={addButtonRef}
                type="button"
                className="button button-secondary"
                data-test-id="add-criterion"
                aria-disabled={criterionLimitReached}
                aria-describedby={criterionLimitReached ? "criteria-limit" : undefined}
                onClick={onAddCriterion}
              >
                <Plus size={16} aria-hidden="true" />
                Agregar criterio
              </button>
              {criterionLimitReached ? (
                <p id="criteria-limit" className="hint">
                  Se alcanzó el máximo de {INPUT_LIMITS.maxCriteria} criterios.
                </p>
              ) : null}
            </fieldset>

            <div className="form-section-head">
              <span className="section-icon-box" aria-hidden="true">
                <SlidersHorizontal size={18} />
              </span>
              <div>
                <h3 className="panel-title">Contexto y motor de análisis</h3>
                <p className="hint">Añada reglas de dominio opcionales, idioma del informe y modelo de ejecución.</p>
              </div>
            </div>

            <TextField
              id="input-context"
              testId="input-context"
              label="Contexto adicional"
              value={draft.context}
              limit={INPUT_LIMITS.context}
              multiline
              rows={3}
              error={errorMessage(errors, (error) => error.field.kind === "context", showAll)}
              onChange={(context) => change({ ...draft, context })}
            />

            <div className="form-grid-2">
              <div className="field">
                <label htmlFor="input-language">Idioma del resultado</label>
                <select
                  id="input-language"
                  data-test-id="input-language"
                  value={draft.language}
                  onChange={(event) => change({ ...draft, language: event.currentTarget.value as ResultLanguage })}
                >
                  <option value="es">Español</option>
                  <option value="en">Inglés</option>
                </select>
              </div>

              <ModelSelect testId="input-model" label="Modelo" />
            </div>

            <div className="field">
              <label className="checkbox" data-test-id="input-gherkin-setting">
                <input
                  type="checkbox"
                  checked={gherkin.enabled}
                  aria-describedby={`${importId}-gherkin-hint`}
                  data-test-id="input-gherkin"
                  onChange={(event) => gherkin.set(event.currentTarget.checked)}
                />
                {GHERKIN_CHECKBOX_LABEL}
              </label>
              <p id={`${importId}-gherkin-hint`} className="hint" data-test-id="input-gherkin-hint">
                {GHERKIN_CHECKBOX_HINT}
              </p>
            </div>

            {showAll && hasErrors ? (
              <p role="alert" className="field-error" data-test-id="form-error-summary">
                Error: el formulario tiene {errors.length} {errors.length === 1 ? "problema" : "problemas"}. Corrija los
                campos marcados para continuar.
              </p>
            ) : null}

            <div className="form-submit-bar">
              <span className="hint">El análisis verifica ambigüedades, brechas de cobertura y testabilidad.</span>
              <button
                type="submit"
                className="button button-primary button-cta"
                data-test-id="submit-review"
                aria-disabled={hasErrors}
              >
                <Sparkles size={17} aria-hidden="true" />
                Revisar historia
                <ArrowRight size={17} aria-hidden="true" />
              </button>
            </div>
          </form>
        </div>

        <aside className="input-side-col" aria-label="Herramientas rápidas y casos guardados">
          {onSavedCases === undefined ? null : <SavedCasesPicker onLoaded={onSavedCases} />}

          <Disclosure
            testId="input-options"
            label={
              <>
                <BookOpen size={16} aria-hidden="true" />
                Probar con un ejemplo o importar un archivo
              </>
            }
            className="panel input-options"
          >
            <p className="hint">Cargar un ejemplo reemplaza el contenido actual del formulario.</p>
            <div className="example-list">
              {examples.map((example) => (
                <button
                  key={example.id}
                  type="button"
                  className="button button-small button-secondary"
                  data-test-id={`load-example-${example.id}`}
                  onClick={() => change(requestToDraft(example.request))}
                >
                  {example.label}
                </button>
              ))}
            </div>
            <div className="field">
              <label htmlFor={importId}>Importar solicitud desde un archivo JSON</label>
              <div className="file-drop-zone">
                <input
                  id={importId}
                  type="file"
                  accept="application/json,.json"
                  data-test-id="import-request-file"
                  aria-describedby="import-status"
                  onChange={(event) => void onImportFile(event)}
                />
              </div>
              <p
                id="import-status"
                role="status"
                className={importMessage?.kind === "error" ? "field-error" : "hint"}
                data-test-id="import-status"
              >
                {importMessage === null
                  ? ""
                  : importMessage.kind === "error"
                    ? `Error: ${importMessage.text}`
                    : importMessage.text}
              </p>
            </div>
          </Disclosure>

          <div className="panel" aria-hidden="true">
            <h3 className="panel-title">Ciclo de aseguramiento QA</h3>
            <p className="hint">Flujo trazable de extremo a extremo con supervisión humana.</p>
            <ul className="workflow-steps">
              <li>
                <ShieldCheck size={17} />
                <div>
                  <strong>1. Auditoría de requisitos</strong>
                  <span>Identifica criterios ambiguos, riesgos y preguntas clave.</span>
                </div>
              </li>
              <li>
                <Sparkles size={17} />
                <div>
                  <strong>2. Mejora y diseño de casos</strong>
                  <span>Redacta propuestas verificadas y genera casos exportables en Markdown.</span>
                </div>
              </li>
              <li>
                <Globe size={17} />
                <div>
                  <strong>3. Ejecución web con evidencia</strong>
                  <span>Ejecuta casos aprobados en navegador real con capturas paso a paso.</span>
                </div>
              </li>
            </ul>
          </div>

          {scenarioStore !== null && DevScenarioSelector !== null ? <DevScenarioSelector store={scenarioStore} /> : null}
        </aside>
      </div>
    </section>
  );
}