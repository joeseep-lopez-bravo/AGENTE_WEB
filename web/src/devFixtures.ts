import {
  createFixtureModelCatalog,
  createFixtureReviewService,
  createFixtureRunService,
  createScenarioStore,
  type Clock,
  type ModelCatalogService,
  type ReviewService,
  type RunService,
  type ScenarioId,
  type ScenarioStore,
} from "./features/review";

export interface DevFixtures {
  readonly service: ReviewService;
  readonly scenarioStore: ScenarioStore;
  /** The fake model list behind `?escenarios` (M-09). */
  readonly modelCatalog: ModelCatalogService;
  /** The simulated web execution: a run with progress over time (X-19). */
  readonly runService: RunService;
}

function buildDevFixtures(
  clock: Clock,
  delayMs: number,
  initialScenarioId: ScenarioId | undefined,
): DevFixtures {
  const scenarioStore = createScenarioStore(initialScenarioId);
  const service = createFixtureReviewService({ clock, delayMs, getScenarioId: () => scenarioStore.get() });
  return { service, scenarioStore, modelCatalog: createFixtureModelCatalog(), runService: createFixtureRunService({ clock }) };
}

/**
 * The only way to get the fixture service and the fake model list. `import.meta.env.DEV` is a build-time
 * constant: in a production bundle this is `null` and `buildDevFixtures` is dropped together with every
 * scenario, fixture response and fake model, so the fixture adapters cannot be reached there.
 */
export const createDevFixtures = import.meta.env.DEV ? buildDevFixtures : null;
