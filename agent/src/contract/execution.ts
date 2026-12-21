import { z } from "zod";
import {
  BlockedResponseSchema,
  CONTRACT_VERSION,
  DataAuthorizationSchema,
  FailedResponseSchema,
  ModelIdSchema,
  ResponseMetaSchema,
  TestCaseSchema,
} from "./schemas.js";

/**
 * Contract of the web execution operations (v0.5.0): the closed step set and `decideNextAction`, the one model
 * operation of the adaptive loop (observe, decide one action, act, observe again).
 * Nothing here is executed: a step is data that the runner validates and a `BrowserDriver` performs (X-28).
 * This file uses no Node API, so the web can read it through the `@contract` alias.
 */

export const MAX_CASES_PER_RUN = 20;
/** Runs of a case in one run, counting every row of an outline as one (G-14). A plain case counts one. */
export const MAX_EXECUTIONS_PER_RUN = 30;
/** Decisions per case (X-44). Every decision that proposes an action counts, whether it ran or was refused. */
export const MAX_ACTIONS_PER_CASE = 25;
export const STEP_TIMEOUT_MS = 10_000;
export const RUN_TIMEOUT_MS = 30 * 60 * 1000;
/** The observation given to the model, and each page of the explored map, never exceed this (X-43). */
export const MAX_SNAPSHOT_CHARS = 7000;
export const MAX_EXPLORED_PAGES = 8;
export const MAX_PLACEHOLDERS = 30;
export const MAX_HISTORY_ENTRIES = 12;
export const MAX_TARGET_INDEX = 20;
/** Obstacle actions (X-50, X-70): at most this many in a row, and this many in a case. They do not count toward the drift guard. */
export const MAX_CONSECUTIVE_OBSTACLES = 6;
export const MAX_OBSTACLES_PER_CASE = 10;
/** Actions in a row that do not reach a new case step before the case ends `blocked` (X-51). */
export const MAX_ACTIONS_WITHOUT_ADVANCE = 8;
/** Give-up policy (X-69): how many times in a row a `cannot_continue` is refused with guidance before it is accepted. */
export const MAX_GIVE_UP_PUSHBACKS = 2;
/** A `cannot_continue` is accepted at once once the case has executed this many actions (X-69). */
export const MIN_ACTIONS_TO_GIVE_UP = 8;
/** Tokens a run may spend in model calls (X-44). The server's `QA_AGENT_EXEC_TOKEN_BUDGET` sets it within the bounds. */
export const DEFAULT_TOKEN_BUDGET = 400_000;
export const MIN_TOKEN_BUDGET = 10_000;
export const MAX_TOKEN_BUDGET = 5_000_000;
/** A name cut by the observation builder ends with this mark and matches by prefix. */
export const TRUNCATION_MARK = "…";
const MAX_CASE_STEP_NUMBER = 1000;

const text = z.string().trim().min(1);

const hasNoControlChars = (value: string) => !/[\u0000-\u001f\u007f]/.test(value);
const NO_CONTROL_CHARS = "Control characters are not allowed.";

const boundedText = (max: number) => text.max(max).refine(hasNoControlChars, NO_CONTROL_CHARS);

export const STEP_ACTIONS = [
  "goto",
  "click",
  "fill",
  "select",
  "press",
  "dismiss_overlay",
  "scroll",
  "expect_visible",
  "expect_text",
  "expect_url",
] as const;
export const EXPECT_ACTIONS = ["expect_visible", "expect_text", "expect_url"] as const;
/** Directions of a `scroll` (X-71): one screen. */
export const SCROLL_DIRECTIONS = ["down", "up"] as const;

/** Accessible roles a target may use. A closed set: a role is never free text. */
export const TARGET_ROLES = [
  "alert",
  "article",
  "banner",
  "button",
  "cell",
  "checkbox",
  "combobox",
  "dialog",
  "figure",
  "form",
  "grid",
  "gridcell",
  "heading",
  "img",
  "link",
  "list",
  "listbox",
  "listitem",
  "main",
  "menu",
  "menuitem",
  "navigation",
  "option",
  "radio",
  "region",
  "row",
  "searchbox",
  "slider",
  "spinbutton",
  "status",
  "switch",
  "tab",
  "table",
  "tabpanel",
  "textbox",
] as const;

