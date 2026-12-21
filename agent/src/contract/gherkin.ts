import { z } from "zod";

/**
 * Gherkin cases (qa-agent-gherkin, G-01 to G-15). When the cases are written in Gherkin the lists below are the single
 * source of truth: `preconditions`, `steps`, `expectedResult` and `testData` of the test case are DERIVED from them by
 * `deriveFromGherkin`, so every validator, view, export and the web execution keep working on the usual fields.
 * This file uses no Node API, so the web reads it through the `@contract` alias and shares these helpers instead of
 * copying them.
 *
 * Data reference (the choice that makes the web execution simple): a step that needs data names it `<name>` (lowercase
 * snake_case, the Gherkin way). The derived fields write the same reference as `{{name}}`, the convention the executor
 * already uses for the execution test data. The values never travel in the case text: they come from the Examples table,
 * which the runner turns into the `testData` of one run per row.
 */

/** Bounds of the Gherkin lists. They keep a case readable and the response inside the model's output limit. */
export const GHERKIN_LIMITS = {
  /** Steps in each of `given`, `when` and `then`. */
  maxSteps: 12,
  maxStepLength: 300,
  /** Columns of the Examples table: the parameters of the outline. */
  maxColumns: 8,
  /** Rows of the Examples table. */
  maxRows: 10,
  /** The same ceiling as one execution test-data value in the web. */
  maxCellLength: 200,
  maxColumnLength: 32,
} as const;

/** A parameter or column name: lowercase snake_case, the same shape as the execution test-data names of the app. */
export const GHERKIN_PARAM_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
export const GherkinParamNameSchema = z.string().regex(GHERKIN_PARAM_PATTERN);

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;
const stepText = z
  .string()
  .trim()
  .min(1)
  .max(GHERKIN_LIMITS.maxStepLength)
  .refine((value) => !CONTROL_CHARACTERS.test(value), "A step is one line without control characters.");
const cellText = z
  .string()
  .max(GHERKIN_LIMITS.maxCellLength)
  .refine((value) => !CONTROL_CHARACTERS.test(value), "A cell is one line without control characters.");

/** The Examples table of a Scenario Outline: a header of parameter names and one or more rows with one cell per column. An empty cell is a datum that is still missing. */
export const GherkinExamplesSchema = z
  .strictObject({
    columns: z.array(GherkinParamNameSchema).min(1).max(GHERKIN_LIMITS.maxColumns),
    rows: z.array(z.array(cellText).max(GHERKIN_LIMITS.maxColumns)).min(1).max(GHERKIN_LIMITS.maxRows),
  })
  .superRefine((examples, ctx) => {
    if (new Set(examples.columns).size !== examples.columns.length) {
      ctx.addIssue({ code: "custom", path: ["columns"], message: "Column names must be unique." });
    }
    examples.rows.forEach((row, index) => {
      if (row.length !== examples.columns.length) {
        ctx.addIssue({ code: "custom", path: ["rows", index], message: "Every row needs exactly one cell per column." });
      }
    });
  });

/** The Gherkin of one test case. No keywords: the renderer adds them by language (the first step of a list takes the keyword, the next ones take "And"). */
export const GherkinCaseSchema = z.strictObject({
  given: z.array(stepText).max(GHERKIN_LIMITS.maxSteps),
  when: z.array(stepText).min(1).max(GHERKIN_LIMITS.maxSteps),
  then: z.array(stepText).min(1).max(GHERKIN_LIMITS.maxSteps),
  examples: GherkinExamplesSchema.optional(),
});

export type GherkinExamples = z.infer<typeof GherkinExamplesSchema>;
export type GherkinCase = z.infer<typeof GherkinCaseSchema>;

// ---------------------------------------------------------------------------------------------
// Keywords
// ---------------------------------------------------------------------------------------------

export type GherkinLanguage = "es" | "en";

export interface GherkinKeywords {
  readonly feature: string;
  readonly scenario: string;
  readonly outline: string;
  readonly examples: string;
  readonly given: string;
  readonly when: string;
  readonly then: string;
  readonly and: string;
}

