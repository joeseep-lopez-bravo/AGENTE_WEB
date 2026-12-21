import {
  GHERKIN_KEYWORDS,
  GHERKIN_LIMITS,
  GHERKIN_PARAM_PATTERN,
  GherkinCaseSchema,
  deriveFromGherkin,
  gherkinCheckMessageEs,
  leadingKeyword,
  paramsOf,
  renderScenario,
  type GherkinCase,
  type GherkinCheckCode,
  type TestCase,
} from "@contract";

/**
 * Gherkin cases in the interface (qa-agent-gherkin G-05, G-09, G-13). Pure. A case that has `gherkin` is shown as
 * Given / When / Then, edited through its three lists, and, when it is a Scenario Outline, completed through its Examples
 * table. The table the person fills holds their own test data: it lives in session memory next to the execution test data
 * (`ExamplesStore`), never inside the case, so a typed value cannot reach a saved file, a log or a model by accident.
 */

export type GherkinLanguage = "es" | "en";

export type TestCaseWithGherkin = TestCase & { readonly gherkin: GherkinCase };

export const hasGherkin = <T extends { readonly gherkin?: GherkinCase | undefined }>(testCase: T): testCase is T & { readonly gherkin: GherkinCase } => testCase.gherkin !== undefined;

export const GHERKIN_BLOCK_HEADING = "Gherkin";
export const GHERKIN_COPY_LABEL = "Copiar Gherkin";
export const GHERKIN_MISSING_DATA_TEXT = "falta dato";
export const GHERKIN_CHECKBOX_LABEL = "Escribir los casos en Gherkin";
export const GHERKIN_CHECKBOX_HINT = "Cada caso se escribe como Dado / Cuando / Entonces y los casos con datos como esquema con tabla de ejemplos.";

// ---------------------------------------------------------------------------------------------
// The block
// ---------------------------------------------------------------------------------------------

export type GherkinSection = "given" | "when" | "then";

export interface GherkinLine {
  readonly section: GherkinSection;
  /** The keyword of the line in the language of the story: `Dado`, `Y`, `Cuando`... */
  readonly keyword: string;
  readonly text: string;
}

export interface GherkinBlock {
  /** `Escenario` or `Esquema del escenario`. */
  readonly scenarioKeyword: string;
  readonly examplesKeyword: string;
  readonly lines: readonly GherkinLine[];
}

/** The lines of the case with their keywords: the first of each list takes the keyword, the rest `Y` / `And`. */
export function gherkinBlock(gherkin: GherkinCase, language: GherkinLanguage): GherkinBlock {
  const words = GHERKIN_KEYWORDS[language];
  const lines: GherkinLine[] = [];
  for (const [section, list] of [
    ["given", gherkin.given],
    ["when", gherkin.when],
    ["then", gherkin.then],
  ] as const) {
    list.forEach((text, index) => lines.push({ section, keyword: index === 0 ? words[section] : words.and, text }));
  }
  return {
    scenarioKeyword: gherkin.examples === undefined ? words.scenario : words.outline,
    examplesKeyword: words.examples,
    lines,
  };
}

/** The text "Copiar Gherkin" puts on the clipboard: the case as a scenario, tags and table included, as the screen shows it. */
export function gherkinClipboardText(testCase: TestCaseWithGherkin, language: GherkinLanguage, examples: ExamplesTable | undefined): string {
  return renderScenario(withExamples(testCase, examples), { language, includeData: true });
}

// ---------------------------------------------------------------------------------------------
// The Examples table of the person
// ---------------------------------------------------------------------------------------------

