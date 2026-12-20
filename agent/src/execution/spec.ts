import {
  isExpectStep,
  placeholderName,
  replayableSteps,
  resolveStepUrl,
  targetMatcher,
  type ExecutionStep,
  type Target,
  type TraceEntry,
} from "../contract/index.js";

/** A case as the exporter needs it: its identity and the trace the runner recorded (X-45). */
export interface TracedCase {
  caseId: string;
  title: string;
  trace: readonly Pick<TraceEntry, "status" | "step" | "reason" | "verifiedBy" | "evidence">[];
}

export interface SpecOptions {
  /** The default of `BASE_URL`. The generated file reads `process.env.BASE_URL` first. */
  baseUrl: string;
}

const INDENT = "  ";
const ENV_PREFIX = "TEST_DATA_";

/** A string as a double-quoted TypeScript literal: quotes, backslashes, newlines, `${` and line separators are safe. */
function lit(value: string): string {
  return JSON.stringify(value).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/** Text for a `//` comment: one line, no control characters. */
function commentText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim();
}

/**
 * The Playwright locator of a target: exact by default, by prefix for a cut name, `.nth(i)` for an index. A check
 * without an index looks at the first match (`.first()`), like the driver: a text that appears in several places is
 * still shown, and Playwright's strict mode would otherwise reject it.
 */
function locator(target: Target, isCheck = false): string {
  const { text, exact } = targetMatcher(target);
  const options = exact ? "{ exact: true }" : "{}";
  const base =
    "role" in target
      ? `page.getByRole(${lit(target.role)}, { name: ${lit(text)}${exact ? ", exact: true" : ""} })`
      : "label" in target
        ? `page.getByLabel(${lit(text)}, ${options})`
        : `page.getByText(${lit(text)}, ${options})`;
  if (target.index !== undefined) return `${base}.nth(${target.index})`;
  return isCheck ? `${base}.first()` : base;
}

/** A placeholder is read from the environment at run time, so no test data value is ever written in the file. */
function valueExpression(value: string): string {
  const name = placeholderName(value);
  return name === undefined ? lit(value) : `requireTestData(${lit(`${ENV_PREFIX}${name.toUpperCase()}`)})`;
}

function stepCode(step: ExecutionStep): string {
  switch (step.action) {
    case "goto":
      return `await page.goto(new URL(${lit(step.url)}, BASE_URL).toString());`;
    case "click":
      return `await ${locator(step.target)}.click();`;
    case "fill":
      return `await ${locator(step.target)}.fill(${valueExpression(step.value)});`;
    case "select":
      return `await ${locator(step.target)}.selectOption({ label: ${valueExpression(step.value)} });`;
    case "press":
      return `await page.keyboard.press(${lit(step.key)});`;
    case "dismiss_overlay":
      return "await dismissOverlay(page);";
    case "scroll":
      return `await page.mouse.wheel(0, ${step.direction === "down" ? "" : "-"}(page.viewportSize()?.height ?? 800));`;
    case "expect_visible":
      return `await expect(${locator(step.target, true)}).toBeVisible();`;
    case "expect_text":
      return `await expect(${locator(step.target, true)}).toContainText(${lit(step.text)});`;
    case "expect_url":
      return `await expect(page).toHaveURL(new URL(${lit(step.url)}, BASE_URL).toString());`;
  }
}