/** The keywords the renderer writes, by story language. They are the official ones of the Gherkin dictionary (`# language: es`). */
export const GHERKIN_KEYWORDS: Readonly<Record<GherkinLanguage, GherkinKeywords>> = {
  es: { feature: "Característica", scenario: "Escenario", outline: "Esquema del escenario", examples: "Ejemplos", given: "Dado", when: "Cuando", then: "Entonces", and: "Y" },
  en: { feature: "Feature", scenario: "Scenario", outline: "Scenario Outline", examples: "Examples", given: "Given", when: "When", then: "Then", and: "And" },
};

/** Words that open a step in either language. A step text never starts with one: the program writes the keyword. */
const STEP_KEYWORDS: ReadonlySet<string> = new Set([
  "given", "when", "then", "and", "but",
  "dado", "dada", "dados", "dadas", "cuando", "entonces", "y", "e", "pero",
]);

const stripAccents = (value: string): string => value.normalize("NFD").replace(/\p{M}/gu, "");

/** The Gherkin keyword a step text starts with (Spanish or English, any case and accents), or undefined. A leading `*` counts as one. */
export function leadingKeyword(text: string): string | undefined {
  const trimmed = text.trim();
  if (trimmed.startsWith("*")) return "*";
  const first = /^[\p{L}]+/u.exec(trimmed)?.[0];
  if (first === undefined) return undefined;
  // "y" and "e" are real words only as a whole word at the start: "Yes", "Email" are not keywords.
  const word = stripAccents(first).toLowerCase();
  const next = trimmed.charAt(first.length);
  const isWholeWord = next === "" || /[\s,:;]/.test(next);
  return isWholeWord && STEP_KEYWORDS.has(word) ? first : undefined;
}

// ---------------------------------------------------------------------------------------------
// Parameters and the derived fields
// ---------------------------------------------------------------------------------------------

/** `<name>`: a parameter in a step. No space inside, so "x < 5 and y > 3" is not one. */
const PARAM = /<([^<>\s]{1,40})>/g;

/** The parameter names a step text uses, in order of appearance, without repeats. */
export function paramsOf(text: string): string[] {
  return [...new Set([...text.matchAll(PARAM)].map((match) => match[1] ?? ""))];
}

/** `<name>` -> `{{name}}`: the way the executor names a datum (only a valid name is turned; anything else stays as written). */
export function toRunPlaceholders(text: string): string {
  return text.replace(PARAM, (whole, name: string) => (GHERKIN_PARAM_PATTERN.test(name) ? `{{${name}}}` : whole));
}

/** `{{name}}` -> `<name>`: the reverse, for a case that already uses the executor's convention. */
export function fromRunPlaceholders(text: string): string {
  return text.replace(/\{\{([a-z][a-z0-9_]{0,31})\}\}/g, "<$1>");
}

const endsSentence = (text: string): boolean => /[.!?…]$/.test(text);

/** The `then` lines as one expected result: each one is a sentence, joined by a space. */
export function joinThen(then: readonly string[]): string {
  return then.map((line) => line.trim()).filter((line) => line !== "").map((line) => (endsSentence(line) ? line : `${line}.`)).join(" ");
}

export interface DerivedCaseFields {
  readonly preconditions: string[];
  readonly steps: string[];
  readonly expectedResult: string;
  readonly testData: string[];
}

/**
 * The usual fields of a test case, derived from its Gherkin (G-02): `given` -> preconditions, `when` -> steps,
 * `then` joined -> expectedResult. In an outline every `<name>` becomes `{{name}}` and the filled cells of the first row
 * become `testData` lines (`name: value`). A plain scenario has no test data lines.
 */
