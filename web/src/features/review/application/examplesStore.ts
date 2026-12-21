import type { ExamplesByCase, ExamplesTable } from "../domain/gherkinCases";

/**
 * The Examples tables the person completed (G-13): session memory only, next to the execution test data and with the same
 * rules. The values are test data: they are not part of the review state (which is exported and logged by many paths), are
 * cleared by "Nueva revisión" and by "Borrar datos", are sent only in the single start request of a run, and are written in
 * a file only when the person ticks the export option. They never go to a model.
 */
export interface ExamplesStore {
  getState(): ExamplesByCase;
  subscribe(listener: () => void): () => void;
  /** Keeps the table of a case. */
  set(caseId: string, table: ExamplesTable): void;
  /** Forgets the table of a case. */
  remove(caseId: string): void;
  clear(): void;
}

const EMPTY: ExamplesByCase = {};

export function createExamplesStore(): ExamplesStore {
  let state: ExamplesByCase = EMPTY;
  const listeners = new Set<() => void>();
  const update = (next: ExamplesByCase) => {
    state = next;
    listeners.forEach((listener) => listener());
  };
  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set: (caseId, table) => update({ ...state, [caseId]: { columns: [...table.columns], rows: table.rows.map((row) => [...row]) } }),
    remove(caseId) {
      if (state[caseId] === undefined) return;
      const { [caseId]: _removed, ...rest } = state;
      update(rest);
    },
    clear() {
      if (Object.keys(state).length > 0) update(EMPTY);
    },
  };
}
