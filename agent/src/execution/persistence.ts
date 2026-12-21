import { MAX_GIVE_UP_PUSHBACKS, MIN_ACTIONS_TO_GIVE_UP, isExpectStep, type TraceEntry } from "../contract/index.js";
import { BOT_WALL_NOTICE, OVERLAY_NOTICE, SITE_ERROR_NOTICE } from "./observation.js";
import type { CaseTracker } from "./tracker.js";

/**
 * The persistence policy of the runner (X-67 to X-72). Pure: everything here reads the trace or the observation text
 * and returns a decision or a sentence. The runner uses it to push back on a premature `cannot_continue`, to guide
 * the agent after a target was not found, to tell a robot wall from an agent that gave up, and to write for the
 * person which ways were tried.
 */

export type Strategy = "click_role" | "click_text" | "escape" | "dismiss_overlay" | "scroll" | "goto";

/** In the order the agent should try them (the obstacle ladder of the prompt). */
const LADDER: readonly Strategy[] = ["click_role", "click_text", "escape", "dismiss_overlay", "scroll", "goto"];

const TRIED_LABEL: Readonly<Record<Strategy, string>> = {
  click_role: "clic por nombre (rol)",
  click_text: "clic por texto",
  escape: "tecla Escape",
  dismiss_overlay: "cerrar la ventana emergente (dismiss_overlay)",
  scroll: "desplazar la página",
  goto: "ir directo a otra página",
};

const TRY_HINT: Readonly<Record<Strategy, string>> = {
  click_role: "click it by role and name",
  click_text: 'click its control with a text target ("×", "Close", or a CLICKABLE line)',
  escape: "press Escape",
  dismiss_overlay: "use dismiss_overlay",
  scroll: "scroll to reveal controls",
  goto: "go around it with the search box, the navigation or a goto",
};

/** Actions that ran (they worked or failed), in order. Refused proposals and notes did not run. */
const executed = (trace: readonly TraceEntry[]): TraceEntry[] =>
  trace.filter((entry) => entry.step !== undefined && entry.status !== "refused" && !isExpectStep(entry.step));

export const executedActionCount = (trace: readonly TraceEntry[]): number => executed(trace).length;

/** Which ways of getting past an obstacle the trace shows the agent already tried (X-69). */
export function strategiesTried(trace: readonly TraceEntry[]): ReadonlySet<Strategy> {
  const tried = new Set<Strategy>();
  for (const entry of executed(trace)) {
    const step = entry.step;
    if (step === undefined) continue;
    if (step.action === "click") tried.add("role" in step.target ? "click_role" : "click_text");
    else if (step.action === "press" && step.key.toLowerCase() === "escape") tried.add("escape");
    else if (step.action === "dismiss_overlay") tried.add("dismiss_overlay");
    else if (step.action === "scroll") tried.add("scroll");
    else if (step.action === "goto") tried.add("goto");
  }
  return tried;
}

/** For the person, in Spanish: the ways the agent tried, or that it tried none. */
export function describeTried(trace: readonly TraceEntry[]): string {
  const tried = strategiesTried(trace);
  const labels = LADDER.filter((strategy) => tried.has(strategy)).map((strategy) => TRIED_LABEL[strategy]);
  return labels.length === 0 ? "ninguna (solo miró la página)" : labels.join(", ");
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);

/** Where the observation says the page stands: a wall the agent cannot pass, or a pop-up still on top. */
export type PageWall = "robot" | "site_error";
export const pageWallOf = (observation: string): PageWall | undefined =>
  observation.includes(BOT_WALL_NOTICE) ? "robot" : observation.includes(SITE_ERROR_NOTICE) ? "site_error" : undefined;
export const overlayReported = (observation: string): boolean => observation.includes(OVERLAY_NOTICE);

/**
 * Has the agent reached the place of the case? Every step but possibly the last was worked on (the last one is often
 * the check itself) and at least one step was. If the thing the case needs is not there, that is a `failed` case, not a
 * `blocked` one (X-72).
 */
export const reachedGoalPlace = (tracker: CaseTracker): boolean => tracker.highest >= Math.max(1, tracker.total - 1);

export type GiveUpDecision =
  /** The runner accepts it: `why` says on what grounds. */
  | { readonly accept: true; readonly why: "wall" | "tried_enough" | "insisted" }
  /** The runner refuses it and tells the agent what to try. `guidance` goes into the history the model reads (300 characters at most). */
  | { readonly accept: false; readonly guidance: string };

/**
 * X-69: a `cannot_continue` is accepted at once on a site error page, or after 8 executed actions; the
 * first two answers otherwise get guidance (the ways not yet tried, taken from the trace) and a third one is accepted.
 * `refused` is how many answers in a row were already refused.
 */
export function decideGiveUp(input: {
  readonly trace: readonly TraceEntry[];
  readonly tracker: CaseTracker;
  readonly observation: string;
  readonly refused: number;
}): GiveUpDecision {
  // A robot or CAPTCHA wall is only a hint (it can be a false positive or go away): it does not end the case by itself.
  if (pageWallOf(input.observation) === "site_error") return { accept: true, why: "wall" };
  if (executedActionCount(input.trace) >= MIN_ACTIONS_TO_GIVE_UP) return { accept: true, why: "tried_enough" };
  if (input.refused >= MAX_GIVE_UP_PUSHBACKS) return { accept: true, why: "insisted" };

  const attempt = input.refused + 1;
  const head = `Refused (${attempt} of ${MAX_GIVE_UP_PUSHBACKS}): do not give up yet.`;
  if (reachedGoalPlace(input.tracker)) {
    return {
      accept: false,
      guidance: clip(`${head} You reached the place of the case. If what it needs is not there, ask ready_to_check with checks quoting the expected result: the browser reports it honestly.`, 300),
    };
  }
  const tried = strategiesTried(input.trace);
  const overlay = overlayReported(input.observation);
  const unused = LADDER.filter((strategy) => !tried.has(strategy) && (overlay || (strategy !== "escape" && strategy !== "dismiss_overlay")));
  const ideas = unused.slice(0, 4).map((strategy) => TRY_HINT[strategy]);
  const list = ideas.length === 0 ? "another element, the search box or the navigation" : ideas.join("; ");
  return { accept: false, guidance: clip(`${head} Try another way: ${list}.`, 300) };
}

/** The guidance after a target was not found (X-70): another kind of target, and dismiss_overlay when a pop-up is reported. */
export const targetNotFoundGuidance = (overlay: boolean): string =>
  `Try another target kind (a text or label target, or an index)${overlay ? ", or dismiss_overlay: an overlay covers the page" : ""}.`;

/** The blocked reason for the person when a give-up is accepted: what the agent said and which ways it tried. */
export const giveUpReason = (agentReason: string, trace: readonly TraceEntry[]): string =>
  `El agente no pudo continuar: ${agentReason} Formas que probó: ${describeTried(trace)}.`;

/** The reason of a `failed` case that reached its place but did not find what it needs (X-72). */
export const absentReason = (agentReason: string, tracker: CaseTracker): string =>
  `Llegó al lugar del caso (paso ${tracker.highest} de ${tracker.total}) pero no encontró lo que el caso necesita: ${agentReason}`;
