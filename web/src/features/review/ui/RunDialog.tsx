import { useEffect, useId, useRef, useState } from "react";
import type { DataAuthorization, TestCase } from "@contract";
import {
  AGENT_DECIDES_NOTE,
  APPROVED_ONLY_NOTE,
  BROWSER_LOCATION_NOTICE,
  MAX_TEST_DATA_VALUE_LENGTH,
  OPEN_MODE_EXTRAS_HINT,
  OPEN_MODE_HINT,
  RESPONSIBLE_USE_NOTICE,
  SYNTHETIC_RUN_NOTICE,
  DEFAULT_RUN_LIMITS,
  formatTokens,
  hostRuleOf,
  validateRunForm,
  type RunFormErrors,
  type RunSource,
  type TestDataRow,
} from "../index";
import { useRunState, useSessionApi } from "./context";
import { Dialog } from "./Dialog";
import { testId } from "./ids";

interface RunDialogProps {
  /** Only approved cases (X-31): the caller filters. Every one starts selected, up to the limit of a run. */
  readonly cases: readonly TestCase[];
  /** What the review already declared. The interface only ever sends synthetic data. */
  readonly dataAuthorization: DataAuthorization;
  /** The cases come from a story that was not closed: they may still change. */
  readonly provisional: boolean;
  /** Where the cases come from: the review of this session or a file (X-36). */
  readonly source?: RunSource;
  /** Ids of the cases in `cases` that the person edited on the saved-cases screen (X-62): said in the report (X-64). */
  readonly editedCaseIds?: readonly string[];
}

/** The scheme the form suggests for an allowed host: only localhost entries are http. */
function suggestedUrl(entry: string): string {
  const host = entry.split(":")[0] ?? entry;
  return `${host === "localhost" || host === "127.0.0.1" ? "http" : "https"}://${entry}/`;
}

let rowCounter = 0;
const newRow = (): TestDataRow => {
  rowCounter += 1;
  return { key: `row-${rowCounter}`, name: "", value: "" };
};

/**
 * "Ejecutar en la web" (X-21): the address, the cases, the test data and whether the browser is visible.
 * The test data values live only in this component's state and in the single start request: they are blanked the
 * moment the request is sent and the dialog never reads them again (X-27).
 */
