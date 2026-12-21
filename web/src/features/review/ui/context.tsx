import { createContext, useContext, useSyncExternalStore } from "react";
import {
  initialRunState,
  type Clock,
  type ExampleStory,
  type ExamplesStore,
  type GherkinChoice,
  type ModelChoice,
  type ModelChoiceState,
  type RunController,
  type RunService,
  type RunState,
  type ScenarioStore,
  type SessionController,
  type SessionState,
  type TestDataStore,
} from "../index";

export interface SessionApi {
  readonly controller: SessionController;
  readonly clock: Clock;
  /** The model of the session. The controller reads it when a step starts; the UI reads and changes it. */
  readonly modelChoice: ModelChoice;
  /** The "Escribir los casos en Gherkin" box of the session (G-01). */
  readonly gherkin: GherkinChoice;
  /** The Examples tables the person completed: memory only, cleared by "Nueva revisión" and by "Borrar datos" (G-13). */
  readonly exampleTables: ExamplesStore;
  /** The developer scenario store, or `null` when the selector is not available. */
  readonly scenarioStore: ScenarioStore | null;
  /** True while reviews come from fixtures, so the interface must say they are examples. */
  readonly simulated: boolean;
  /** The web execution of cases, or `null` when no run service is wired: then the action is not offered. */
  readonly runs: RunApi | null;
  /** The execution test data of the session: memory only, cleared by "Nueva revisión" and by "Borrar datos" (X-82). */
  readonly testData: TestDataStore;
  /** The stories the "Probar con un ejemplo" picker offers. Absent means the product's own list. */
  readonly examples?: readonly ExampleStory[];
}

export interface RunApi {
  readonly controller: RunController;
  readonly service: RunService;
}

export const SessionApiContext = createContext<SessionApi | null>(null);

/** Announces a message in the page's polite live region. */
export const AnnounceContext = createContext<(message: string) => void>(() => undefined);

export function useSessionApi(): SessionApi {
  const api = useContext(SessionApiContext);
  if (api === null) {
    throw new Error("useSessionApi must be used inside the session provider.");
  }
  return api;
}

export function useSessionState(): SessionState {
  const { controller } = useSessionApi();
  return useSyncExternalStore(controller.subscribe, controller.getState);
}

const NEVER_SUBSCRIBES = () => () => undefined;
const IDLE_RUN = () => initialRunState;

/** The state of the web execution. Idle when no run service is wired. */
export function useRunState(): RunState {
  const { runs } = useSessionApi();
  return useSyncExternalStore(runs === null ? NEVER_SUBSCRIBES : runs.controller.subscribe, runs === null ? IDLE_RUN : runs.controller.getState);
}

export function useAnnounce(): (message: string) => void {
  return useContext(AnnounceContext);
}

/** The session's test data, re-rendering when it changes. */
export function useTestData(): { readonly entries: ReturnType<TestDataStore["getState"]>; readonly store: TestDataStore } {
  const { testData } = useSessionApi();
  return { entries: useSyncExternalStore(testData.subscribe, testData.getState), store: testData };
}

/** The Examples tables the person completed, re-rendering when one changes. */
export function useExamples(): { readonly typed: ReturnType<ExamplesStore["getState"]>; readonly store: ExamplesStore } {
  const { exampleTables } = useSessionApi();
  return { typed: useSyncExternalStore(exampleTables.subscribe, exampleTables.getState), store: exampleTables };
}

/** The "Escribir los casos en Gherkin" box of the session. */
export function useGherkinChoice(): { readonly enabled: boolean; readonly set: (enabled: boolean) => void } {
  const { gherkin } = useSessionApi();
  return { enabled: useSyncExternalStore(gherkin.subscribe, gherkin.get), set: gherkin.set };
}

/** The model catalog and the chosen model, re-rendering when either changes. */
export function useModelChoice(): ModelChoiceState & { readonly select: (id: string) => void } {
  const { modelChoice } = useSessionApi();
  const state = useSyncExternalStore(modelChoice.subscribe, modelChoice.getState);
  return { ...state, select: modelChoice.select };
}
