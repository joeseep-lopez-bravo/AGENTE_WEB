import { useEffect, useId, useRef, useState } from "react";
import type { DataAuthorization, TestCase } from "@contract";
import {
  AGENT_DECIDES_NOTE,
  APPROVED_ONLY_NOTE,
  BROWSER_LOCATION_NOTICE,
  OPEN_MODE_EXTRAS_HINT,
  OPEN_MODE_HINT,
  RESPONSIBLE_USE_NOTICE,
  SYNTHETIC_RUN_NOTICE,
  DEFAULT_RUN_LIMITS,
  effectiveExamples,
  examplesLabel,
  executionsOfCases,
  formatTokens,
  hasGherkin,
  hostRuleOf,
  missingNamesForRun,
  reportGherkinMap,
  validateRunForm,
  withExamples,
  type ExamplesByCase,
  type GherkinLanguage,
  type RunFormErrors,
  type RunSource,
} from "../index";
import { useExamples, useRunState, useSessionApi, useTestData } from "./context";
import { Dialog } from "./Dialog";
import { testId } from "./ids";
import { TestDataEditor, useTestDataRows } from "./TestDataEditor";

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
  /** The language of the story: the keywords of the Gherkin lines in the reports. Defaults to Spanish. */
  readonly language?: GherkinLanguage;
}

/** The scheme the form suggests for an allowed host: only localhost entries are http. */
function suggestedUrl(entry: string): string {
  const host = entry.split(":")[0] ?? entry;
  return `${host === "localhost" || host === "127.0.0.1" ? "http" : "https"}://${entry}/`;
}

/**
 * "Ejecutar en la web" (X-21): the address, the cases, the test data and whether the browser is visible.
 * The test data start from the session list and are written back to it as they are typed (X-82, X-83); the values go out
 * only in the single start request (X-27).
 */
export function RunDialog({ cases, dataAuthorization, provisional, source = "review", editedCaseIds = [], language = "es" }: RunDialogProps) {
  const { runs, testData } = useSessionApi();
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
  const { rows, setRows, clear: clearTestData } = useTestDataRows(testData);
  const { typed: typedExamples } = useExamples();
  const { entries: testDataEntries } = useTestData();
  const [headed, setHeaded] = useState(true);
  const [errors, setErrors] = useState<RunFormErrors | null>(null);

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
  const executionsNow = executionsOfCases(
    cases.filter((testCase) => selected.has(testCase.id)),
    typedExamples,
    testDataEntries,
  );
  // Names the steps of the chosen cases type, with no value in the list: said now, before the run starts.
  const missingForRun = missingNamesForRun(
    cases.filter((testCase) => selected.has(testCase.id)),
    testDataEntries,
  );

  const toggleCase = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id)) {
        next.add(id);
      }
      return next;
    });

  const submit = () => {
    if (controller === undefined || starting) {
      return;
    }
    const chosen = cases.filter((testCase) => selected.has(testCase.id));
    // Each Scenario Outline goes with the table the person sees (the values they completed): the runs are its rows.
    const toRun = chosen.map((testCase) => withExamples(testCase, effectiveExamples(testCase, typedExamples, testDataEntries)));
    const checked = validateRunForm(
      { url, selectedCaseIds: [...selected], selectedExecutions: executionsOfCases(chosen, typedExamples, testDataEntries), rows, headed },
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
        cases: toRun,
        testData: checked.testData,
        headed,
        dataAuthorization,
      },
      source,
      editedCaseIds.filter((id) => selected.has(id)),
      reportGherkinMap(chosen, language),
    );
    // What was typed stays (X-82, X-83): it lives in the session memory, and the values went out only in this request.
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
      extraWide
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
                    {hasGherkin(testCase) && testCase.gherkin.examples !== undefined ? (
                      <span className="hint" data-test-id={testId("run-case", testCase.id, "examples")}>
                        {" "}
                        · {examplesLabel(testCase, typedExamples, testDataEntries)}
                      </span>
                    ) : null}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <p className="hint" data-test-id="run-cases-count">
            {selectedCount} de {cases.length} seleccionados (máximo {limits.maxCases} por ejecución).
          </p>
          {executionsNow === selectedCount ? null : (
            <p className="hint" data-test-id="run-executions-count">
              {executionsNow} ejecuciones en total: cada fila de una tabla de ejemplos cuenta como una (máximo {limits.maxExecutions ?? DEFAULT_RUN_LIMITS.maxExecutions}).
            </p>
          )}
          {missingForRun.length === 0 ? null : (
            <div className="notice notice-warning" role="note" data-test-id="run-missing-data">
              <p>
                <strong>Faltan datos de prueba que los pasos nombran:</strong>{" "}
                {missingForRun.map((item, index) => (
                  <span key={item.name}>
                    {index === 0 ? "" : "; "}
                    <code className="data-name">{`{{${item.name}}}`}</code> ({item.fromCases.join(", ")})
                  </span>
                ))}
                . Esos casos quedarán bloqueados, sin abrir el navegador, hasta que escriba un valor para cada uno en «Datos de prueba».
              </p>
            </div>
          )}
          {errors?.cases === undefined && !overLimit ? null : (
            <p id={casesErrorId} className="field-error" role="alert" data-test-id="run-cases-error">
              Error: {errors?.cases ?? `Se pueden ejecutar como máximo ${limits.maxCases} casos por vez.`}
            </p>
          )}
        </fieldset>

        <TestDataEditor
          idPrefix="run-data"
          hintTestId="run-test-data-hint"
          hint={
            <>
              Los casos usan cada dato por su nombre entre llaves, por ejemplo <code>{"{{usuario}}"}</code>. Los valores se ven tal
              como los escribe, se envían una sola vez al servidor al ejecutar y se recuerdan solo en la memoria de esta sesión (se
              borran con «Nueva revisión» o con «Borrar datos»). Nunca van al modelo ni a los informes de la ejecución; solo salen
              de aquí si usted los incluye al exportar los casos.
            </>
          }
          rows={rows}
          onRowsChange={setRows}
          onClear={clearTestData}
          errors={errors?.rows}
          maxRows={limits.maxTestData}
        />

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
          </div>
        )}
      </div>
    </Dialog>
  );
}
