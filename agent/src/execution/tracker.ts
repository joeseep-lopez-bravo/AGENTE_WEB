import {
  MAX_ACTIONS_WITHOUT_ADVANCE,
  MAX_CONSECUTIVE_OBSTACLES,
  MAX_OBSTACLES_PER_CASE,
  OBSTACLE,
  type CaseProgressView,
} from "../contract/index.js";

/**
 * Where a case stands, tracked by the runner and not by the model (X-50, X-51). Pure and immutable: every function
 * returns a new tracker. The model only declares what each action is for (`advances`); this module decides whether
 * that is allowed and whether the case is moving toward its expected result.
 *
 * `highest` is the highest case step an action has worked on successfully: the current step. A new step is reached
 * only when an action that worked advances beyond it. Steps are reached in order, so every step up to `highest`
 * was worked on.
 */
export interface CaseTracker {
  readonly total: number;
  readonly highest: number;
  readonly obstaclesUsed: number;
  readonly obstacleStreak: number;
  /** Turns in a row that did not reach a new case step. */
  readonly sinceAdvance: number;
}

export const createTracker = (total: number): CaseTracker => ({ total, highest: 0, obstaclesUsed: 0, obstacleStreak: 0, sinceAdvance: 0 });

/** What the model reads on every call. */
export function progressView(tracker: CaseTracker): CaseProgressView {
  const { highest, total } = tracker;
  return {
    done: Array.from({ length: Math.max(0, highest - 1) }, (_, offset) => offset + 1),
    current: highest === 0 ? null : highest,
    next: highest < total ? highest + 1 : null,
    total,
    obstaclesUsed: tracker.obstaclesUsed,
  };
}

export type Verdict = { readonly ok: true } | { readonly ok: false; readonly reason: string };

const clipText = (text: string, max = 100) => (text.length > max ? `${text.slice(0, max)}...` : text);

/** Actions that can be an obstacle: they only remove something blocking the page (X-50, X-67). */
const OBSTACLE_ACTIONS: ReadonlySet<string> = new Set(["click", "press", "dismiss_overlay"]);

/**
 * May this action go ahead? An action works on the current step or the next one (going back by one is allowed; going
 * back further or skipping ahead is not), and obstacle actions are limited: a click, a key press or `dismiss_overlay`,
 * at most 6 in a row and 10 in the case (X-50, X-70). A `scroll` is neutral (X-71): it needs no step and spends no
 * obstacle. A refusal carries the reason the agent is told.
 */
export function checkAction(
  tracker: CaseTracker,
  step: { readonly action: string; readonly advances: number | typeof OBSTACLE },
  stepTexts: readonly string[],
): Verdict {
  if (step.action === "scroll") return { ok: true };
  const { advances } = step;
  if (advances === OBSTACLE) {
    if (!OBSTACLE_ACTIONS.has(step.action)) {
      return { ok: false, reason: "The step was refused: an obstacle can only be a click, a key press or dismiss_overlay that removes something blocking the page (a dialog, a banner). Anything else is a step of the case." };
    }
    if (tracker.obstacleStreak >= MAX_CONSECUTIVE_OBSTACLES) {
      return { ok: false, reason: `The step was refused: ${MAX_CONSECUTIVE_OBSTACLES} obstacle actions in a row were already used. Work on a case step now: go around the obstacle (search box, menu, goto), or answer cannot_continue.` };
    }
    if (tracker.obstaclesUsed >= MAX_OBSTACLES_PER_CASE) {
      return { ok: false, reason: `The step was refused: the ${MAX_OBSTACLES_PER_CASE} obstacle actions of this case were already used. Work on a case step, or answer cannot_continue.` };
    }
    return { ok: true };
  }

  const { highest, total } = tracker;
  const next = highest < total ? highest + 1 : null;
  const allowed = [highest > 1 ? highest - 1 : null, highest > 0 ? highest : null, next].filter((value): value is number => value !== null);
  if (allowed.includes(advances)) return { ok: true };

  const where = highest === 0 ? "no step has been reached yet" : `the case is at step ${highest}`;
  const text = stepTexts[advances - 1];
  const wanted = advances > highest + 1 ? "skipping ahead" : "going back";
  return {
    ok: false,
    reason: `The step was refused: it works on case step ${advances}${text === undefined ? "" : ` ("${clipText(text)}")`}, but ${where}${next === null ? " and it is the last one" : ` and the next one is ${next}`}. ${wanted === "skipping ahead" ? "Do not skip steps" : "Do not go back"}: work on ${allowed.length === 1 ? `step ${allowed[0]}` : `step ${allowed.join(" or ")}`}, in order, or answer cannot_continue.`,
  };
}

export type TurnOutcome =
  /** An action ran. `worked` is whether the driver reported success. `action` is its name (a `scroll` is neutral). */
  | { readonly kind: "action"; readonly advances: number | typeof OBSTACLE; readonly worked: boolean; readonly action?: string }
  /** Anything else that used a turn: a refusal, a refused check, a reply that was not a valid decision. */
  | { readonly kind: "wasted" };

/**
 * The tracker after one more turn. A new case step resets the drift counter; a refusal and a plain action that reaches
 * nothing add to it. An obstacle that ran (it worked or not) spends the obstacle budget instead and leaves the drift
 * counter alone (X-70): clearing a pop-up is not wandering. A scroll adds to the drift counter and spends no obstacle.
 */
export function registerTurn(tracker: CaseTracker, outcome: TurnOutcome): CaseTracker {
  if (outcome.kind === "wasted") return { ...tracker, sinceAdvance: tracker.sinceAdvance + 1 };
  if (outcome.action === "scroll") return { ...tracker, sinceAdvance: tracker.sinceAdvance + 1 };
  if (outcome.advances === OBSTACLE) {
    return {
      ...tracker,
      obstaclesUsed: tracker.obstaclesUsed + 1,
      obstacleStreak: tracker.obstacleStreak + 1,
    };
  }
  const reached = outcome.worked && outcome.advances > tracker.highest;
  return {
    ...tracker,
    obstacleStreak: 0,
    highest: reached ? outcome.advances : tracker.highest,
    sinceAdvance: reached ? 0 : tracker.sinceAdvance + 1,
  };
}

/** X-51: enough actions in a row went by without reaching a new case step. */
export const isDrifting = (tracker: CaseTracker): boolean => tracker.sinceAdvance >= MAX_ACTIONS_WITHOUT_ADVANCE;

/**
 * Case steps still not worked on when the agent asks to check (X-52). Every step up to `highest` was worked on by an
 * action. The LAST step of a case is often the check itself ("Verify the product page"), so it counts as covered when
 * one of the checks being asked for verifies it (its `advances` is the last step); every step before it needs an action.
 */
export function missingSteps(tracker: CaseTracker, checkedSteps: readonly number[]): number[] {
  const lastIsChecked = checkedSteps.includes(tracker.total);
  return Array.from({ length: tracker.total }, (_, offset) => offset + 1).filter(
    (step) => step > tracker.highest && !(step === tracker.total && lastIsChecked),
  );
}

export function describeMissing(missing: readonly number[], stepTexts: readonly string[]): string {
  return missing.map((step) => `${step}${stepTexts[step - 1] === undefined ? "" : ` ("${clipText(stepTexts[step - 1]!)}")`}`).join(", ");
}
