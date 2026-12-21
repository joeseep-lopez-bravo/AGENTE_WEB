import { useEffect, useState } from "react";
import { createDevFixtures, type DevFixtures } from "./devFixtures";
import {
  createExamplesStore,
  createGherkinChoice,
  createModelChoice,
  createRunController,
  createSessionController,
  createTestDataStore,
  systemClock,
  DEFAULT_FIXTURE_DELAY_MS,
  EXAMPLE_STORIES,
  type Clock,
  type ExampleStory,
  type ModelCatalogService,
  type ReviewService,
  type RunService,
  type ScenarioId,
} from "./features/review";
import { AppShell, SessionApiContext, type SessionApi } from "./features/review/ui";

/** No list of models: the selector stays hidden and every request uses the server default. */
const NO_MODEL_CATALOG: ModelCatalogService = { loadModels: () => Promise.resolve(null) };

export interface AppProps {
  /**
   * Agent port. `main.tsx` passes the REST adapter. Without it the app uses the fixture service, which
   * exists only in development runs: in a production build omitting it is an error.
   */
  readonly service?: ReviewService;
  /**
   * Where the list of models comes from. `main.tsx` passes the REST adapter. Without it the app uses the fake
   * list of the development fixtures, and in any other case offers no choice of model.
   */
  readonly modelCatalog?: ModelCatalogService;
  /**
   * Web execution of test cases. `main.tsx` passes the REST adapter. Without it the app uses the simulated run of
   * the development fixtures, and in any other case does not offer "Ejecutar en la web".
   */
  readonly runService?: RunService;
  readonly clock?: Clock;
  /** Simulated latency of the default fixture service. */
  readonly delayMs?: number;
  /** Scenario the default fixture service answers with at start. */
  readonly initialScenarioId?: ScenarioId;
  /** Hard stop for a review call. Defaults to 7 minutes. */
  readonly maxWaitMs?: number;
  /** Set to `false` to hide the developer scenario selector. It never exists in production builds. */
  readonly showScenarioSelector?: boolean;
  /** Starting value of the automatic generation of cases (CH-48). On by default; the person can turn it off. */
  readonly autoCases?: boolean;
  /** The stories of the "Probar con un ejemplo" picker. Defaults to the product's SauceDemo examples. */
  readonly examples?: readonly ExampleStory[];
}

export function App({
  service,
  modelCatalog,
  runService,
  clock = systemClock,
  delayMs = DEFAULT_FIXTURE_DELAY_MS,
  initialScenarioId,
  maxWaitMs,
  showScenarioSelector = true,
  autoCases = true,
  examples = EXAMPLE_STORIES,
}: AppProps) {
  const [{ api, catalogService }] = useState(() => {
    let fixtures: DevFixtures | null = null;
    if (service === undefined) {
      if (createDevFixtures === null) {
        throw new Error("A ReviewService is required: fixtures are available only in development.");
      }
      fixtures = createDevFixtures(clock, delayMs, initialScenarioId);
    }
    const reviewService = service ?? fixtures?.service;
    if (reviewService === undefined) {
      throw new Error("A ReviewService is required.");
    }
    const modelChoice = createModelChoice();
    const gherkinChoice = createGherkinChoice();
    const controller = createSessionController({
      service: reviewService,
      clock,
      modelChoice,
      gherkinChoice,
      autoCases,
      ...(maxWaitMs === undefined ? {} : { maxWaitMs }),
    });
    const effectiveRunService = runService ?? fixtures?.runService;
    const sessionApi: SessionApi = {
      controller,
      clock,
      modelChoice,
      gherkin: gherkinChoice,
      exampleTables: createExamplesStore(),
      // The selector chooses the fixture scenario, so it has nothing to do with a real service.
      scenarioStore: showScenarioSelector && fixtures !== null ? fixtures.scenarioStore : null,
      // The "Modo demostración" notice appears exactly when the answers come from fixtures.
      simulated: fixtures !== null,
      runs:
        effectiveRunService === undefined
          ? null
          : { service: effectiveRunService, controller: createRunController({ service: effectiveRunService, clock, modelChoice }) },
      testData: createTestDataStore(),
      examples,
    };
    return { api: sessionApi, catalogService: modelCatalog ?? fixtures?.modelCatalog ?? NO_MODEL_CATALOG };
  });

  useEffect(
    () => () => {
      api.controller.dispose();
      api.runs?.controller.dispose();
    },
    [api],
  );

  // The list loads once at start and never blocks the form: until it arrives, or if it never does, there is no selector.
  useEffect(() => {
    const abort = new AbortController();
    void catalogService.loadModels(abort.signal).then((catalog) => {
      if (!abort.signal.aborted) {
        api.modelChoice.setCatalog(catalog);
      }
    });
    return () => abort.abort();
  }, [api, catalogService]);

  return (
    <SessionApiContext.Provider value={api}>
      <AppShell />
    </SessionApiContext.Provider>
  );
}
