import type { ModelCatalog } from "../domain/models";
import { modelToSend } from "../domain/models";

export interface ModelChoiceState {
  /** `null` while the list has not loaded or could not be loaded: the default model is used and nothing is shown. */
  readonly catalog: ModelCatalog | null;
  /** The id the person picked, or `null` for the server default. In memory only: a page reload forgets it. */
  readonly selected: string | null;
}

/**
 * The chosen model of the session. It is separate from the review state on purpose: "Nueva revisión" keeps it
 * and a change made in a result applies to the next step only, because the controller reads it when a step
 * starts, never when the result it came from was written.
 */
export interface ModelChoice {
  getState(): ModelChoiceState;
  subscribe(listener: () => void): () => void;
  setCatalog(catalog: ModelCatalog | null): void;
  /** Ignores any id the catalog does not list: only the server decides which models exist. */
  select(id: string): void;
  /** The model the next request must name, or `undefined` for the server default. */
  modelToSend(): string | undefined;
}

export function createModelChoice(): ModelChoice {
  let state: ModelChoiceState = { catalog: null, selected: null };
  const listeners = new Set<() => void>();

  const update = (next: ModelChoiceState) => {
    if (next.catalog === state.catalog && next.selected === state.selected) {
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
    setCatalog(catalog) {
      const stillListed = catalog !== null && catalog.models.some((model) => model.id === state.selected);
      update({ catalog, selected: stillListed ? state.selected : null });
    },
    select(id) {
      const { catalog } = state;
      if (catalog === null || !catalog.models.some((model) => model.id === id)) {
        return;
      }
      update({ ...state, selected: id === catalog.default ? null : id });
    },
    modelToSend: () => modelToSend(state.catalog, state.selected),
  };
}
