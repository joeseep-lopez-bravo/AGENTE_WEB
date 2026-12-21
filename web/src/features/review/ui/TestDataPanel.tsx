import { useId, useMemo, useState } from "react";
import { Database } from "lucide-react";
import type { TestCase } from "@contract";
import {
  EXECUTION_TEST_DATA_HEADING,
  GHERKIN_MISSING_DATA_TEXT,
  HINT_NOTE,
  MAX_TEST_DATA_ROWS,
  addSuggestions,
  columnsWithMissingData,
  coverageOf,
  describeNotAdded,
  effectiveExamples,
  neededNames,
  suggestTestData,
  validateTestDataRows,
  type RowErrors,
  type SuggestedTestData,
} from "../index";
import { useAnnounce, useExamples, useTestData } from "./context";
import { TestDataEditor, newTestDataRow, useTestDataRows } from "./TestDataEditor";

interface TestDataPanelProps {
  /** The cases the person sees, edited versions included (X-91). Their steps say which names they type; a case with an Examples table counts its columns as data (G-13). */
  readonly cases: readonly Pick<TestCase, "id" | "testData" | "gherkin" | "steps">[];
}

export const TEST_DATA_REQUEST = "Indique los datos que usarán los casos al ejecutarse: por ejemplo usuario y contraseña.";

const SHOWN_CASES = 3;
const shortCases = (ids: readonly string[]): string => (ids.length > SHOWN_CASES ? `${ids.slice(0, SHOWN_CASES).join(", ")} y ${ids.length - SHOWN_CASES} más` : ids.join(", "));

/**
 * The "Datos de prueba de la ejecución" panel (X-90, X-92, X-94 to X-97): asks for the data right after the cases exist, with
 * the shared editor, suggestions taken from the cases' own test-data lines (a different value for the same label gets its own
 * name), a coverage line per case and the lines that are only guidance. It never blocks anything and adds nothing by itself.
 * It sends nothing anywhere (X-93): the values follow the rules of the session memory (X-82 to X-89).
 */
