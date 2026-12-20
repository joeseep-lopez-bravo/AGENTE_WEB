import { act, render, screen, type RenderResult } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { App } from "../App";
import type { ModelCatalogService, ReviewService, RunService, ScenarioId } from "../features/review";
import type { ExampleStory } from "../features/review";
import { createFakeClock, type FakeClock } from "./fakeClock";
import { RECORDED_EXAMPLES } from "./recordedExamples";

export interface AppHarness extends RenderResult {
  readonly user: UserEvent;
  readonly clock: FakeClock;
  /** Moves the fake clock forward and lets the resulting promises and renders settle. */
  readonly advance: (ms: number) => Promise<void>;
}

/** No list of models: the selector stays hidden, so the tests that do not care about it stay stable. */
export const NO_MODEL_CATALOG: ModelCatalogService = { loadModels: () => Promise.resolve(null) };

interface HarnessOptions {
  readonly scenario?: ScenarioId;
  readonly service?: ReviewService;
  /** The list of models. Defaults to none, so the selector is hidden. */
  readonly modelCatalog?: ModelCatalogService;
  /** The web execution. Defaults to the simulated run of the development fixtures. */
  readonly runService?: RunService;
  readonly delayMs?: number;
  readonly maxWaitMs?: number;
  readonly showScenarioSelector?: boolean;
  /** The automatic generation of cases (CH-48). Off in the harness, so the manual flow tests stay stable; on in `App`. */
  readonly autoCases?: boolean;
  /** The picker's stories. Defaults to the stories the recorded fixtures quote; pass `EXAMPLE_STORIES` for the product's list. */
  readonly examples?: readonly ExampleStory[];
}

export const TEST_DELAY_MS = 3000;

export function renderApp(options: HarnessOptions = {}): AppHarness {
  // Local noon, so the local date in the export is 2026-12-17 in every time zone.
  const clock = createFakeClock(new Date(2026, 11, 17, 12, 0, 0).getTime());
  const user = userEvent.setup();
  const result = render(
    <App
      clock={clock}
      modelCatalog={options.modelCatalog ?? NO_MODEL_CATALOG}
      delayMs={options.delayMs ?? TEST_DELAY_MS}
      autoCases={options.autoCases ?? false}
      examples={options.examples ?? RECORDED_EXAMPLES}
      {...(options.scenario === undefined ? {} : { initialScenarioId: options.scenario })}
      {...(options.service === undefined ? {} : { service: options.service })}
      {...(options.runService === undefined ? {} : { runService: options.runService })}
      {...(options.maxWaitMs === undefined ? {} : { maxWaitMs: options.maxWaitMs })}
      {...(options.showScenarioSelector === undefined ? {} : { showScenarioSelector: options.showScenarioSelector })}
    />,
  );
  const advance = async (ms: number) => {
    await act(async () => {
      clock.advance(ms);
      await Promise.resolve();
    });
  };
  return { ...result, user, clock, advance };
}

/** Opens the collapsed "examples and import" block of the input screen, if it is closed. */
export async function openInputOptions(user: UserEvent): Promise<void> {
  const toggle = screen.getByTestId("input-options-toggle");
  if (toggle.getAttribute("aria-expanded") !== "true") {
    await user.click(toggle);
  }
}

/** Loads the discount example and submits it. */
export async function submitExample(harness: AppHarness, exampleId = "discount-rules"): Promise<void> {
  const { user } = harness;
  await openInputOptions(user);
  await user.click(screen.getByTestId(`load-example-${exampleId}`));
  await user.click(screen.getByTestId("submit-review"));
}

/** Submits the example and lets the fixture answer. */
export async function runToResult(harness: AppHarness, exampleId = "discount-rules"): Promise<void> {
  await submitExample(harness, exampleId);
  await harness.advance(TEST_DELAY_MS);
}

/**
 * From an analysis result: asks for provisional cases through the dialog and lets the fixture answer. The result
 * then opens on the Casos de prueba tab.
 */
