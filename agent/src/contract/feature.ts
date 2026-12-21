import {
  GHERKIN_KEYWORDS,
  type GherkinCase,
  type GherkinKeywords,
  type GherkinLanguage,
} from "./gherkin.js";

/**
 * The `.feature` text of Gherkin cases (G-06, G-15). Pure and deterministic: no Node API, so the server and the web share
 * it through the `@contract` alias. UTF-8 text with LF line ends; the keywords follow the language of the story
 * (`# language: es` for Spanish, the Gherkin default for English).
 */

/** The part of a test case the renderer reads. A case without `gherkin` is not a Gherkin case and is left out. */
export interface FeatureCase {
  readonly id: string;
  readonly title: string;
  readonly technique: string;
  readonly priority: string;
  readonly coverageItemId?: string | undefined;
  readonly gherkin?: GherkinCase | undefined;
}

export interface RenderFeatureOptions {
  readonly language: GherkinLanguage;
  readonly storyTitle: string;
  readonly story: string;
  /**
   * Write the cells of the Examples tables. Off by default: the values are the person's test data and only leave the app
   * when they choose to include it (G-15); with it off every table keeps its header and its rows, with empty cells.
   */
  readonly includeData?: boolean;
}

const INDENT = "  ";

/** One line of free text for a title or a step: no line breaks, single spaces. */
const oneLine = (value: string): string => value.replace(/[\r\n\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();

/** A table cell as Gherkin reads it back: `\` `|` and line breaks are escaped. */
export function escapeCell(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r\n|\r|\n/g, "\\n");
}

const KEYWORD_LINE = /^(@|#|\||"""|```|\*|(feature|rule|background|scenario|scenario outline|scenario template|examples|scenarios|given|when|then|and|but|característica|antecedentes|escenario|esquema del escenario|ejemplos|dado|dada|dados|dadas|cuando|entonces|y|e|pero)\b\s*:?)/i;

/** A description line that Gherkin would read as something else (a tag, a comment, a keyword) is prefixed, never dropped. */
function descriptionLine(line: string): string {
  return KEYWORD_LINE.test(line) ? `- ${line}` : line;
}

function tags(testCase: FeatureCase): string {
  const parts = [`@${testCase.id}`];
  if (testCase.coverageItemId !== undefined && testCase.coverageItemId !== "") parts.push(`@${testCase.coverageItemId}`);
  parts.push(`@priority-${testCase.priority}`, `@${testCase.technique}`);
  return parts.join(" ");
}

function stepLines(list: readonly string[], first: string, and: string, indent: string): string[] {
  return list.map(oneLine).filter((line) => line !== "").map((line, index) => `${indent}${index === 0 ? first : and} ${line}`);
}

/** Aligned pipes: every column as wide as its widest cell, left aligned. */
function tableLines(columns: readonly string[], rows: readonly (readonly string[])[], indent: string): string[] {
  const grid = [columns.map(escapeCell), ...rows.map((row) => columns.map((_, index) => escapeCell(row[index] ?? "")))];
  const widths = columns.map((_, index) => Math.max(...grid.map((row) => (row[index] ?? "").length)));
  return grid.map((row) => `${indent}| ${row.map((cell, index) => cell.padEnd(widths[index] ?? 0)).join(" | ")} |`);
}

function scenarioBlock(testCase: FeatureCase, words: GherkinKeywords, includeData: boolean): string[] {
  const gherkin = testCase.gherkin!;
  const body = "    ";
  const lines = [`${INDENT}${tags(testCase)}`, `${INDENT}${gherkin.examples === undefined ? words.scenario : words.outline}: ${oneLine(testCase.title)}`];
  lines.push(...stepLines(gherkin.given, words.given, words.and, body));
  lines.push(...stepLines(gherkin.when, words.when, words.and, body));
  lines.push(...stepLines(gherkin.then, words.then, words.and, body));
  if (gherkin.examples !== undefined) {
    const rows = includeData ? gherkin.examples.rows : gherkin.examples.rows.map((row) => row.map(() => ""));
    lines.push("", `${body}${words.examples}:`, ...tableLines(gherkin.examples.columns, rows, `${body}${INDENT}`));
  }
  return lines;
}

/**
 * The `.feature` file of the Gherkin cases in `cases`, in their order. A `Feature` named after the story, the story as its
 * description, one `Scenario` (or `Scenario Outline` with its `Examples`) per case, tagged `@TC-001 @CI-001 @priority-high
 * @<technique>`. Returns an empty string when none of the cases has Gherkin.
 */
export function renderFeature(cases: readonly FeatureCase[], options: RenderFeatureOptions): string {
  const renderable = cases.filter((testCase) => testCase.gherkin !== undefined);
  if (renderable.length === 0) return "";
  const words = GHERKIN_KEYWORDS[options.language];
  const lines: string[] = [];
  if (options.language !== "en") lines.push(`# language: ${options.language}`);
  lines.push(`${words.feature}: ${oneLine(options.storyTitle)}`);
  const description = options.story.split(/\r\n|\r|\n/).map((line) => line.trim()).filter((line) => line !== "").map(descriptionLine);
  lines.push(...description.map((line) => `${INDENT}${line}`));
  for (const testCase of renderable) {
    lines.push("", ...scenarioBlock(testCase, words, options.includeData === true));
  }
  return `${lines.join("\n")}\n`;
}

/**
 * The block of ONE case (its tags, the `Scenario` or `Scenario Outline`, its steps and its `Examples`), to copy and paste into
 * a `.feature` file that already has its `Feature` line. Empty when the case has no Gherkin. The indentation is that of a
 * scenario inside a feature.
 */
export function renderScenario(testCase: FeatureCase, options: { readonly language: GherkinLanguage; readonly includeData?: boolean }): string {
  if (testCase.gherkin === undefined) return "";
  return `${scenarioBlock(testCase, GHERKIN_KEYWORDS[options.language], options.includeData === true).join("\n")}\n`;
}

/** The name of the file for a story: lowercase, accents removed, dashes, never empty. */
export function featureFileName(storyTitle: string): string {
  const slug = storyTitle
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${slug === "" ? "casos" : slug}.feature`;
}