export function TestDataPanel({ cases }: TestDataPanelProps) {
  const { entries, store } = useTestData();
  const { typed } = useExamples();
  const { rows, setRows, clear } = useTestDataRows(store);
  const announce = useAnnounce();
  const headingId = useId();
  const [limitMessage, setLimitMessage] = useState("");
  // The cases that are a Scenario Outline: their columns are the data names they need, and each row is a run.
  const outlines = cases.flatMap((testCase) => {
    const table = effectiveExamples(testCase, typed, entries);
    return table === undefined ? [] : [{ id: testCase.id, table, missing: columnsWithMissingData(table) }];
  });
  // Only the lines and the steps matter: a case edit that does not touch them keeps the same result.
  const linesKey = JSON.stringify(cases.map((testCase) => [testCase.id, testCase.testData, testCase.steps]));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const found = useMemo(() => suggestTestData(cases, entries), [linesKey, entries]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const coverage = useMemo(() => coverageOf(cases, entries), [linesKey, entries]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const neededAll = useMemo(() => neededNames(cases, entries), [linesKey, entries]);
  // A name the suggestions already offer with its value is not listed twice.
  const needed = neededAll.filter((item) => !found.suggestions.some((suggestion) => suggestion.name === item.name));
  const errors: Readonly<Record<string, RowErrors>> = useMemo(() => validateTestDataRows(rows).rowErrors, [rows]);
  const withData = coverage.filter((item) => item.total > 0);
  const withoutData = coverage.length - withData.length;
  const missing = found.suggestions.filter((item) => !item.covered);

  /** Adds a row with the name the cases use and no value yet: the person types the value in it. */
  const addNeeded = (name: string) => {
    if (rows.some((row) => row.name.trim() === name)) return;
    setRows([...rows, newTestDataRow(name, "")]);
    announce(`Se agregó el dato ${name}. Escriba su valor.`);
  };

  const add = (items: readonly SuggestedTestData[]) => {
    const outcome = addSuggestions(entries, items);
    store.set(outcome.entries);
    const message = outcome.notAdded === 0 ? "" : describeNotAdded(outcome.notAdded);
    setLimitMessage(message);
    if (message !== "") {
      announce(message);
    }
  };

  return (
    <section className="panel test-data-panel" aria-labelledby={headingId} data-test-id="test-data-panel">
      <div className="saved-cases-head">
        <span className="section-icon-box section-icon-cyan" aria-hidden="true">
          <Database size={17} />
        </span>
        <div>
          <h3 id={headingId}>{EXECUTION_TEST_DATA_HEADING}</h3>
          <p className="hint" data-test-id="test-data-request">
            {TEST_DATA_REQUEST}
          </p>
        </div>
      </div>

      {entries.length === 0 && found.mentionsData ? (
        <p className="hint" data-test-id="test-data-notice">
          El diálogo de ejecución los pedirá.
        </p>
      ) : null}

      <TestDataEditor
        idPrefix="test-data"
        hintTestId="test-data-hint"
        hint="Los casos usan cada dato por su nombre entre llaves, por ejemplo {{usuario}}. Se ven tal como los escribe, se recuerdan solo en la memoria de esta sesión y no van al modelo ni a los informes. Solo salen de aquí si los incluye al exportar los casos."
        rows={rows}
        onRowsChange={setRows}
        onClear={() => {
          setLimitMessage("");
          clear();
        }}
        errors={errors}
        maxRows={MAX_TEST_DATA_ROWS}
      />

      {needed.length === 0 ? null : (
        <div data-test-id="test-data-needed">
          <p className="source-label">Datos que los pasos de los casos nombran y todavía no tienen valor:</p>
          <ul className="plain-list" aria-label="Datos que faltan por nombre">
            {needed.map((item) => (
              <li key={item.name} className="criterion-row" data-test-id={`test-data-needed-${item.name}`}>
                <span>
                  <code className="gherkin-param">{`{{${item.name}}}`}</code>
                  {item.description === undefined ? null : <span className="hint"> {item.description}</span>}{" "}
                  <span className="hint">({shortCases(item.fromCases)})</span>
                </span>
                <button
                  type="button"
                  className="button button-small button-secondary"
                  aria-label={`Escribir el valor del dato ${item.name}`}
                  data-test-id={`test-data-needed-add-${item.name}`}
                  onClick={() => addNeeded(item.name)}
                >
                  Escribir el valor
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {withData.length === 0 ? null : (
        <div data-test-id="test-data-coverage">
          <p className="source-label">Qué casos ya tienen sus datos:</p>
          <ul className="plain-list" aria-label="Cobertura de los datos por caso">
            {withData.map((item) => (
              <li key={item.caseId} className="hint" data-test-id={`test-data-coverage-${item.caseId.toLowerCase()}`}>
                <strong>{item.caseId}:</strong> {item.covered} de {item.total} {item.total === 1 ? "dato cubierto" : "datos cubiertos"}
                {item.missing.length === 0 ? "." : `; falta: ${item.missing.join(" | ")}`}
              </li>
            ))}
          </ul>
          {withoutData === 0 ? null : (
            <p className="hint" data-test-id="test-data-coverage-none">
              {withoutData} {withoutData === 1 ? "caso no necesita" : "casos no necesitan"} datos de prueba.
            </p>
          )}
        </div>
      )}

      {outlines.length === 0 ? null : (
        <div data-test-id="test-data-outlines">
          <p className="source-label">Casos con tabla de ejemplos (cada fila se ejecuta por separado):</p>
          <ul className="plain-list" aria-label="Datos de los esquemas por caso">
            {outlines.map((item) => (
              <li key={item.id} className="hint" data-test-id={`test-data-outline-${item.id.toLowerCase()}`}>
                <strong>{item.id}:</strong> {item.table.rows.length} {item.table.rows.length === 1 ? "ejemplo" : "ejemplos"}; datos: {item.table.columns.join(", ")}
                {item.missing.length === 0 ? "." : `; ${GHERKIN_MISSING_DATA_TEXT}: ${item.missing.join(", ")} (una fila con una celda vacía no se ejecuta).`}
              </li>
            ))}
          </ul>
        </div>
      )}

      {found.suggestions.length === 0 && found.hints.length === 0 ? null : (
        <div data-test-id="test-data-suggestions">
          {found.suggestions.length === 0 ? null : (
            <>
              <p className="source-label">Sugerencias tomadas de los casos (no se agrega nada sin su permiso):</p>
              <ul className="plain-list" aria-label="Datos sugeridos">
                {found.suggestions.map((item) => (
                  <li key={item.name} className="criterion-row" data-test-id={`test-data-suggestion-${item.name}`}>
                    <span>
                      <code>{item.name}</code> = <code>{item.value}</code> <span className="hint">({shortCases(item.fromCases)})</span>
                      {item.covered ? <span className="hint"> Ya hay un dato con este valor.</span> : null}
                    </span>
                    <button
                      type="button"
                      className="button button-small button-secondary"
                      aria-label={`Añadir el dato ${item.name}`}
                      data-test-id={`test-data-add-${item.name}`}
                      onClick={() => add([item])}
                    >
                      Añadir
                    </button>
                  </li>
                ))}
              </ul>
              <div className="button-row">
                {missing.length === 0 ? null : (
                  <button type="button" className="button button-small button-secondary" data-test-id="test-data-add-missing" onClick={() => add(missing)}>
                    Añadir las que faltan
                  </button>
                )}
                <button type="button" className="button button-small button-secondary" data-test-id="test-data-add-all" onClick={() => add(found.suggestions)}>
                  Añadir todas
                </button>
              </div>
            </>
          )}
          {limitMessage === "" ? null : (
            <p className="field-error" role="status" data-test-id="test-data-limit-message">
              {limitMessage}
            </p>
          )}
          {found.hints.length === 0 ? null : (
            <>
              <p className="hint" data-test-id="test-data-hints-note">
                Estas líneas de los casos son indicaciones y no un valor que se pueda sugerir. {HINT_NOTE} Si quiere, puede escribirlas a mano como dato.
              </p>
              <ul className="plain-list" aria-label="Indicaciones de los casos" data-test-id="test-data-hints">
                {found.hints.map((hint) => (
                  <li key={`${hint.caseId}-${hint.text}`} className="hint">
                    {hint.text} ({hint.caseId})
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}
