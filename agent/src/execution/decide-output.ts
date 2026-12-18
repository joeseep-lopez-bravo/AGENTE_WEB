import {
  CONTRACT_VERSION,
  DecideNextActionCompletedSchema,
  DecisionSchema,
  STEP_ACTIONS,
  TRUNCATION_MARK,
  placeholdersOf,
  targetMatcher,
  type DecideNextActionCompleted,
  type DecideNextActionRequest,
  type ExecutionStep,
  type ResponseMeta,
  type Target,
} from "../contract/index.js";
import { containsCredential } from "../gate/credentials.js";
import { dropNulls, extractJson } from "../review/output.js";
import type { Parsed } from "../chain/runner.js";
import { normalizeText } from "./text.js";

const MAX_REPORTED_ERRORS = 8;
const OUTPUT_KEYS = ["kind", "reason", "step", "checks"] as const;
const ACTION_LIST = STEP_ACTIONS.join(", ");
const FORBIDDEN_STEP_KEYS = ["selector", "css", "xpath", "script", "code", "js", "file", "path"];

function issueMessages(error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] }): string[] {
  return error.issues.slice(0, MAX_REPORTED_ERRORS).map((issue) => {
    const path = issue.path.map(String).join(".") || "(root)";
    const hint = path.endsWith("target") ? " Use {role,name}, {label} or {text} only, with an optional index." : "";
    return `${path}: ${issue.message}${hint}`;
  });
}

/** Wrong shapes the schema would report as "Invalid input": named here so the repair attempt can act on them. */
function rawStepErrors(steps: readonly unknown[], label: string): string[] {
  const errors: string[] = [];
  steps.forEach((step, index) => {
    const name = steps.length === 1 ? label : `${label} ${index + 1}`;
    if (typeof step !== "object" || step === null || Array.isArray(step)) {
      errors.push(`${name} is not an object.`);
      return;
    }
    const action = (step as Record<string, unknown>)["action"];
    if (typeof action !== "string" || !(STEP_ACTIONS as readonly string[]).includes(action)) {
      errors.push(`${name} uses the action ${JSON.stringify(action)}, which is not allowed. Use only: ${ACTION_LIST}.`);
    }
    const forbidden = Object.keys(step).filter((key) => FORBIDDEN_STEP_KEYS.includes(key));
    if (forbidden.length > 0) {
      errors.push(`${name} has the field ${forbidden.join(", ")}: CSS selectors, scripts and free code are not allowed.`);
    }
  });
  return errors;
}

const targetStrings = (target: Target): string[] => [targetMatcher(target).text];

/** Strings of a step that are not a `fill`/`select` value: a placeholder there would never be substituted. */
function nonValueStrings(step: ExecutionStep): string[] {
  switch (step.action) {
    case "goto":
    case "expect_url":
      return [step.url];
    case "press":
      return [step.key];
    case "dismiss_overlay":
      return [];
    case "scroll":
      return [step.direction];
    case "click":
    case "fill":
    case "select":
    case "expect_visible":
      return Object.values(step.target).filter((value): value is string => typeof value === "string");
    case "expect_text":
      return [...Object.values(step.target).filter((value): value is string => typeof value === "string"), step.text];
  }
}

/** `role "name"` of every element line the observation lists (`- role "name" [state] (xN)`), normalized. */
function observedElements(snapshot: string): Set<string> {
  const found = new Set<string>();
  for (const line of snapshot.split("\n")) {
    const match = /^\s*- ([a-z]+) "((?:[^"\\]|\\.)*)"/.exec(line);
    if (match !== null) found.add(`${match[1]}|${normalizeText(match[2] ?? "")}`);
  }
  return found;
}

/**
 * An action may only act on something the observation shows: the model never invents a locator (the Amazon bug).
 * A role+name target must match a listed element of that role (a cut name, ending with …, matches by prefix), so
 * `link "Backpack"` is refused when the page only lists `button "View details for Backpack"`. A label or text
 * target must appear in the observation.
 */
