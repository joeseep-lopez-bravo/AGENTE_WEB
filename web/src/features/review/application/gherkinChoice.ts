/**
 * The "Escribir los casos en Gherkin" box (G-01): off by default, remembered for the session like the model choice, and read
 * when a step starts, so it applies to the next request of the cases only. The review and the analysis never carry it.
 */
export interface GherkinChoice {
  get(): boolean;
  set(enabled: boolean): void;
  subscribe(listener: () => void): () => void;
}

export function createGherkinChoice(initial = false): GherkinChoice {
  let enabled = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => enabled,
    set(next) {
      if (next === enabled) return;
      enabled = next;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
