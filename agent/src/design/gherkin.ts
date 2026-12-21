import {
  GHERKIN_LIMITS,
  GHERKIN_PARAM_PATTERN,
  GherkinCaseSchema,
  deriveFromGherkin,
  fromRunPlaceholders,
  joinThen,
  leadingKeyword,
  linkGherkinData,
  slugTestDataName,
  type GherkinCase,
  type GherkinCheckCode,
  type ReviewRequest,
} from "../contract/index.js";
import type { FailedCheck } from "./validators.js";

/**
 * The Gherkin of a test case, as the model writes it, made safe by code and checked by pure validators (G-02, G-04, G-11,
 * G-12). The model's reply is data: this module cleans it, fixes what needs no model (whitespace, `{{x}}` written as `<x>`,
 * names in lowercase snake_case, the order of the columns, a cell the story does not state), derives the usual fields of
 * the case from it, and reports the rest as structured issues for the ONE targeted repair of the design stage.
 */

export type GherkinLanguage = ReviewRequest["language"];
type RawCase = Record<string, unknown>;

export interface GherkinIssue {
  readonly code: GherkinCheckCode;
  /** The coverage item of the case (or its id, or its position) the issue is about. */
  readonly item: string;
  /** What exactly, short: a step quoted, the names, the numbers. Shown to the model in the repair. */
  readonly detail: string;
}

export interface GherkinContext {
  /** The text a cell may be quoted from: the story, the criteria, the context and the human answers. */
  readonly corpus: string;
  readonly language: GherkinLanguage;
}

export interface PreparedGherkin {
  /** Schema-valid, or absent when the lists cannot make one (no When or no Then, or no gherkin at all). */
  readonly gherkin: GherkinCase | undefined;
  readonly issues: GherkinIssue[];
  /** Cells the code emptied because the input does not state them (not an issue: the person completes them). */
  readonly emptiedCells: number;
  /** The columns that still have an empty cell in some row. */
  readonly missingData: string[];
  /** The usual fields of the case, derived from the Gherkin (or kept from the model's own when there is none). */
  readonly fields: { preconditions: string[]; steps: string[]; expectedResult: string | null; testData: string[]; missingInformation: string[] };
}

// ---------------------------------------------------------------------------------------------
// The text a cell may be quoted from
// ---------------------------------------------------------------------------------------------

const collapse = (value: string): string => value.normalize("NFC").replace(/\s+/g, " ").trim();

/** Story, criteria, context and the answers a person gave: the only places a model-written cell may come from. Never the execution test data. */
export function gherkinCorpus(request: ReviewRequest): string {
  const answers = (request.casesInput?.questions ?? []).flatMap((question) => (question.answer === undefined ? [] : [question.answer]));
  return collapse([request.story, ...request.acceptanceCriteria.map((criterion) => criterion.text), request.context ?? "", ...answers].join(" \n "));
}

const WORD = /[\p{L}\p{N}_]/u;

/**
 * True when `cell` is written in `corpus` exactly (case and accents included), as a whole token: "17" is in "17 years" and
 * not in "2017". A cell that starts or ends with a symbol is looked for as plain text.
 */