function groundedInObservation(step: ExecutionStep, snapshot: string): boolean {
  if (snapshot.trim() === "") return true;
  if (step.action !== "click" && step.action !== "fill" && step.action !== "select") return true;
  const { text } = targetMatcher(step.target);
  const wanted = normalizeText(text);
  if (wanted === "") return true;
  if ("role" in step.target) {
    const elements = observedElements(snapshot);
    // An observation that lists no element lines is plain text (a hand-written one): fall back to the text.
    if (elements.size === 0) return normalizeText(snapshot).includes(wanted);
    const cut = step.target.name.endsWith(TRUNCATION_MARK);
    for (const element of elements) {
      const [role, name = ""] = element.split("|");
      if (role === step.target.role && (cut ? name.startsWith(wanted) : name === wanted)) return true;
    }
    return false;
  }
  return normalizeText(snapshot).includes(wanted);
}

/** Checks a shape-valid step against the request: traceability, declared placeholders, no secrets, real target. */
function stepErrors(step: ExecutionStep, request: DecideNextActionRequest, label: string, onPage: boolean): string[] {
  const errors: string[] = [];
  const declared = new Set(request.placeholders);
  const caseStepCount = request.testCase.steps.length;
  if (typeof step.advances === "number" && step.advances > caseStepCount) {
    errors.push(`${label}: advances ${step.advances} does not exist, the case has ${caseStepCount} steps.`);
  }
  for (const name of placeholdersOf(step)) {
    if (!declared.has(name)) {
      const available = request.placeholders.length === 0 ? "none are available" : `available: ${request.placeholders.join(", ")}`;
      errors.push(`${label}: the placeholder {{${name}}} is not declared (${available}).`);
    }
  }
  if (nonValueStrings(step).some((value) => /\{\{|\}\}/.test(value))) {
    errors.push(`${label}: placeholders are only allowed as the value of fill and select.`);
  }
  if ((step.action === "fill" || step.action === "select") && containsCredential(step.value)) {
    errors.push(`${label}: the value looks like a credential. Use a placeholder from the list instead.`);
  }
  if (onPage && !groundedInObservation(step, request.observation.snapshot)) {
    const target = (step as { target: Target }).target;
    const shown = "role" in target ? `${target.role} "${target.name}"` : `"${targetStrings(target)[0]}"`;
    errors.push(
      `${label}: the target ${shown} is not in the page observation. Copy the role and the exact name of an element line of the observation (for example link "Name"), or use the search box or the navigation to reach it.`,
    );
  }
  return errors;
}

/**
 * Turns the model reply into a decision. The reply is data: it is validated, never run (X-28). An action must act
 * on something the observation shows; a placeholder must be declared; a literal credential is refused. Whether a
 * check is quoted from the case is decided by the runner (X-41), which tells the model why it was refused.
 */
export function parseDecisionOutput(
  content: string,
  request: DecideNextActionRequest,
  meta: ResponseMeta,
): Parsed<DecideNextActionCompleted> {
  const raw = extractJson(content);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ["The reply is not a single valid JSON object."] };
  }
  const output = dropNulls(raw) as Record<string, unknown>;

  const unexpected = Object.keys(output).filter((key) => !(OUTPUT_KEYS as readonly string[]).includes(key));
  if (unexpected.length > 0) {
    return { ok: false, errors: [`Unexpected keys: ${unexpected.join(", ")}. Use only the specified keys.`] };
  }
  if (output["kind"] === "act" && output["step"] !== undefined) {
    const shape = rawStepErrors([output["step"]], "The step");
    if (shape.length > 0) return { ok: false, errors: shape };
  }
  if (output["kind"] === "ready_to_check" && Array.isArray(output["checks"])) {
    const shape = rawStepErrors(output["checks"], "Check");
    if (shape.length > 0) return { ok: false, errors: shape.slice(0, MAX_REPORTED_ERRORS) };
  }

  const decision = DecisionSchema.safeParse(output);
  if (!decision.success) return { ok: false, errors: issueMessages(decision.error) };

  const errors: string[] = [];
  if (decision.data.kind === "act") {
    errors.push(...stepErrors(decision.data.step, request, "The step", true));
  } else if (decision.data.kind === "ready_to_check") {
    decision.data.checks.forEach((check, index) => errors.push(...stepErrors(check, request, `Check ${index + 1}`, false)));
  }
  if (errors.length > 0) return { ok: false, errors: errors.slice(0, MAX_REPORTED_ERRORS) };

  const completed = DecideNextActionCompletedSchema.safeParse({
    status: "completed",
    contractVersion: CONTRACT_VERSION,
    reviewStatus: "proposed",
    decision: decision.data,
    meta,
  });
  return completed.success
    ? { ok: true, value: completed.data }
    : { ok: false, errors: issueMessages(completed.error) };
}