/** Why a case cannot be exported, or undefined when it can. A trace that leaves the origin is never written as a test. */
function exportProblem(steps: readonly ExecutionStep[], baseUrl: string, hasEvidence: boolean): string | undefined {
  if (!hasEvidence && !steps.some(isExpectStep)) return "the case ran no accepted check, so there is nothing to replay";
  for (const step of steps) {
    if (step.action !== "goto") continue;
    const resolved = resolveStepUrl(step.url, baseUrl);
    if (!resolved.ok) return resolved.reason;
  }
  return undefined;
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The replay of an expectation that was verified by interpretation (its literal text was never on the page): the
 * evidence the judge quoted, which is real page text. An address is checked against the URL, anything else as text of
 * the page. The comment says it was interpreted, so a person reading the spec knows where the check came from.
 */
function evidenceCode(evidence: string): string[] {
  const check = /^(https?:\/\/|\/)/.test(evidence)
    ? `await expect(page).toHaveURL(new RegExp(${lit(escapeRegExp(evidence))}));`
    : `await expect(page.locator("body")).toContainText(${lit(evidence)});`;
  return [`${INDENT}// Verified by interpretation at run time (the expected result is prose): the page showed ${lit(commentText(evidence))}.`, `${INDENT}${check}`];
}

type Replay = { step: ExecutionStep; reason: string } | { evidence: string };

function testBlock(item: TracedCase, baseUrl: string): string[] {
  const title = lit(commentText(`${item.caseId} - ${item.title}`));
  const replay: Replay[] = item.trace.flatMap((entry): Replay[] => {
    if (entry.step !== undefined && replayableSteps([entry]).length === 1) return [{ step: entry.step, reason: entry.reason }];
    if (entry.verifiedBy === "semantic" && entry.status === "ok" && entry.evidence !== undefined && entry.evidence.trim() !== "") return [{ evidence: entry.evidence.trim() }];
    return [];
  });
  const steps = replay.flatMap((entry) => ("step" in entry ? [entry.step] : []));
  const problem = exportProblem(steps, baseUrl, replay.some((entry) => "evidence" in entry));
  if (problem !== undefined) {
    return [`test.fixme(${title}, async () => {`, `${INDENT}// Not exported: ${commentText(problem)}`, "});"];
  }
  const lines = [`test(${title}, async ({ page }) => {`, `${INDENT}await page.goto(BASE_URL);`];
  for (const entry of replay) {
    if ("evidence" in entry) {
      lines.push(...evidenceCode(entry.evidence));
      continue;
    }
    // The case step the action worked on, or `obstacle` for something that only blocked the page (X-49).
    const label = entry.step.advances === "obstacle" ? "Obstacle (a dialog or banner that blocked the page)" : `Case step ${entry.step.advances}`;
    lines.push(`${INDENT}// ${label}: ${commentText(entry.reason)}`, `${INDENT}${stepCode(entry.step)}`);
  }
  lines.push("});");
  return lines;
}

/**
 * The helper the exported `dismiss_overlay` calls (X-67). The agent's driver chose among several ways at run time; a
 * replay cannot know which one a page needs, so this tries them in the same order and gives up quietly. Best effort.
 */
const DISMISS_OVERLAY_HELPER = [
  "// Best effort, like the agent's dismiss_overlay: Escape, then a visible close control by its name or text. Adjust it to your page.",
  "async function dismissOverlay(page: Page): Promise<void> {",
  `${INDENT}await page.keyboard.press("Escape");`,
  `${INDENT}for (const name of ["Close", "Cerrar", "Dismiss", "Descartar", "No thanks", "No gracias", "Later", "×", "✕", "x"]) {`,
  `${INDENT}${INDENT}const control = page.getByRole("button", { name, exact: true }).or(page.getByText(name, { exact: true })).first();`,
  `${INDENT}${INDENT}if (await control.isVisible().catch(() => false)) {`,
  `${INDENT}${INDENT}${INDENT}await control.click({ timeout: 2000 }).catch(() => undefined);`,
  `${INDENT}${INDENT}${INDENT}return;`,
  `${INDENT}${INDENT}}`,
  `${INDENT}}`,
  "}",
];

/**
 * Writes the cases as a Playwright test file from their trace (X-06, X-45). Deterministic: no model is involved, the
 * same traces give the same text. Only what worked is written, plus the checks the runner accepted and ran. One
 * `test()` per case, starting from BASE_URL like the runner does. Placeholders become reads of the environment
 * variable TEST_DATA_<NAME> (for {{username}}: TEST_DATA_USERNAME), so no value is written in the file.
 * Throws only when `baseUrl` is not a valid http(s) URL.
 */
export function exportPlaywrightSpec(cases: readonly TracedCase[], options: SpecOptions): string {
  const base = resolveStepUrl("/", options.baseUrl);
  if (!base.ok) throw new Error("exportPlaywrightSpec: the base URL is not a valid http(s) URL.");

  const blocks = cases.map((item) => testBlock(item, options.baseUrl).join("\n"));
  const needsHelper = blocks.some((block) => block.includes("await dismissOverlay(page);"));
  const importLine = needsHelper ? 'import { test, expect, type Page } from "@playwright/test";' : 'import { test, expect } from "@playwright/test";';
  const header = [
    "// Generated by the QA agent from reviewed test cases. Pending human review: read it before relying on it.",
    "// Run it with: BASE_URL=<url> TEST_DATA_<NAME>=<value> npx playwright test",
    importLine,
    "",
    `const BASE_URL = process.env.BASE_URL ?? ${lit(options.baseUrl)};`,
    "",
    "function requireTestData(name: string): string {",
    `${INDENT}const value = process.env[name];`,
    `${INDENT}if (value === undefined || value === "") {`,
    `${INDENT}${INDENT}throw new Error("Missing test data: set the environment variable " + name + ".");`,
    `${INDENT}}`,
    `${INDENT}return value;`,
    "}",
    ...(needsHelper ? ["", ...DISMISS_OVERLAY_HELPER] : []),
  ];
  return [...header, "", ...blocks.flatMap((block) => [block, ""])].join("\n");
}
