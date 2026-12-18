import type { ModelCatalogService } from "../application/ports";
import type { ModelCatalog } from "../domain/models";

/** The fixture answers use this model id when the request names none (see `fixtureChain`). */
export const FIXTURE_MODEL_ID = "fixture-model";

/** A fake list for development: the default, one model that was evaluated and one that was not. */
export const FIXTURE_MODEL_CATALOG: ModelCatalog = {
  default: FIXTURE_MODEL_ID,
  models: [
    { id: FIXTURE_MODEL_ID, label: "Modelo de ejemplo A", validated: true },
    { id: "fixture-model-b", label: "Modelo de ejemplo B", validated: true },
    { id: "fixture-model-c", label: "Modelo de ejemplo C", validated: false },
  ],
};

/** Developer-only: the product uses the REST catalog. */
export function createFixtureModelCatalog(): ModelCatalogService {
  return { loadModels: () => Promise.resolve(structuredClone(FIXTURE_MODEL_CATALOG)) };
}