export function isVerbatim(cell: string, corpus: string): boolean {
  const wanted = collapse(cell);
  if (wanted === "") return false;
  const startsWithWord = WORD.test(wanted.charAt(0));
  const endsWithWord = WORD.test(wanted.charAt(wanted.length - 1));
  for (let at = corpus.indexOf(wanted); at !== -1; at = corpus.indexOf(wanted, at + 1)) {
    const before = at === 0 ? "" : corpus.charAt(at - 1);
    const after = corpus.charAt(at + wanted.length);
    if (startsWithWord && before !== "" && WORD.test(before)) continue;
    if (endsWithWord && after !== "" && WORD.test(after)) continue;
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// Cleaning
// ---------------------------------------------------------------------------------------------

const stripAccents = (value: string): string => value.normalize("NFD").replace(/\p{M}/gu, "");

/**
 * `Nombre de usuario` or `UserName` -> `nombre_de_usuario`, `username`: the shape of a parameter. It is the very name the
 * test-data panel gives a label (`slugTestDataName`, shared through the contract), so a column and its datum are called alike.
 * `""` when nothing usable is left.
 */
export function canonicalName(value: string): string {
  return slugTestDataName(value) ?? "";
}

const PARAM = /<([^<>\s]{1,40})>/g;
const paramsIn = (text: string): string[] => [...text.matchAll(PARAM)].map((match) => match[1] ?? "");

/** A step as one clean line, with `{{x}}` written as `<x>` and every `<Name>` in its canonical form. */
function cleanStep(value: unknown): string {
  const text = typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
  return fromRunPlaceholders(collapse(text)).replace(PARAM, (whole, name: string) => {
    const canonical = canonicalName(name);
    return GHERKIN_PARAM_PATTERN.test(canonical) ? `<${canonical}>` : whole;
  });
}

const stringList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const quote = (text: string): string => `"${text.length > 70 ? `${text.slice(0, 70)}...` : text}"`;

// ---------------------------------------------------------------------------------------------
// The checks on the steps
// ---------------------------------------------------------------------------------------------

const normalizeForCompare = (value: string): string => stripAccents(value).toLowerCase().replace(/[^\p{L}\p{N}<>_ ]+/gu, " ").replace(/\s+/g, " ").trim();

/** A Then that performs an action (the user clicks, types, opens...) in either language. */
const ACTION_THEN =
  /^(?:(?:el|la|the)\s+)?(?:(?:usuario|usuaria|cliente|user|customer)\s+)?(?:hace clic|hace click|pulsa|presiona|ingresa|introduce|escribe|selecciona|envia|abre|navega|clicks?|presses|taps|enters|types|selects|submits|opens|navigates)\b/;

const tokens = (value: string): Set<string> => new Set(normalizeForCompare(value).split(" ").filter((word) => word.length > 2));

/** Share of the words of `a` that `b` also has. */
function overlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / a.size;
}

/** The Then lines that restate a When (the same words) or are an action themselves. */
function thenRestatesAction(then: readonly string[], when: readonly string[]): string[] {
  const whenTokens = when.map(tokens);
  return then.filter((line) => {
    const normalized = normalizeForCompare(line);
    if (ACTION_THEN.test(normalized)) return true;
    const mine = tokens(line);
    return mine.size >= 2 && whenTokens.some((other) => overlap(mine, other) >= 0.8 && overlap(other, mine) >= 0.8);
  });
}

// ---------------------------------------------------------------------------------------------
// The one function the pipeline calls per case
// ---------------------------------------------------------------------------------------------

const missingDataNote = (language: GherkinLanguage, columns: readonly string[]): string =>
  language === "es" ? `Faltan datos en la tabla de ejemplos: ${columns.join(", ")}.` : `Data is missing in the examples table: ${columns.join(", ")}.`;
const unverifiedValueNote = (language: GherkinLanguage, values: readonly string[]): string => {
  const quoted = values.map((value) => `"${value}"`).join(", ");
  return language === "es"
    ? `Un paso usa un valor que la historia no indica: ${quoted}. Conviene escribirlo como dato en la tabla de ejemplos.`
    : `A step uses a value the story does not state: ${quoted}. It belongs in the examples table as data.`;
};
const noThenNote = (language: GherkinLanguage): string => (language === "es" ? "El Gherkin no tiene ningún paso Entonces." : "The Gherkin has no Then step.");

/**
 * Prepares the Gherkin of one raw case. Never throws. `key` names the case in the issues (its coverage item id).
 */
export function prepareGherkinCase(raw: RawCase, key: string, context: GherkinContext): PreparedGherkin {
  const issues: GherkinIssue[] = [];
  const issue = (code: GherkinCheckCode, detail: string) => issues.push({ code, item: key, detail });
  const title = typeof raw["title"] === "string" ? raw["title"] : key;
  const ownMissing = stringList(raw["missingInformation"]).filter((line): line is string => typeof line === "string" && line.trim() !== "");

  const fallbackFields = (given: string[], when: string[], then: string[]): PreparedGherkin["fields"] => {
    const own = (name: string) => stringList(raw[name]).filter((line): line is string => typeof line === "string" && line.trim() !== "");
    const expected = typeof raw["expectedResult"] === "string" && raw["expectedResult"].trim() !== "" ? raw["expectedResult"] : then.length > 0 ? joinThen(then) : null;
    const missingInformation = expected === null ? [...ownMissing, noThenNote(context.language)] : ownMissing;
    return {
      preconditions: given.length > 0 ? given : own("preconditions"),
      steps: when.length > 0 ? when : own("steps").length > 0 ? own("steps") : [title],
      expectedResult: expected,
      testData: own("testData"),
      missingInformation,
    };
  };

  const rawGherkin = raw["gherkin"];
  if (typeof rawGherkin !== "object" || rawGherkin === null || Array.isArray(rawGherkin)) {
    issue("gherkin_missing", "the case has no gherkin object");
    return { gherkin: undefined, issues, emptiedCells: 0, missingData: [], fields: fallbackFields([], [], []) };
  }
  const source = rawGherkin as Record<string, unknown>;

  // 1. The three lists: clean, no empty step, within the limits.
  let overLimit = false;
  const list = (name: "given" | "when" | "then"): string[] => {
    const cleaned = stringList(source[name]).map(cleanStep).filter((line) => line !== "");
    if (cleaned.length > GHERKIN_LIMITS.maxSteps) overLimit = true;
    return cleaned.slice(0, GHERKIN_LIMITS.maxSteps).map((line) => {
      if (line.length > GHERKIN_LIMITS.maxStepLength) overLimit = true;
      return line.slice(0, GHERKIN_LIMITS.maxStepLength);
    });
  };
  const then = list("then");

  // The data by name: a value a step types and the input states becomes a parameter with its column and first row.
  const rawExamples = typeof source["examples"] === "object" && source["examples"] !== null && !Array.isArray(source["examples"]) ? (source["examples"] as Record<string, unknown>) : undefined;
  const cellText = (cell: unknown): string => collapse(typeof cell === "string" ? cell : typeof cell === "number" ? String(cell) : "");
  const linked = linkGherkinData(
    {
      given: list("given"),
      when: list("when"),
      then,
      columns: stringList(rawExamples?.["columns"]).map((column) => (typeof column === "string" ? column : "")),
      rows: stringList(rawExamples?.["rows"]).map((row) => (Array.isArray(row) ? row.map(cellText) : [])),
    },
    { corpus: context.corpus },
  );
  const given = linked.given;
  const when = linked.when;
  const unverifiedNote = linked.unverified.length > 0 ? [unverifiedValueNote(context.language, linked.unverified)] : [];
  if (when.length === 0) issue("gherkin_missing_when", "the case has no when step");
  if (then.length === 0) issue("gherkin_missing_then", "the case has no then step");

  // 2. Steps: no keyword at the start, no repeated step, no Then that is an action.
  for (const step of [...given, ...when, ...then]) {
    const keyword = leadingKeyword(step);
    if (keyword !== undefined) issue("gherkin_step_starts_with_keyword", `${quote(step)} starts with "${keyword}"`);
  }
  const flat = [...given, ...when, ...then].map(normalizeForCompare);
  flat.forEach((step, index) => {
    if (index > 0 && step !== "" && step === flat[index - 1]) issue("gherkin_duplicate_step", `${quote([...given, ...when, ...then][index] ?? "")} is repeated`);
  });
  for (const line of thenRestatesAction(then, when)) issue("gherkin_then_restates_action", `${quote(line)} is an action, not an outcome`);

  // 3. The Examples table.
  const used = [...new Set([...given, ...when, ...then].flatMap(paramsIn))];
  const rawColumns: unknown[] = linked.columns;
  const rawRows: unknown[] = linked.rows;

  const kept: Array<{ name: string; index: number }> = [];
  rawColumns.forEach((column, index) => {
    const name = canonicalName(typeof column === "string" ? column : "");
    if (!GHERKIN_PARAM_PATTERN.test(name)) {
      issue("gherkin_column_unused", `the column ${quote(typeof column === "string" ? column : "")} is not a lowercase snake_case name`);
      return;
    }
    if (kept.some((existing) => existing.name === name)) return;
    if (kept.length >= GHERKIN_LIMITS.maxColumns) {
      overLimit = true;
      return;
    }
    kept.push({ name, index });
  });

  let examples: GherkinCase["examples"];
  let emptiedCells = 0;
  const missingData: string[] = [];
  if (kept.length > 0) {
    for (const name of used) if (!kept.some((column) => column.name === name)) issue("gherkin_param_without_column", `<${name}> has no column`);
    for (const column of kept) if (!used.includes(column.name)) issue("gherkin_column_unused", `the column "${column.name}" is not used by any step`);
    // The canonical order: the columns in the order the steps use them, the unused ones after, in the order written.
    const ordered = [...kept.filter((column) => used.includes(column.name)).sort((a, b) => used.indexOf(a.name) - used.indexOf(b.name)), ...kept.filter((column) => !used.includes(column.name))];
    if (rawRows.length > GHERKIN_LIMITS.maxRows) overLimit = true;
    const rows = rawRows.slice(0, GHERKIN_LIMITS.maxRows).map((row) => {
      const cells = Array.isArray(row) ? row : [];
      if (cells.length !== rawColumns.length) issue("gherkin_row_width", `a row has ${cells.length} cells for ${rawColumns.length} columns`);
      return ordered.map((column) => {
        const cell = collapse(typeof cells[column.index] === "string" ? (cells[column.index] as string) : typeof cells[column.index] === "number" ? String(cells[column.index]) : "");
        if (cell === "") return "";
        // The data rule: a cell survives only if the input states it. Anything else is left for the person to fill in.
        if (cell.length > GHERKIN_LIMITS.maxCellLength || !isVerbatim(cell, context.corpus)) {
          emptiedCells += 1;
          return "";
        }
        return cell;
      });
    });
    if (rows.length === 0) rows.push(ordered.map(() => ""));
    examples = { columns: ordered.map((column) => column.name), rows };
    ordered.forEach((column, position) => {
      if (rows.some((row) => row[position] === "")) missingData.push(column.name);
    });
  } else {
    for (const name of used) issue("gherkin_param_without_column", `<${name}> has no column: add an "examples" table or remove the parameter`);
  }
  if (overLimit) issue("gherkin_limits", `at most ${GHERKIN_LIMITS.maxSteps} steps per list, ${GHERKIN_LIMITS.maxStepLength} characters per step, ${GHERKIN_LIMITS.maxColumns} columns, ${GHERKIN_LIMITS.maxRows} rows`);

  // 4. A schema-valid Gherkin, or none.
  const candidate = GherkinCaseSchema.safeParse({ given, when, then, ...(examples === undefined ? {} : { examples }) });
  if (!candidate.success) return { gherkin: undefined, issues, emptiedCells, missingData, fields: fallbackFields(given, when, then) };
  const gherkin = candidate.data;
  const derived = deriveFromGherkin(gherkin);
  const note = missingData.length > 0 ? [missingDataNote(context.language, missingData)] : [];
  return {
    gherkin,
    issues,
    emptiedCells,
    missingData,
    fields: { preconditions: derived.preconditions, steps: derived.steps, expectedResult: derived.expectedResult, testData: derived.testData, missingInformation: [...ownMissing, ...note, ...unverifiedNote] },
  };
}

/** The raw case with the usual fields derived from its Gherkin: the lists are the source of truth, whatever else the model wrote. */
export function applyGherkin(raw: RawCase, prepared: PreparedGherkin): RawCase {
  const { gherkin: _gherkin, preconditions: _preconditions, steps: _steps, expectedResult: _expected, testData: _testData, missingInformation: _missing, ...rest } = raw;
  return {
    ...rest,
    ...(prepared.gherkin === undefined ? {} : { gherkin: prepared.gherkin }),
    preconditions: prepared.fields.preconditions,
    testData: prepared.fields.testData,
    steps: prepared.fields.steps,
    expectedResult: prepared.fields.expectedResult,
    missingInformation: prepared.fields.missingInformation,
  };
}

// ---------------------------------------------------------------------------------------------
// Issues -> failed checks
// ---------------------------------------------------------------------------------------------

const RULE: Readonly<Record<GherkinCheckCode, string>> = {
  gherkin_missing: 'Write each of these cases with its complete "gherkin" object (given, when, then and, for an outline, examples) and omit preconditions, steps, expectedResult and testData.',
  gherkin_missing_when: 'Rewrite these cases with at least one "when" step: what the user does.',
  gherkin_missing_then: 'Rewrite these cases with at least one "then" step: an outcome the user can observe.',
  gherkin_step_starts_with_keyword: "A step never starts with a keyword (Given, When, Then, And, But, Dado, Cuando, Entonces, Y, Pero): the program writes it. Rewrite these steps without it.",
  gherkin_then_restates_action: 'A "then" states an observable outcome, never an action and never the same words as a "when". Rewrite it.',
  gherkin_duplicate_step: "Do not repeat a step right after itself. Remove the repeated step.",
  gherkin_param_without_column: 'Every <name> used in a step needs a column of the same name (lowercase snake_case) in "examples". Add the column, or write the step without the parameter.',
  gherkin_column_unused: 'Every column of "examples" must be used as <name> in a step, and be a lowercase snake_case name. Use it or remove it.',
  gherkin_row_width: 'Every row of "examples" has exactly one cell per column. Rewrite the rows.',
  gherkin_limits: "Keep the lists, the table and the texts inside the limits.",
};

/** One failed check per code, naming the cases and what is wrong in each. All of them are repairable by rewriting the cases. */
export function gherkinChecks(issues: readonly GherkinIssue[]): FailedCheck[] {
  const codes = [...new Set(issues.map((entry) => entry.code))];
  return codes.map((code) => {
    const of = issues.filter((entry) => entry.code === code);
    const ids = [...new Set(of.map((entry) => entry.item))];
    const details = ids.map((id) => `${id}: ${[...new Set(of.filter((entry) => entry.item === id).map((entry) => entry.detail))].join("; ")}`);
    return { code, message: `${RULE[code]} Cases: ${details.join(" | ")}.`, ids, repairable: true, fixedByCode: false };
  });
}