/**
 * Where a step acts. Three shapes, no CSS, no XPath. How the driver resolves each one (exact, case-sensitive
 * match, the same as the exported spec): role+name = getByRole(role, { name, exact: true }), label =
 * getByLabel(label, { exact: true }), text = getByText(text, { exact: true }). A name that ends with the
 * truncation mark (the observation cuts long names) matches by prefix instead. `index` (0-based) picks one of
 * several matches, in page order: `.nth(index)`.
 */
const targetIndex = z.number().int().min(0).max(MAX_TARGET_INDEX).optional();

export const TargetSchema = z.union([
  z.strictObject({ role: z.enum(TARGET_ROLES), name: boundedText(300), index: targetIndex }),
  z.strictObject({ label: boundedText(300), index: targetIndex }),
  z.strictObject({ text: boundedText(300), index: targetIndex }),
]);

/** The text a target looks for and whether it must match exactly (a truncated name matches by prefix). */
export function targetMatcher(target: Target): { text: string; exact: boolean } {
  const raw = "role" in target ? target.name : "label" in target ? target.label : target.text;
  return raw.endsWith(TRUNCATION_MARK)
    ? { text: raw.slice(0, -TRUNCATION_MARK.length).trimEnd(), exact: false }
    : { text: raw, exact: true };
}

const PLACEHOLDER_NAME = "[A-Za-z][A-Za-z0-9_]{0,39}";
const PLACEHOLDER_PATTERN = new RegExp(`^\\{\\{(${PLACEHOLDER_NAME})\\}\\}$`);

export const PlaceholderNameSchema = z.string().regex(new RegExp(`^${PLACEHOLDER_NAME}$`));

/** The name inside a `{{name}}` placeholder, or undefined when the value is a literal. */
export function placeholderName(value: string): string | undefined {
  return PLACEHOLDER_PATTERN.exec(value)?.[1];
}

/** A `fill`/`select` value is a literal or exactly one placeholder; a placeholder is never mixed with text. */
const StepValueSchema = z
  .string()
  .max(500)
  .refine(hasNoControlChars, NO_CONTROL_CHARS)
  .refine(
    (value) => !/\{\{|\}\}/.test(value) || placeholderName(value) !== undefined,
    "A value is a literal or exactly one placeholder such as {{name}}.",
  );

const PATH_PATTERN = /^\/(?!\/)[^\s\\]*$/;
const ABSOLUTE_URL_PATTERN = /^https?:\/\/[^\s\\]+$/i;

/** A path ("/cart") or an http(s) URL. The runner and the driver enforce the origin. */
const UrlRefSchema = z
  .string()
  .max(2000)
  .refine(hasNoControlChars, NO_CONTROL_CHARS)
  .refine((value) => PATH_PATTERN.test(value) || ABSOLUTE_URL_PATTERN.test(value), "Use a path such as /cart or an http(s) URL.");

/** Number of the case step this step comes from (1-based): traceability, X-05. */
const caseStep = z.number().int().min(1).max(MAX_CASE_STEP_NUMBER);

/** What an action is for (X-49): the case step it works on, or `obstacle` when it only removes something that blocks the page. */
export const OBSTACLE = "obstacle" as const;
const advancesAction = z.union([caseStep, z.literal(OBSTACLE)]);

const ClickStepSchema = z.strictObject({ action: z.literal("click"), advances: advancesAction, target: TargetSchema });
const FillStepSchema = z.strictObject({ action: z.literal("fill"), advances: advancesAction, target: TargetSchema, value: StepValueSchema });
const SelectStepSchema = z.strictObject({ action: z.literal("select"), advances: advancesAction, target: TargetSchema, value: StepValueSchema });
const GotoStepSchema = z.strictObject({ action: z.literal("goto"), advances: advancesAction, url: UrlRefSchema });
const PressStepSchema = z.strictObject({ action: z.literal("press"), advances: advancesAction, key: z.string().regex(/^[A-Za-z0-9]{1,20}(\+[A-Za-z0-9]{1,20}){0,3}$/) });
/**
 * X-67: the DRIVER tries the known ways to close a pop-up (Escape, a close control inside the top dialog, a close class,
 * a click outside) and reports which one worked. The model gives no target and no code. It is always an obstacle.
 */
