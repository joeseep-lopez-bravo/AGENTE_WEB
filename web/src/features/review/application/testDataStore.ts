import type { ExecutionTestDataEntry } from "../domain/executionTestData";

/**
 * The execution test data of the session (X-82): a named list kept in memory only. It is filled from the run dialog, from
 * the shared editor and from an imported file; the next run dialog starts with it; it is NOT erased when a run starts; it is
 * cleared by "Nueva revisión" and by "Borrar datos". The page never writes it anywhere: only the single start request of a
 * run sends the values, and only a cases export the person asked for writes them in a file.
 *
 * It is separate from the session state on purpose, like the model choice: the review state is exported and logged by many
 * paths, and a value must not be reachable from any of them.
 */
export interface TestDataStore {
  getState(): readonly ExecutionTestDataEntry[];
  subscribe(listener: () => void): () => void;
  /** Replaces the list. The caller has validated it. */
  set(entries: readonly ExecutionTestDataEntry[]): void;
  clear(): void;
}

const EMPTY: readonly ExecutionTestDataEntry[] = [];

export function createTestDataStore(): TestDataStore {
  let state: readonly ExecutionTestDataEntry[] = EMPTY;
  const listeners = new Set<() => void>();

  const update = (next: readonly ExecutionTestDataEntry[]) => {
    const same = next.length === state.length && next.every((entry, index) => entry.name === state[index]?.name && entry.value === state[index]?.value);
    if (same) {
      return;
    }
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
    set: (entries) => update(entries.length === 0 ? EMPTY : entries.map((entry) => ({ name: entry.name, value: entry.value }))),
    clear: () => update(EMPTY),
  };
}