export async function generateProvisionalCases(harness: AppHarness): Promise<void> {
  const { user } = harness;
  await user.click(screen.getByTestId("tab-test-cases"));
  await user.click(screen.getByTestId("generate-provisional"));
  await user.click(screen.getByTestId("provisional-confirm"));
  await harness.advance(TEST_DELAY_MS);
}

/** Submits the example, lets the fixture answer, and generates provisional cases: a result that has test cases. */
export async function runToCases(harness: AppHarness, exampleId = "discount-rules"): Promise<void> {
  await runToResult(harness, exampleId);
  await generateProvisionalCases(harness);
}

/**
 * On the cases tab: approves the first `count` cases of the fixture (TC-001, TC-002...). Only approved cases can be
 * run on the web (X-31), so every test that opens the run dialog starts here.
 */
export async function approveCases(user: UserEvent, count = 4): Promise<void> {
  await user.click(screen.getByTestId("tab-test-cases"));
  for (let index = 1; index <= count; index += 1) {
    await user.click(screen.getByTestId(`test-case-tc-${String(index).padStart(3, "0")}-approve`));
  }
}

/** Presses Tab until the element with the given test id has focus. Keyboard-only navigation. */
export async function tabTo(user: UserEvent, id: string, maxTabs = 400): Promise<HTMLElement> {
  for (let count = 0; count < maxTabs; count += 1) {
    await user.tab();
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.getAttribute("data-test-id") === id) {
      return active;
    }
  }
  throw new Error(`Could not reach data-test-id="${id}" with the keyboard`);
}

export type ResultTab = "problems" | "questions" | "improved" | "test-cases" | "coverage" | "execution";

/** Clicks a tab of the result screen. */
export async function openTab(user: UserEvent, tab: ResultTab): Promise<void> {
  await user.click(screen.getByTestId(`tab-${tab}`));
}

/** Expands a compact row (`finding-f-001`, `test-case-tc-001`) if it is collapsed. */
export async function expandRow(user: UserEvent, rowId: string): Promise<void> {
  const toggle = screen.getByTestId(`${rowId}-toggle`);
  if (toggle.getAttribute("aria-expanded") !== "true") {
    await user.click(toggle);
  }
}

/** Types an answer into a question's field (`question-q-001`). */
export async function answerQuestion(user: UserEvent, questionId: string, text: string): Promise<void> {
  await user.click(screen.getByTestId(`${questionId}-answer`));
  await user.type(screen.getByTestId(`${questionId}-answer`), text);
}

/** Answers each question (`Q-001` -> text), asks for the improved story, confirms the preview and lets both steps finish. */
export async function proposeImprovement(harness: AppHarness, answers: Readonly<Record<string, string>> = { "q-001": "No hay mínimo." }): Promise<void> {
  const { user } = harness;
  await openTab(user, "questions");
  for (const [id, text] of Object.entries(answers)) {
    await answerQuestion(user, `question-${id}`, text);
  }
  await user.click(screen.getByTestId("questions-propose"));
  await user.click(screen.getByTestId("improve-confirm"));
  await harness.advance(TEST_DELAY_MS);
  await harness.advance(TEST_DELAY_MS);
}

/**
 * From an analysis of the discount example: the three problems without a question (CH-44) discarded first, every other
 * question answered, the assumption confirmed and the improved story proposed. The closure is then ready to confirm.
 */
export async function reachReadyToClose(harness: AppHarness): Promise<void> {
  const { user } = harness;
  // F-003..F-005 are discarded BEFORE the improvement: discarding a problem discards its question too (CH-52), and that
  // changes what the improvement is built from, so doing it afterwards would make the proposal out of date (CH-53).
  await openTab(user, "problems");
  for (const id of ["f-003", "f-004", "f-005"]) {
    await user.click(screen.getByTestId(`finding-${id}-reject`));
  }
  await openTab(user, "questions");
  await user.click(screen.getByTestId("assumption-a-001-confirm"));
  await proposeImprovement(harness, {
    "q-001": "Sin mínimo.",
    "q-002": "Se suma el cupón.",
    "q-003": "Ninguna.",
    "q-004": "El subtotal.",
    "q-005": "Los cupones.",
  });
  await openTab(user, "problems");
}
