import { useId, useState } from "react";
import {
  EXAMPLES_LIMITS,
  GHERKIN_BLOCK_HEADING,
  GHERKIN_COPY_LABEL,
  GHERKIN_MISSING_DATA_TEXT,
  addExampleRow,
  columnsWithMissingData,
  effectiveExamples,
  gherkinBlock,
  gherkinClipboardText,
  isMissingCell,
  removeExampleRow,
  setExampleCell,
  type ExamplesTable,
  type GherkinLanguage,
  type TestCaseWithGherkin,
} from "../index";
import { copyToClipboard } from "./clipboard";
import { useAnnounce, useExamples, useTestData } from "./context";
import { testId } from "./ids";

/** A step with its `<parameters>` marked, so the person sees which words are filled from the table. */
function StepText({ text }: { readonly text: string }) {
  return (
    <>
      {text.split(/(<[^<>\s]{1,40}>)/g).map((part, index) =>
        /^<[^<>\s]{1,40}>$/.test(part) ? (
          <span key={index} className="gherkin-param">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}

interface ExamplesTableEditorProps {
  readonly caseId: string;
  readonly table: ExamplesTable;
  readonly baseId: string;
  readonly onChange: (table: ExamplesTable) => void;
}

/**
 * The Examples table of a Scenario Outline (G-13): one input per cell with its own accessible label, add and remove rows,
 * and an empty cell marked with the words "falta dato" next to it (never colour alone). The values are the person's test
 * data: they stay in session memory and are not part of the case.
 */
export function ExamplesTableEditor({ caseId, table, baseId, onChange }: ExamplesTableEditorProps) {
  const uid = useId();
  const full = table.rows.length >= EXAMPLES_LIMITS.maxRows;
  const missing = columnsWithMissingData(table);
  return (
    <div data-test-id={testId(baseId, "examples")}>
      <div className="examples-table-wrap">
        <table className="examples-table" aria-label={`Tabla de ejemplos de ${caseId}`}>
          <thead>
            <tr>
              <th scope="col">
                <span className="sr-only">Ejemplo</span>
              </th>
              {table.columns.map((column) => (
                <th key={column} scope="col">
                  {column}
                </th>
              ))}
              <th scope="col">
                <span className="sr-only">Acciones</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, rowIndex) => (
              <tr key={rowIndex} data-test-id={testId(baseId, "examples-row", rowIndex + 1)}>
                <th scope="row">{rowIndex + 1}</th>
                {table.columns.map((column, columnIndex) => {
                  const cell = row[columnIndex] ?? "";
                  const empty = isMissingCell(cell);
                  const inputId = `${uid}-${rowIndex}-${columnIndex}`;
                  return (
                    <td key={column} className={empty ? "examples-cell-missing" : undefined}>
                      <input
                        id={inputId}
                        type="text"
                        autoComplete="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        maxLength={EXAMPLES_LIMITS.maxCell}
                        value={cell}
                        aria-label={`${column}, fila ${rowIndex + 1}`}
                        {...(empty ? { "aria-describedby": `${inputId}-missing` } : {})}
                        data-test-id={testId(baseId, "examples-cell", rowIndex + 1, column)}
                        onChange={(event) => onChange(setExampleCell(table, rowIndex, columnIndex, event.currentTarget.value))}
                      />
                      {empty ? (
                        <span id={`${inputId}-missing`} className="examples-missing-hint" data-test-id={testId(baseId, "examples-missing", rowIndex + 1, column)}>
                          {GHERKIN_MISSING_DATA_TEXT}
                        </span>
                      ) : null}
                    </td>
                  );
                })}
                <td>
                  <button
                    type="button"
                    className="button button-small button-secondary"
                    aria-disabled={table.rows.length <= 1}
                    data-test-id={testId(baseId, "examples-remove", rowIndex + 1)}
                    onClick={() => (table.rows.length <= 1 ? undefined : onChange(removeExampleRow(table, rowIndex)))}
                  >
                    Quitar fila {rowIndex + 1}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="examples-actions">
        <button
          type="button"
          className="button button-small button-secondary"
          aria-disabled={full}
          data-test-id={testId(baseId, "examples-add")}
          onClick={() => (full ? undefined : onChange(addExampleRow(table)))}
        >
          Agregar fila
        </button>
      </div>
      {full ? (
        <p className="hint" role="status" data-test-id={testId(baseId, "examples-limit")}>
          Se admiten como máximo {EXAMPLES_LIMITS.maxRows} filas por tabla.
        </p>
      ) : null}
      {missing.length === 0 ? null : (
        <p className="hint" data-test-id={testId(baseId, "examples-missing-summary")}>
          {GHERKIN_MISSING_DATA_TEXT}: {missing.join(", ")}. Una fila con una celda vacía no se ejecuta.
        </p>
      )}
    </div>
  );
}

interface GherkinBlockProps {
  readonly testCase: TestCaseWithGherkin;
  readonly language: GherkinLanguage;
  /** Prefix of the `data-test-id`s: the case's own. */
  readonly baseId: string;
  /** Hides the editable table, for a screen that shows the case read-only. */
  readonly readOnlyTable?: boolean;
}

/**
 * The Gherkin of a case (G-05): the lines with their keywords in the language of the story, the Examples table of an
 * outline and the button to copy it. Cases without Gherkin never render this.
 */
export function GherkinBlock({ testCase, language, baseId, readOnlyTable = false }: GherkinBlockProps) {
  const announce = useAnnounce();
  const { typed, store } = useExamples();
  const { entries } = useTestData();
  const [copyStatus, setCopyStatus] = useState("");
  const block = gherkinBlock(testCase.gherkin, language);
  const table = effectiveExamples(testCase, typed, entries);

  const copy = () => {
    void copyToClipboard(gherkinClipboardText(testCase, language, table)).then((ok) => {
      const message = ok
        ? `Gherkin de ${testCase.id} copiado al portapapeles.`
        : "No se pudo copiar automáticamente. Seleccione el texto del Gherkin y cópielo manualmente.";
      setCopyStatus(message);
      announce(message);
    });
  };

  return (
    <div data-test-id={testId(baseId, "gherkin")}>
      <div className="gherkin-block" role="group" aria-label={`${GHERKIN_BLOCK_HEADING} de ${testCase.id}`} data-test-id={testId(baseId, "gherkin-block")}>
        <p className="gherkin-head">
          <span className="gherkin-keyword">{block.scenarioKeyword}:</span> {testCase.title}
        </p>
        {block.lines.map((line, index) => (
          <p key={index} className="gherkin-line" data-test-id={testId(baseId, "gherkin-line", index + 1)}>
            <span className="gherkin-keyword">{line.keyword}</span> <StepText text={line.text} />
          </p>
        ))}
        {table === undefined ? null : (
          <>
            <p className="gherkin-line">
              <span className="gherkin-keyword">{block.examplesKeyword}:</span>
            </p>
            {readOnlyTable ? null : (
              <ExamplesTableEditor caseId={testCase.id} table={table} baseId={baseId} onChange={(next) => store.set(testCase.id, next)} />
            )}
          </>
        )}
      </div>
      <div className="button-row">
        <button type="button" className="button button-small button-secondary" data-test-id={testId(baseId, "copy-gherkin")} onClick={copy}>
          {GHERKIN_COPY_LABEL}
        </button>
      </div>
      <p className="muted" role="status" data-test-id={testId(baseId, "copy-gherkin-status")}>
        {copyStatus}
      </p>
    </div>
  );
}