export interface ExamplesTable {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

/** What the person typed, by case id. Session memory only. */
export type ExamplesByCase = Readonly<Record<string, ExamplesTable>>;

export const EXAMPLES_LIMITS = { maxRows: GHERKIN_LIMITS.maxRows, maxColumns: GHERKIN_LIMITS.maxColumns, maxCell: GHERKIN_LIMITS.maxCellLength } as const;

const sameColumns = (left: readonly string[], right: readonly string[]): boolean => left.length === right.length && left.every((name, index) => name === right[index]);

/**
 * The table the screen shows and the execution runs. The one the person edited, when it still has the columns of the case;
 * otherwise the case's own, whose first row is completed with the execution test data of the same name (G-13): a value the
 * person already saved fills the cell that has no value.
 */
export function effectiveExamples(
  testCase: Pick<TestCase, "id" | "gherkin">,
  typed: ExamplesByCase,
  testData: readonly { readonly name: string; readonly value: string }[] = [],
): ExamplesTable | undefined {
  const own = testCase.gherkin?.examples;
  if (own === undefined) return undefined;
  const edited = typed[testCase.id];
  if (edited !== undefined && sameColumns(edited.columns, own.columns)) return edited;
  const byName = new Map(testData.map((entry) => [entry.name, entry.value] as const));
  return {
    columns: own.columns,
    rows: own.rows.map((row, rowIndex) => row.map((cell, index) => (rowIndex === 0 && cell === "" ? (byName.get(own.columns[index] ?? "") ?? "") : cell))),
  };
}

/** The case with the table the person sees in place of its own, for a run or an export that includes the data. */
export function withExamples(testCase: TestCase, table: ExamplesTable | undefined): TestCase {
  if (testCase.gherkin?.examples === undefined || table === undefined) return testCase;
  const examples = { columns: [...table.columns], rows: table.rows.map((row) => [...row]) };
  // The lines of test data that came from the first row follow the table: the old ones go, the new ones come.
  const testData = [...testCase.testData.filter((line) => !derivedLines(testCase.gherkin).includes(line)), ...derivedLines({ ...testCase.gherkin, examples })];
  return { ...testCase, testData, gherkin: { ...testCase.gherkin, examples } };
}

/** The test data lines `deriveFromGherkin` writes from the first row of the table (`name: value`), for the cells that have a value. */
function derivedLines(gherkin: GherkinCase | undefined): string[] {
  return gherkin === undefined ? [] : deriveFromGherkin(gherkin).testData;
}

/** The case with every cell of its table emptied: the header and the rows stay (G-15), and so do no values in its test data lines. */
export function withoutExampleData(testCase: TestCase): TestCase {
  const examples = testCase.gherkin?.examples;
  if (testCase.gherkin === undefined || examples === undefined) return testCase;
  const own = derivedLines(testCase.gherkin);
  return {
    ...testCase,
    testData: testCase.testData.filter((line) => !own.includes(line)),
    gherkin: { ...testCase.gherkin, examples: { columns: examples.columns, rows: examples.rows.map((row) => row.map(() => "")) } },
  };
}

/** The columns that have an empty cell in some row: those the person still has to complete. */
export function columnsWithMissingData(table: ExamplesTable | undefined): string[] {
  if (table === undefined) return [];
  return table.columns.filter((_, index) => table.rows.some((row) => (row[index] ?? "").trim() === ""));
}

export const isMissingCell = (cell: string): boolean => cell.trim() === "";

export function setExampleCell(table: ExamplesTable, row: number, column: number, value: string): ExamplesTable {
  return { columns: table.columns, rows: table.rows.map((cells, index) => (index === row ? cells.map((cell, position) => (position === column ? value : cell)) : cells)) };
}

export function addExampleRow(table: ExamplesTable): ExamplesTable {
  if (table.rows.length >= EXAMPLES_LIMITS.maxRows) return table;
  return { columns: table.columns, rows: [...table.rows, table.columns.map(() => "")] };
}

/** A table keeps at least one row: the case is an outline only while it has rows to run. */
export function removeExampleRow(table: ExamplesTable, row: number): ExamplesTable {
  if (table.rows.length <= 1) return table;
  return { columns: table.columns, rows: table.rows.filter((_, index) => index !== row) };
}

/** The same table under other columns: a column that keeps its name keeps its cells, a new one starts empty. */
export function remapExamples(table: ExamplesTable, columns: readonly string[]): ExamplesTable {
  const rows = (table.rows.length === 0 ? [table.columns.map(() => "")] : table.rows).map((row) =>
    columns.map((name) => {
      const index = table.columns.indexOf(name);
      return index === -1 ? "" : (row[index] ?? "");
    }),
  );
  return { columns: [...columns], rows };
}

// ---------------------------------------------------------------------------------------------
// Editing the lists (G-09)
// ---------------------------------------------------------------------------------------------

export interface GherkinLists {
  readonly given: string;
  readonly when: string;
  readonly then: string;
}

export const toStepLines = (items: readonly string[]): string => items.join("\n");

const fromStepLines = (text: string): string[] =>
  text
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line !== "");

export const GHERKIN_BAD_PARAM_MESSAGE = "Los parámetros se escriben <nombre> con minúsculas, números y guion bajo, empezando por una letra (por ejemplo <usuario>).";
export const GHERKIN_TOO_MANY_COLUMNS_MESSAGE = `Un esquema admite como máximo ${GHERKIN_LIMITS.maxColumns} parámetros distintos.`;
export const GHERKIN_TOO_LONG_MESSAGE = `Cada lista admite como máximo ${GHERKIN_LIMITS.maxSteps} pasos de ${GHERKIN_LIMITS.maxStepLength} caracteres.`;