export function RunDialog({ cases, dataAuthorization, provisional, source = "review", editedCaseIds = [] }: RunDialogProps) {
  const { runs } = useSessionApi();
  const runState = useRunState();
  const controller = runs?.controller;
  const baseId = useId();
  const formRef = useRef<HTMLDivElement>(null);

  const config = runState.config.status === "ready" ? runState.config.config : null;
  const limits = config?.limits ?? DEFAULT_RUN_LIMITS;
  const hostRule = config === null ? null : hostRuleOf(config);
  const starting = runState.phase === "starting";

  const [url, setUrl] = useState(runState.view?.baseUrl ?? "");
  const [urlTouched, setUrlTouched] = useState(runState.view !== null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(cases.slice(0, DEFAULT_RUN_LIMITS.maxCases).map((testCase) => testCase.id)),
  );
  const [rows, setRows] = useState<readonly TestDataRow[]>([]);
  const [headed, setHeaded] = useState(true);
  const [errors, setErrors] = useState<RunFormErrors | null>(null);
  const [valuesCleared, setValuesCleared] = useState(false);

  // In list mode the first allowed site is the suggestion, unless the person already typed something. In open
  // mode there is nothing to suggest: the person types any site.
  useEffect(() => {
    if (hostRule !== null && !hostRule.openMode && !urlTouched) {
      setUrl(suggestedUrl(hostRule.allowedHosts[0] ?? ""));
    }
  }, [hostRule?.openMode, hostRule?.allowedHosts, urlTouched]);

  useEffect(() => {
    if (config !== null) {
      setHeaded(config.defaultHeaded);
    }
  }, [config]);

  // After a failed check, focus goes to the first field with a problem.
  useEffect(() => {
    if (errors !== null) {
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    }
  }, [errors]);

  const selectedCount = selected.size;
  const overLimit = selectedCount > limits.maxCases;

  const toggleCase = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id)) {
        next.add(id);
      }
      return next;
    });

  const updateRow = (key: string, change: Partial<Pick<TestDataRow, "name" | "value">>) =>
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...change } : row)));

  const submit = () => {
    if (controller === undefined || starting) {
      return;
    }
    const checked = validateRunForm(
      { url, selectedCaseIds: [...selected], rows, headed },
      limits,
      hostRule,
    );
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    setErrors(null);
    controller.start(
      {
        baseUrl: checked.baseUrl,
        cases: cases.filter((testCase) => selected.has(testCase.id)),
        testData: checked.testData,
        headed,
        dataAuthorization,
      },
      source,
      editedCaseIds.filter((id) => selected.has(id)),
    );
    // The request is on its way: the values are erased from the form. Names stay, so a refusal can be fixed quickly.
    if (rows.some((row) => row.value !== "")) {
      setRows((current) => current.map((row) => ({ ...row, value: "" })));
      setValuesCleared(true);
    }
  };

  const urlId = `${baseId}-url`;
  const urlHintId = `${baseId}-url-hint`;
  const urlErrorId = `${baseId}-url-error`;
  const casesErrorId = `${baseId}-cases-error`;

  return (
    <Dialog
      title="Ejecutar en la web"
      description="El agente observa cada página, decide un paso a la vez y lo ejecuta en un navegador real, sin que usted escriba el guion. Cada resultado es una propuesta pendiente de revisión humana."
      testIdPrefix="run"
      wide
      onClose={() => (starting ? undefined : controller?.closeConfig())}
      footer={
        <>
          <button
            type="button"
            className="button button-secondary"
            aria-disabled={starting}
            data-test-id="run-cancel"
            onClick={() => (starting ? undefined : controller?.closeConfig())}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="button button-primary"
            aria-disabled={starting}
            data-test-id="run-start"
            onClick={submit}
          >
            {starting ? "Iniciando…" : "Ejecutar"}
          </button>
        </>
      }
    >
      <div ref={formRef}>
        <p className="notice" role="note" data-test-id="run-agent-note">
          {AGENT_DECIDES_NOTE} Cada ejecución puede gastar hasta {formatTokens(limits.tokenBudget)} tokens del modelo (el presupuesto del
          servidor): si se agota, el caso en curso y los siguientes quedan bloqueados.
        </p>
        <p className="notice" role="note" data-test-id="run-synthetic-notice">
          {SYNTHETIC_RUN_NOTICE}
        </p>
        <p className="notice notice-warning" role="note" data-test-id="run-responsible-notice">
          {RESPONSIBLE_USE_NOTICE}
        </p>
        {provisional ? (
          <p className="notice notice-warning" role="note" data-test-id="run-provisional-notice">
            Estos casos son provisionales: pueden cambiar cuando se resuelvan los puntos abiertos de la historia.
          </p>
        ) : null}

        <div className="field">
          <label htmlFor={urlId}>Dirección de la aplicación</label>
          <input
            id={urlId}
            type="text"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://www.ejemplo.com/"
            value={url}
            data-autofocus
            data-test-id="run-url"
            aria-describedby={[urlHintId, errors?.url === undefined ? null : urlErrorId].filter((id) => id !== null).join(" ")}
            {...(errors?.url === undefined ? {} : { "aria-invalid": true as const })}
            onChange={(event) => {
              setUrl(event.currentTarget.value);
              setUrlTouched(true);
            }}
          />
          <p id={urlHintId} className="hint" data-test-id="run-url-hint">
            {runState.config.status === "loading" || runState.config.status === "idle"
              ? "Consultando qué sitios se pueden probar…"
              : hostRule === null
                ? "No se pudo consultar qué sitios se pueden probar. Escriba la dirección: el servidor la comprobará al empezar."
                : hostRule.openMode
                  ? `${OPEN_MODE_HINT}${hostRule.allowedHosts.length === 0 ? "" : ` ${OPEN_MODE_EXTRAS_HINT(hostRule.allowedHosts)}`}`
                  : `Sitios permitidos: ${hostRule.allowedHosts.join(", ")}.`}
          </p>
          {errors?.url === undefined ? null : (
            <p id={urlErrorId} className="field-error" data-test-id="run-url-error">
              Error: {errors.url}
            </p>
          )}
        </div>

        <fieldset className="criteria" aria-describedby={errors?.cases === undefined ? undefined : casesErrorId}>
          <legend>Casos que se ejecutan</legend>
          <p className="hint" data-test-id="run-approved-note">
            {APPROVED_ONLY_NOTE}
          </p>
          <ul className="plain-list" data-test-id="run-cases">
            {cases.map((testCase) => (
              <li key={testCase.id}>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={selected.has(testCase.id)}
                    data-test-id={testId("run-case", testCase.id)}
                    onChange={() => toggleCase(testCase.id)}
                  />
                  <span>
                    <strong>{testCase.id}</strong> · {testCase.title}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <p className="hint" data-test-id="run-cases-count">
            {selectedCount} de {cases.length} seleccionados (máximo {limits.maxCases} por ejecución).
          </p>
          {errors?.cases === undefined && !overLimit ? null : (
            <p id={casesErrorId} className="field-error" role="alert" data-test-id="run-cases-error">
              Error: {errors?.cases ?? `Se pueden ejecutar como máximo ${limits.maxCases} casos por vez.`}
            </p>
          )}
        </fieldset>

        <fieldset className="criteria">
          <legend>Datos de prueba (opcional)</legend>
          <p className="hint" data-test-id="run-test-data-hint">
            Los casos usan cada dato por su nombre entre llaves, por ejemplo <code>{"{{usuario}}"}</code>. Los valores se ven
            tal como los escribe y se usan una sola vez para llenar formularios en el navegador: no se guardan, no van al
            modelo y no aparecen en la exportación.
          </p>
          {rows.map((row, index) => {
            const rowErrors = errors?.rows[row.key];
            const nameId = `${baseId}-${row.key}-name`;
            const valueId = `${baseId}-${row.key}-value`;
            return (
              <div className="criterion-row run-data-row" key={row.key} data-test-id={testId("run-data", index + 1)}>
                <div className="field">
                  <label htmlFor={nameId}>Nombre del dato {index + 1}</label>
                  <input
                    id={nameId}
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={row.name}
                    data-test-id={testId("run-data", index + 1, "name")}
                    {...(rowErrors?.name === undefined ? {} : { "aria-invalid": true as const, "aria-describedby": `${nameId}-error` })}
                    onChange={(event) => updateRow(row.key, { name: event.currentTarget.value })}
                  />
                  {rowErrors?.name === undefined ? null : (
                    <p id={`${nameId}-error`} className="field-error" data-test-id={testId("run-data", index + 1, "name-error")}>
                      Error: {rowErrors.name}
                    </p>
                  )}
                </div>
                <div className="field">
                  <label htmlFor={valueId}>Valor del dato {index + 1}</label>
                  <input
                    id={valueId}
                    type="text"
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    maxLength={MAX_TEST_DATA_VALUE_LENGTH + 50}
                    value={row.value}
                    data-test-id={testId("run-data", index + 1, "value")}
                    {...(rowErrors?.value === undefined ? {} : { "aria-invalid": true as const, "aria-describedby": `${valueId}-error` })}
                    onChange={(event) => updateRow(row.key, { value: event.currentTarget.value })}
                  />
                  {rowErrors?.value === undefined ? null : (
                    <p id={`${valueId}-error`} className="field-error" data-test-id={testId("run-data", index + 1, "value-error")}>
                      Error: {rowErrors.value}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  className="button button-small button-secondary"
                  data-test-id={testId("run-data", index + 1, "remove")}
                  onClick={() => setRows((current) => current.filter((item) => item.key !== row.key))}
                >
                  Quitar dato {index + 1}
                </button>
              </div>
            );
          })}
          <div className="button-row">
            <button
              type="button"
              className="button button-small button-secondary"
              aria-disabled={rows.length >= limits.maxTestData}
              data-test-id="run-data-add"
              onClick={() => (rows.length >= limits.maxTestData ? undefined : setRows((current) => [...current, newRow()]))}
            >
              Agregar dato
            </button>
          </div>
          {rows.length >= limits.maxTestData ? (
            <p className="hint" role="status" data-test-id="run-data-limit">
              Se admiten como máximo {limits.maxTestData} datos de prueba.
            </p>
          ) : null}
        </fieldset>

        <label className="checkbox">
          <input
            type="checkbox"
            checked={headed}
            data-test-id="run-headed"
            onChange={(event) => setHeaded(event.currentTarget.checked)}
          />
          Mostrar el navegador mientras corre
        </label>
        <p className="hint" data-test-id="run-browser-hint">
          {BROWSER_LOCATION_NOTICE}
        </p>

        {runState.startError === null ? null : (
          <div className="notice notice-error" role="alert" data-test-id="run-start-error">
            <p>{runState.startError}</p>
            {valuesCleared ? <p>Por seguridad, los valores de los datos de prueba se borraron al enviar: vuelva a escribirlos.</p> : null}
          </div>
        )}
      </div>
    </Dialog>
  );
}
