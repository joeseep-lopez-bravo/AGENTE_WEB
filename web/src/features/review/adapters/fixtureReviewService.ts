import type { Clock, ReviewService } from "../application/ports";
import { deriveAnalysis, deriveCases, deriveImprovement, deriveVerification } from "./fixtureChain";
import { getScenario, type Scenario, type ScenarioBehavior, type ScenarioId } from "./scenarios";

export const DEFAULT_FIXTURE_DELAY_MS = 3000;

export interface FixtureReviewServiceOptions {
  /** Simulated latency before a scenario responds. Defaults to 3000 ms. */
  readonly delayMs?: number;
  readonly clock: Clock;
  /** Read at call time, so the dev selector can change scenario between runs. */
  readonly getScenarioId: () => ScenarioId;
}

function abortError(): DOMException {
  return new DOMException("The review was aborted.", "AbortError");
}

/**
 * The scenario's behavior for a chain call. A chain override wins; otherwise a scenario that never
 * answers or is unreachable behaves the same here, and a scenario that fails or blocks keeps doing so.
 * Only a scenario with a completed result derives a response, which `derive` computes from the request.
 */
function chainBehavior(
  scenario: Scenario,
  override: ScenarioBehavior | undefined,
  derive: () => unknown,
): ScenarioBehavior {
  if (override !== undefined) {
    return override;
  }
  const { behavior } = scenario;
  if (behavior.kind !== "respond") {
    return behavior;
  }
  const completed = typeof behavior.body === "object" && behavior.body !== null && "status" in behavior.body && behavior.body.status === "completed";
  return completed ? { kind: "respond", body: derive() } : behavior;
}

/** A completed body names the model that answered; the fixture says the one the request chose. */
function answeredBy(body: unknown, model: string | undefined): unknown {
  if (model === undefined || typeof body !== "object" || body === null || !("status" in body) || body.status !== "completed") {
    return body;
  }
  const meta = "meta" in body && typeof body.meta === "object" && body.meta !== null ? body.meta : null;
  return meta === null ? body : { ...body, meta: { ...meta, model } };
}

/**
 * Fixture implementation of the `ReviewService` port. It answers with the active scenario after a
 * simulated delay and honors the request mode: an `analysis` request gets the scenario's response
 * without test cases, a `cases` request gets its cases (provisional when the story is not closed).
 * `improve` and `verify` write a plausible response from their request unless the scenario overrides
 * them. A completed answer names the model the request chose, so the selector can be seen working.
 * Developer-only: the product uses the REST adapter.
 */
export function createFixtureReviewService(options: FixtureReviewServiceOptions): ReviewService {
  const delayMs = options.delayMs ?? DEFAULT_FIXTURE_DELAY_MS;
  const { clock } = options;

  function simulate(behavior: ScenarioBehavior, signal: AbortSignal, model: string | undefined): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      if (signal.aborted) {
        reject(abortError());
        return;
      }

      let timer: unknown = null;
      const onAbort = () => {
        if (timer !== null) {
          clock.clearTimeout(timer);
        }
        reject(abortError());
      };
      signal.addEventListener("abort", onAbort, { once: true });

      if (behavior.kind === "hang") {
        return;
      }

      timer = clock.setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        if (behavior.kind === "unreachable") {
          reject(new TypeError("Failed to fetch"));
        } else if (behavior.kind === "respond") {
          // A fresh copy per call: callers must not be able to mutate the fixture.
          resolve(answeredBy(structuredClone(behavior.body), model));
        }
      }, delayMs);
    });
  }

  return {
    review(request, { signal }) {
      const scenario = getScenario(options.getScenarioId());
      const behavior = chainBehavior(scenario, undefined, () => {
        switch (request.mode) {
          case "analysis":
            return deriveAnalysis(scenario.behavior.kind === "respond" ? scenario.behavior.body : undefined);
          case "cases":
            return deriveCases(scenario.behavior.kind === "respond" ? scenario.behavior.body : undefined, request);
          default:
            return scenario.behavior.kind === "respond" ? scenario.behavior.body : undefined;
        }
      });
      return simulate(behavior, signal, request.model);
    },
    improve(request, { signal }) {
      const scenario = getScenario(options.getScenarioId());
      return simulate(
        chainBehavior(scenario, scenario.chain?.improve, () => deriveImprovement(request)),
        signal,
        request.original.model,
      );
    },
    verify(request, { signal }) {
      const scenario = getScenario(options.getScenarioId());
      return simulate(
        chainBehavior(scenario, scenario.chain?.verify, () => deriveVerification(request)),
        signal,
        request.original.model,
      );
    },
  };
}