const DismissOverlayStepSchema = z.strictObject({ action: z.literal("dismiss_overlay"), advances: z.literal(OBSTACLE) });
/** X-71: one screen down or up, to reveal what is below the fold. It carries no target and advances nothing by itself. */
const ScrollStepSchema = z.strictObject({ action: z.literal("scroll"), advances: advancesAction, direction: z.enum(SCROLL_DIRECTIONS) });
/** A check verifies a case step; it is never an obstacle. */
const ExpectVisibleStepSchema = z.strictObject({ action: z.literal("expect_visible"), advances: caseStep, target: TargetSchema });
const ExpectTextStepSchema = z.strictObject({ action: z.literal("expect_text"), advances: caseStep, target: TargetSchema, text: boundedText(500) });
const ExpectUrlStepSchema = z.strictObject({ action: z.literal("expect_url"), advances: caseStep, url: UrlRefSchema });

/** What the agent does to the page: never a check. */
export const ActionStepSchema = z.discriminatedUnion("action", [
  GotoStepSchema,
  ClickStepSchema,
  FillStepSchema,
  SelectStepSchema,
  PressStepSchema,
  DismissOverlayStepSchema,
  ScrollStepSchema,
]);

/** A check on the page. The driver decides it; the model never does (X-41). */
export const CheckStepSchema = z.discriminatedUnion("action", [ExpectVisibleStepSchema, ExpectTextStepSchema, ExpectUrlStepSchema]);

export const ExecutionStepSchema = z.discriminatedUnion("action", [
  GotoStepSchema,
  ClickStepSchema,
  FillStepSchema,
  SelectStepSchema,
  PressStepSchema,
  DismissOverlayStepSchema,
  ScrollStepSchema,
  ExpectVisibleStepSchema,
  ExpectTextStepSchema,
  ExpectUrlStepSchema,
]);

export type Target = z.infer<typeof TargetSchema>;
export type ExecutionStep = z.infer<typeof ExecutionStepSchema>;
export type ActionStep = z.infer<typeof ActionStepSchema>;
export type CheckStep = z.infer<typeof CheckStepSchema>;
export type StepAction = (typeof STEP_ACTIONS)[number];

export function isExpectStep(step: { action: string }): boolean {
  return (EXPECT_ACTIONS as readonly string[]).includes(step.action);
}

/** Names of the placeholders a step reads. Only `fill` and `select` carry a value. */
export function placeholdersOf(step: ExecutionStep): string[] {
  if (step.action !== "fill" && step.action !== "select") return [];
  const name = placeholderName(step.value);
  return name === undefined ? [] : [name];
}

function describeTarget(target: Target): string {
  const where = target.index === undefined ? "" : ` #${target.index}`;
  if ("role" in target) return `${target.role} "${target.name}"${where}`;
  if ("label" in target) return `label "${target.label}"${where}`;
  return `text "${target.text}"${where}`;
}

/** One readable line for a step, for progress views and reports. Placeholders stay as `{{name}}`. */
export function describeStep(step: ExecutionStep): string {
  switch (step.action) {
    case "goto":
      return `Go to ${step.url}`;
    case "click":
      return `Click ${describeTarget(step.target)}`;
    case "fill":
      return `Fill ${describeTarget(step.target)} with "${step.value}"`;
    case "select":
      return `Select "${step.value}" in ${describeTarget(step.target)}`;
    case "press":
      return `Press ${step.key}`;
    case "dismiss_overlay":
      return "Dismiss the dialog or overlay";
    case "scroll":
      return `Scroll ${step.direction}`;
    case "expect_visible":
      return `Expect ${describeTarget(step.target)} to be visible`;
    case "expect_text":
      return `Expect ${describeTarget(step.target)} to contain "${step.text}"`;
    case "expect_url":
      return `Expect the URL to be ${step.url}`;
  }
}

export type ResolvedUrl = { ok: true; url: string } | { ok: false; reason: string };

