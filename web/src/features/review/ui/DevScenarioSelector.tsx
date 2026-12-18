import { useSyncExternalStore } from "react";
import { SCENARIOS, getScenario, isScenarioId, type ScenarioStore } from "../index";

/** Developer-only control to choose which fixture scenario the next review returns. */
export function DevScenarioSelector({ store }: { readonly store: ScenarioStore }) {
  const activeId = useSyncExternalStore(store.subscribe, store.get);
  const active = getScenario(activeId);
  return (
    <section className="panel dev-panel" aria-labelledby="dev-scenario-heading" data-test-id="scenario-selector-panel">
      <h3 id="dev-scenario-heading" className="panel-title">
        Escenario de prueba (solo desarrollo)
      </h3>
      <label htmlFor="scenario-selector">Respuesta simulada de la próxima revisión</label>
      <select
        id="scenario-selector"
        data-test-id="scenario-selector"
        value={activeId}
        onChange={(event) => {
          const value = event.currentTarget.value;
          if (isScenarioId(value)) {
            store.set(value);
          }
        }}
      >
        {SCENARIOS.map((scenario) => (
          <option key={scenario.id} value={scenario.id}>
            {scenario.label}
          </option>
        ))}
      </select>
      <p className="muted" data-test-id="scenario-description">
        {active.description}
      </p>
    </section>
  );
}
