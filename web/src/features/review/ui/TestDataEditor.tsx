import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  EXECUTION_TEST_DATA_CLEARED_MESSAGE,
  MAX_TEST_DATA_VALUE_LENGTH,
  validateExecutionTestData,
  type RowErrors,
  type TestDataRow,
  type TestDataStore,
} from "../index";
import { useAnnounce } from "./context";
import { testId } from "./ids";

let rowCounter = 0;
export const newTestDataRow = (name = "", value = ""): TestDataRow => {
  rowCounter += 1;
  return { key: `row-${rowCounter}`, name, value };
};

/**
 * The rows of a test-data editor, starting from the session list (X-82). Every change is written through to the session
 * memory with only the valid entries, so what is typed in one dialog is there in the next; the rows themselves stay as typed,
 * invalid ones included, until the dialog closes. "Borrar datos" empties both.
 */
export function useTestDataRows(store: TestDataStore) {
  const announce = useAnnounce();
  const [rows, setRowsState] = useState<readonly TestDataRow[]>(() => store.getState().map((entry) => newTestDataRow(entry.name, entry.value)));
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const setRows = useCallback(
    (next: readonly TestDataRow[]) => {
      setRowsState(next);
      store.set(validateExecutionTestData(next.map((row) => ({ name: row.name, value: row.value }))).valid);
    },
    [store],
  );
  // Another editor, a suggestion, a file or "Nueva revisión" changed the list: the rows follow it. Our own changes already
  // match it (the valid rows are what was written), so they do not reset what is being typed.
  const entries = useSyncExternalStore(store.subscribe, store.getState);
  useEffect(() => {
    const mine = validateExecutionTestData(rowsRef.current.map((row) => ({ name: row.name, value: row.value }))).valid;
    const same = mine.length === entries.length && mine.every((entry, index) => entry.name === entries[index]?.name && entry.value === entries[index]?.value);
    if (!same) {
      setRowsState(entries.map((entry) => newTestDataRow(entry.name, entry.value)));
    }
  }, [entries]);
  const clear = useCallback(() => {
    setRowsState([]);
    store.clear();
    announce(EXECUTION_TEST_DATA_CLEARED_MESSAGE);
  }, [store, announce]);
  return { rows, setRows, clear };
}

interface TestDataEditorProps {
  /** Prefix of every `data-test-id`: `run-data` in the run dialog, `export-data` in the export dialog. */
  readonly idPrefix: string;
  readonly rows: readonly TestDataRow[];
  readonly onRowsChange: (rows: readonly TestDataRow[]) => void;
  readonly onClear: () => void;
  readonly errors: Readonly<Record<string, RowErrors>> | undefined;
  readonly maxRows: number;
  /** What the dialog says about these data, under the legend. */
  readonly hint: ReactNode;
  readonly hintTestId: string;
}

/**
 * The editor of the execution test data, shared by the run dialog and the cases export dialog (X-83): name and value rows,
 * plain visible text (no masking, no autocomplete, no spell checking), at most 10 rows, messages in Spanish next to the
 * field, and "Borrar datos".
 */
export function TestDataEditor({ idPrefix, rows, onRowsChange, onClear, errors, maxRows, hint, hintTestId }: TestDataEditorProps) {
  const baseId = useId();
  const update = (key: string, change: Partial<Pick<TestDataRow, "name" | "value">>) =>
    onRowsChange(rows.map((row) => (row.key === key ? { ...row, ...change } : row)));
  const full = rows.length >= maxRows;

  return (
    <fieldset className="criteria">
      <legend>Datos de prueba (opcional)</legend>
      <p className="hint" data-test-id={hintTestId}>
        {hint}
      </p>
      {rows.map((row, index) => {
        const rowErrors = errors?.[row.key];
        const nameId = `${baseId}-${row.key}-name`;
        const valueId = `${baseId}-${row.key}-value`;
        return (
          <div className="criterion-row run-data-row" key={row.key} data-test-id={testId(idPrefix, index + 1)}>
            <div className="field">
              <label htmlFor={nameId}>Nombre del dato {index + 1}</label>
              <input
                id={nameId}
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={row.name}
                data-test-id={testId(idPrefix, index + 1, "name")}
                {...(rowErrors?.name === undefined ? {} : { "aria-invalid": true as const, "aria-describedby": `${nameId}-error` })}
                onChange={(event) => update(row.key, { name: event.currentTarget.value })}
              />
              {rowErrors?.name === undefined ? null : (
                <p id={`${nameId}-error`} className="field-error" data-test-id={testId(idPrefix, index + 1, "name-error")}>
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
                data-test-id={testId(idPrefix, index + 1, "value")}
                {...(rowErrors?.value === undefined ? {} : { "aria-invalid": true as const, "aria-describedby": `${valueId}-error` })}
                onChange={(event) => update(row.key, { value: event.currentTarget.value })}
              />
              {rowErrors?.value === undefined ? null : (
                <p id={`${valueId}-error`} className="field-error" data-test-id={testId(idPrefix, index + 1, "value-error")}>
                  Error: {rowErrors.value}
                </p>
              )}
            </div>
            <button
              type="button"
              className="button button-small button-secondary"
              data-test-id={testId(idPrefix, index + 1, "remove")}
              onClick={() => onRowsChange(rows.filter((item) => item.key !== row.key))}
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
          aria-disabled={full}
          data-test-id={testId(idPrefix, "add")}
          onClick={() => (full ? undefined : onRowsChange([...rows, newTestDataRow()]))}
        >
          Agregar dato
        </button>
        <button
          type="button"
          className="button button-small button-secondary"
          aria-disabled={rows.length === 0}
          data-test-id={testId(idPrefix, "clear")}
          onClick={() => (rows.length === 0 ? undefined : onClear())}
        >
          Borrar datos
        </button>
      </div>
      {full ? (
        <p className="hint" role="status" data-test-id={testId(idPrefix, "limit")}>
          Se admiten como máximo {maxRows} datos de prueba.
        </p>
      ) : null}
    </fieldset>
  );
}