/**
 * Resolves a step URL (a path or a URL) against the base URL and refuses anything that leaves its origin (X-29).
 * Pure, so the runner, the spec export and the driver adapter apply the same rule.
 */
export function resolveStepUrl(url: string, baseUrl: string): ResolvedUrl {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return { ok: false, reason: "The base URL is not valid." };
  }
  if (base.protocol !== "http:" && base.protocol !== "https:") {
    return { ok: false, reason: "Only http and https URLs can be visited." };
  }
  let resolved: URL;
  try {
    resolved = new URL(url, base);
  } catch {
    return { ok: false, reason: "The URL is not valid." };
  }
  if (resolved.origin !== base.origin) {
    return { ok: false, reason: `The URL points to another origin (${resolved.origin}), which is not allowed.` };
  }
  return { ok: true, url: resolved.href };
}

/**
 * The comparison behind `expect_url`: the expected path or URL, resolved against the base, equals the observed URL.
 * The fragment is ignored. The driver adapter uses it to decide the check; the exported spec asserts the same.
 */
export function urlMatches(expected: string, observed: string, baseUrl: string): boolean {
  const resolved = resolveStepUrl(expected, baseUrl);
  if (!resolved.ok) return false;
  try {
    const left = new URL(resolved.url);
    const right = new URL(observed);
    return left.origin === right.origin && left.pathname === right.pathname && left.search === right.search;
  } catch {
    return false;
  }
}

/** One page of the explored map (X-08). `snapshot` is a trimmed accessibility snapshot, never a screenshot. */
export const PageMapEntrySchema = z.strictObject({
  url: z.string().min(1).max(2000),
  title: z.string().max(300),
  snapshot: z.string().max(MAX_SNAPSHOT_CHARS),
});

const placeholdersAreUnique = (names: readonly string[]) =>
  new Set(names.map((name) => name.toLowerCase())).size === names.length;

/** Test data names only, never values (X-27). */
const PlaceholdersSchema = z
  .array(PlaceholderNameSchema)
  .max(MAX_PLACEHOLDERS)
  .refine(placeholdersAreUnique, "Placeholder names must be unique, ignoring case.");

const reasonText = boundedText(300);

/** One short sentence in Spanish, shown live to the person (X-40). */
export const ReasonSchema = reasonText;

/** One entry of what the agent already did: the model reads it so it does not repeat a failed action (X-39). */
export const HistoryEntrySchema = z.strictObject({
  action: boundedText(400),
  /** What the action was for: a case step number or `obstacle`. Absent for a reply that was not a valid decision. */
  advances: advancesAction.optional(),
  reason: reasonText,
  outcome: z.enum(["ok", "failed"]),
  /** Short text of what happened. Test data values are never in it. */
  observed: z.string().max(300).optional(),
});

/** Where the runner says the case stands (X-50). The model reads it; it never writes it. */
export const CaseProgressViewSchema = z.strictObject({
  /** Steps the agent already moved past. */
  done: z.array(caseStep).max(MAX_CASE_STEP_NUMBER),
  /** The step it is working on now, or null before the first one. */
  current: caseStep.nullable(),
  /** The step it may start next, or null when it is on the last one. */
  next: caseStep.nullable(),
  total: z.number().int().min(1).max(MAX_CASE_STEP_NUMBER),
  /** Obstacle actions used so far in this case. */
  obstaclesUsed: z.number().int().min(0).max(MAX_OBSTACLES_PER_CASE),
});

export const ObservationSchema = z.strictObject({
  url: z.string().min(1).max(2000),
  title: z.string().max(300),
  snapshot: z.string().max(MAX_SNAPSHOT_CHARS),
});