export type GherkinEditResult =
  | { readonly ok: true; readonly gherkin: GherkinCase; readonly derived: ReturnType<typeof deriveFromGherkin> }
  | { readonly ok: false; readonly message: string };

const EDIT_MESSAGES_ES: Readonly<Partial<Record<GherkinCheckCode, string>>> = {
  gherkin_missing_when: "Escriba al menos un paso Cuando: lo que hace la persona.",
  gherkin_missing_then: "Escriba al menos un paso Entonces: un resultado que se pueda observar.",
  gherkin_step_starts_with_keyword: "Un paso no empieza con una palabra clave (Dado, Cuando, Entonces, Y): el programa la agrega. Escriba solo el texto del paso.",
  gherkin_duplicate_step: "Hay un paso repetido uno detrás de otro. Quite el repetido.",
};

const failure = (code: GherkinCheckCode): GherkinEditResult => ({
  ok: false,
  message: EDIT_MESSAGES_ES[code] ?? gherkinCheckMessageEs(code) ?? "El Gherkin no cumple una regla de escritura.",
});

/**
 * The Gherkin a person wrote in the three text boxes (one step per line), checked with the same rules as the agent's
 * (a When and a Then, no step that starts with a keyword, no repeated step) and with Spanish messages. The columns of the
 * table follow the `<parameters>` of the steps; the cells of the case's own table that keep their column are kept.
 */
export function parseGherkinLists(lists: GherkinLists, previous: GherkinExamplesInput): GherkinEditResult {
  const given = fromStepLines(lists.given);
  const when = fromStepLines(lists.when);
  const then = fromStepLines(lists.then);
  if (when.length === 0) return failure("gherkin_missing_when");
  if (then.length === 0) return failure("gherkin_missing_then");
  const all = [...given, ...when, ...then];
  if (all.some((step) => leadingKeyword(step) !== undefined)) return failure("gherkin_step_starts_with_keyword");
  if (all.some((step, index) => index > 0 && step.toLowerCase() === all[index - 1]!.toLowerCase())) return failure("gherkin_duplicate_step");
  if ([given, when, then].some((list) => list.length > GHERKIN_LIMITS.maxSteps) || all.some((step) => step.length > GHERKIN_LIMITS.maxStepLength)) {
    return { ok: false, message: GHERKIN_TOO_LONG_MESSAGE };
  }
  const columns = [...new Set(all.flatMap(paramsOf))];
  if (columns.some((name) => !GHERKIN_PARAM_PATTERN.test(name))) return { ok: false, message: GHERKIN_BAD_PARAM_MESSAGE };
  if (columns.length > GHERKIN_LIMITS.maxColumns) return { ok: false, message: GHERKIN_TOO_MANY_COLUMNS_MESSAGE };
  const examples = columns.length === 0 ? undefined : remapExamples(previous ?? { columns: [], rows: [] }, columns);
  const candidate = { given, when, then, ...(examples === undefined ? {} : { examples: { columns: examples.columns, rows: examples.rows.map((row) => [...row]) } }) };
  const checked = GherkinCaseSchema.safeParse(candidate);
  if (!checked.success) return { ok: false, message: "El Gherkin no cumple el formato esperado." };
  return { ok: true, gherkin: checked.data, derived: deriveFromGherkin(checked.data) };
}

type GherkinExamplesInput = ExamplesTable | undefined;

/** The patch an edit of the lists makes on a case: the Gherkin and the fields derived from it, which are read-only in the form. */
export function gherkinPatch(result: Extract<GherkinEditResult, { ok: true }>): {
  readonly gherkin: GherkinCase;
  readonly preconditions: string[];
  readonly steps: string[];
  readonly expectedResult: string;
  readonly testData: string[];
} {
  return { gherkin: result.gherkin, preconditions: result.derived.preconditions, steps: result.derived.steps, expectedResult: result.derived.expectedResult, testData: result.derived.testData };
}

/** The case, the table the person sees for its edit and how many times it will run. */
export function runsOf(testCase: Pick<TestCase, "gherkin">, table: ExamplesTable | undefined): number {
  return testCase.gherkin?.examples === undefined || table === undefined ? 1 : Math.max(1, table.rows.length);
}

/** «3 ejemplos» or «3 ejemplos (falta dato: clave)»: what the run dialog says next to an outline (G-14). */
export function examplesLabel(
  testCase: Pick<TestCase, "id" | "gherkin">,
  typed: ExamplesByCase,
  testData: readonly { readonly name: string; readonly value: string }[] = [],
): string {
  const table = effectiveExamples(testCase, typed, testData);
  if (table === undefined) return "";
  const missing = columnsWithMissingData(table);
  const rows = `${table.rows.length} ${table.rows.length === 1 ? "ejemplo" : "ejemplos"}`;
  return missing.length === 0 ? rows : `${rows} (${GHERKIN_MISSING_DATA_TEXT}: ${missing.join(", ")}; esas filas no se ejecutan)`;
}