export function deriveFromGherkin(gherkin: GherkinCase): DerivedCaseFields {
  const withData = gherkin.examples !== undefined;
  const map = (line: string): string => (withData ? toRunPlaceholders(line) : line);
  const first = gherkin.examples?.rows[0] ?? [];
  const testData = (gherkin.examples?.columns ?? []).flatMap((name, index): string[] => {
    const cell = first[index] ?? "";
    return cell === "" ? [] : [`${name}: ${cell}`];
  });
  return { preconditions: gherkin.given.map(map), steps: gherkin.when.map(map), expectedResult: map(joinThen(gherkin.then)), testData };
}

/** True when the case is a Scenario Outline: it has an Examples table. */
export const isOutline = (gherkin: Pick<GherkinCase, "examples">): boolean => gherkin.examples !== undefined;

/**
 * The rows of an outline as `name -> cell`, in order, for the web execution (G-14). A case without an Examples table (or
 * without Gherkin) has none: it runs once. A cell may be empty: that row is not run.
 */
export function exampleRows(gherkin: Pick<GherkinCase, "examples"> | undefined): Array<Record<string, string>> {
  const examples = gherkin?.examples;
  if (examples === undefined) return [];
  return examples.rows.map((row) => Object.fromEntries(examples.columns.map((name, index) => [name, row[index] ?? ""])));
}

/** How many times a case runs: once per row of an outline, otherwise once. */
export const executionsOf = (testCase: { readonly gherkin?: Pick<GherkinCase, "examples"> | undefined }): number => Math.max(1, exampleRows(testCase.gherkin).length);

// ---------------------------------------------------------------------------------------------
// Validator codes
// ---------------------------------------------------------------------------------------------

export const GHERKIN_CHECK_CODES = [
  "gherkin_missing",
  "gherkin_missing_when",
  "gherkin_missing_then",
  "gherkin_step_starts_with_keyword",
  "gherkin_then_restates_action",
  "gherkin_duplicate_step",
  "gherkin_param_without_column",
  "gherkin_column_unused",
  "gherkin_row_width",
  "gherkin_limits",
] as const;

export type GherkinCheckCode = (typeof GHERKIN_CHECK_CODES)[number];

/** The sentence the app shows for each failed Gherkin check (usted, no emoji). An unknown code gets the generic one. */
export const GHERKIN_CHECK_MESSAGES_ES: Readonly<Record<GherkinCheckCode, string>> = {
  gherkin_missing: "Hay casos escritos sin el bloque Gherkin que se pidió.",
  gherkin_missing_when: "Hay casos de Gherkin sin ningún paso Cuando (la acción de la persona).",
  gherkin_missing_then: "Hay casos de Gherkin sin ningún paso Entonces (el resultado observable).",
  gherkin_step_starts_with_keyword: "Hay pasos de Gherkin que empiezan con una palabra clave (Dado, Cuando, Entonces, Y): la palabra clave la agrega el programa.",
  gherkin_then_restates_action: "Hay pasos Entonces que repiten una acción en lugar de describir un resultado observable.",
  gherkin_duplicate_step: "Hay pasos de Gherkin repetidos uno detrás de otro.",
  gherkin_param_without_column: "Hay parámetros <nombre> en los pasos que no tienen una columna en la tabla de ejemplos.",
  gherkin_column_unused: "Hay columnas de la tabla de ejemplos que ningún paso usa.",
  gherkin_row_width: "Hay filas de la tabla de ejemplos con más o menos celdas que columnas.",
  gherkin_limits: "Hay casos de Gherkin que superan los límites de pasos, columnas, filas o largo de texto.",
};

export const GHERKIN_CHECK_FALLBACK_ES = "Hay casos de Gherkin que no cumplen una regla de escritura.";

export const isGherkinCheckCode = (code: string): code is GherkinCheckCode => (GHERKIN_CHECK_CODES as readonly string[]).includes(code);

/** The sentence of any failed check code of the Gherkin family, or `undefined` for a code of another family. */
export const gherkinCheckMessageEs = (code: string): string | undefined =>
  isGherkinCheckCode(code) ? GHERKIN_CHECK_MESSAGES_ES[code] : code.startsWith("gherkin_") ? GHERKIN_CHECK_FALLBACK_ES : undefined;