export const DecideNextActionRequestSchema = z.strictObject({
  /** The whole case is the goal. Its steps and expected result are the person's text, already masked of test data. */
  testCase: TestCaseSchema,
  /** Test data names only, never values (X-27). */
  placeholders: PlaceholdersSchema.default([]),
  observation: ObservationSchema,
  /** The latest actions, oldest first. */
  history: z.array(HistoryEntrySchema).max(MAX_HISTORY_ENTRIES).default([]),
  /** Decisions left for this case, this one included. */
  remainingActions: z.number().int().min(1).max(MAX_ACTIONS_PER_CASE),
  /** Which case steps are done, the current one and the next (X-50, X-53). */
  progress: CaseProgressViewSchema,
  /** Pages the optional exploration read (address and title only). Given on the first decision of a case. */
  siteMap: z.array(z.strictObject({ url: z.string().min(1).max(2000), title: z.string().max(300) })).max(MAX_EXPLORED_PAGES).optional(),
  /** From the story the case comes from. It decides which models may see the case. */
  dataAuthorization: DataAuthorizationSchema,
  /** ICA model for this request. Absent means the configured model. The gate applies to it. */
  model: ModelIdSchema.optional(),
});

/** The model proposes; the runner validates, refuses or executes. It never declares a pass or a fail (X-10). */
export const DecisionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("act"), step: ActionStepSchema, reason: reasonText }),
  z.strictObject({ kind: z.literal("ready_to_check"), checks: z.array(CheckStepSchema).min(1).max(5), reason: reasonText }),
  z.strictObject({ kind: z.literal("cannot_continue"), reason: reasonText }),
]);

export const DecideNextActionCompletedSchema = z.strictObject({
  status: z.literal("completed"),
  contractVersion: z.literal(CONTRACT_VERSION),
  reviewStatus: z.literal("proposed"),
  decision: DecisionSchema,
  meta: ResponseMetaSchema,
});

export const DecideNextActionResponseSchema = z.union([DecideNextActionCompletedSchema, FailedResponseSchema, BlockedResponseSchema]);

/** The most characters of the quote that proves an expectation, and of the reason that says why. */
export const MAX_EVIDENCE_CHARS = 300;
export const MAX_INTERPRETATION_CHARS = 600;

/**
 * `verifyExpectation`: the semantic check of an expected result against the page the run ended on. Used when the
 * expectation is written as intent (prose, maybe in another language than the page) and no literal text can prove it.
 * The model only judges: the runner accepts `met: true` only when `evidence` is a real piece of the observation.
 */
export const VerifyExpectationRequestSchema = z.strictObject({
  /** The case, already masked of test data. Its expected result (or, without one, its title) is what is verified. */
  testCase: TestCaseSchema,
  /** The page the case ended on: the same masked observation the loop builds. */
  observation: ObservationSchema,
  dataAuthorization: DataAuthorizationSchema,
  model: ModelIdSchema.optional(),
});

export const VerificationSchema = z.strictObject({
  met: z.boolean(),
  /** An exact quote of the observation (the URL line included) that shows the expectation. Empty when it is not met. */
  evidence: z.string().max(MAX_EVIDENCE_CHARS),
  /** In Spanish: why the page meets the expectation, or what the page shows instead. */
  reason: boundedText(MAX_INTERPRETATION_CHARS),
});

export const VerifyExpectationCompletedSchema = z.strictObject({
  status: z.literal("completed"),
  contractVersion: z.literal(CONTRACT_VERSION),
  reviewStatus: z.literal("proposed"),
  verification: VerificationSchema,
  meta: ResponseMetaSchema,
});

export const VerifyExpectationResponseSchema = z.union([VerifyExpectationCompletedSchema, FailedResponseSchema, BlockedResponseSchema]);

export type VerifyExpectationRequest = z.infer<typeof VerifyExpectationRequestSchema>;
export type Verification = z.infer<typeof VerificationSchema>;
export type VerifyExpectationCompleted = z.infer<typeof VerifyExpectationCompletedSchema>;
export type VerifyExpectationResponse = z.infer<typeof VerifyExpectationResponseSchema>;

export type PageMapEntry = z.infer<typeof PageMapEntrySchema>;
export type CaseProgressView = z.infer<typeof CaseProgressViewSchema>;
export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;
export type Observation = z.infer<typeof ObservationSchema>;
export type DecideNextActionRequest = z.infer<typeof DecideNextActionRequestSchema>;
export type Decision = z.infer<typeof DecisionSchema>;
export type DecideNextActionCompleted = z.infer<typeof DecideNextActionCompletedSchema>;
export type DecideNextActionResponse = z.infer<typeof DecideNextActionResponseSchema>;