/** Runs of a set of cases: one per case, and one per row of the table of each Scenario Outline (G-14). */
export function executionsOfCases(
  cases: readonly Pick<TestCase, "id" | "gherkin">[],
  typed: ExamplesByCase,
  testData: readonly { readonly name: string; readonly value: string }[] = [],
): number {
  return cases.reduce((total, testCase) => total + runsOf(testCase, effectiveExamples(testCase, typed, testData)), 0);
}

/** The Gherkin of a case as a report tells it: the lines with their keywords and the names of the table columns. Never a cell value. */
export interface ReportGherkin {
  readonly scenarioKeyword: string;
  readonly lines: readonly { readonly keyword: string; readonly text: string }[];
  readonly columns: readonly string[];
}

export function reportGherkinOf(testCase: Pick<TestCase, "gherkin">, language: GherkinLanguage): ReportGherkin | undefined {
  if (testCase.gherkin === undefined) return undefined;
  const block = gherkinBlock(testCase.gherkin, language);
  return {
    scenarioKeyword: block.scenarioKeyword,
    lines: block.lines.map(({ keyword, text }) => ({ keyword, text })),
    columns: testCase.gherkin.examples?.columns ?? [],
  };
}

/** The Gherkin of the cases of a run by case id, for its reports. Cases without Gherkin are not in it. */
export function reportGherkinMap(cases: readonly Pick<TestCase, "id" | "gherkin">[], language: GherkinLanguage): Readonly<Record<string, ReportGherkin>> {
  return Object.fromEntries(cases.flatMap((testCase) => {
    const found = reportGherkinOf(testCase, language);
    return found === undefined ? [] : [[testCase.id, found] as const];
  }));
}

// ---------------------------------------------------------------------------------------------
// Reading a scenario back (G-10)
// ---------------------------------------------------------------------------------------------

/** The cells of a table line as `renderScenario` wrote them: `\|`, `\n` and `\\` undone. `null` when the line is not a table row. */
function tableCells(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|") || trimmed.length < 2) return null;
  const inner = trimmed.slice(1, -1);
  const cells: string[] = [];
  let current = "";
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index]!;
    if (char === "\\" && index + 1 < inner.length) {
      const next = inner[index + 1]!;
      current += next === "n" ? "\n" : next;
      index += 1;
    } else if (char === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current.trim());
  return cells;
}

/**
 * Reads the scenario `renderScenario` writes (the fenced block of the Markdown export) back into the lists and the table.
 * Keywords of both languages are understood, tags and the scenario line are skipped, and anything that is not a step or a
 * table row is ignored. `null` when what is left is not a valid Gherkin case. Pure and linear: the text is untrusted.
 */
export function parseScenarioLines(lines: readonly string[]): GherkinCase | null {
  const words = [GHERKIN_KEYWORDS.es, GHERKIN_KEYWORDS.en];
  const stepWords: Array<{ readonly word: string; readonly section: GherkinSection | "and" }> = words.flatMap((entry) => [
    { word: entry.given, section: "given" as const },
    { word: entry.when, section: "when" as const },
    { word: entry.then, section: "then" as const },
    { word: entry.and, section: "and" as const },
  ]);
  const examplesWords = new Set(words.map((entry) => `${entry.examples}:`));
  const lists: Record<GherkinSection, string[]> = { given: [], when: [], then: [] };
  let section: GherkinSection | null = null;
  let inTable = false;
  const table: string[][] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (line === "" || line.startsWith("@") || line.startsWith("#")) continue;
    if (examplesWords.has(line)) {
      inTable = true;
      continue;
    }
    if (inTable) {
      const cells = tableCells(line);
      if (cells !== null && table.length < GHERKIN_LIMITS.maxRows + 1) table.push(cells);
      continue;
    }
    const step = stepWords.find(({ word }) => line.startsWith(`${word} `));
    if (step === undefined) continue;
    const text = line.slice(step.word.length + 1).trim();
    if (step.section === "and") {
      if (section !== null && text !== "") lists[section].push(text);
    } else if (text !== "") {
      section = step.section;
      lists[section].push(text);
    }
  }
  const header = table[0];
  const candidate = {
    given: lists.given,
    when: lists.when,
    then: lists.then,
    ...(header === undefined ? {} : { examples: { columns: header, rows: table.slice(1).length === 0 ? [header.map(() => "")] : table.slice(1) } }),
  };
  const parsed = GherkinCaseSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}
