import { MAX_TEST_DATA_ROWS, MAX_TEST_DATA_VALUE_LENGTH, TEST_DATA_NAME_PATTERN } from "./execution";
import { caseIdSlug, fitTestDataName, isPendingValue, namesNeededBy, slugTestDataName } from "@contract";

// The same functions the agent uses to write the names in the steps: the panel proposes exactly the names the cases carry.
export { caseIdSlug, slugTestDataName };

/**
 * Suggestions of execution test data taken from the cases the person sees (qa-agent-web-execution X-91, X-94 to X-97).
 * Pure. A case lists its data as lines of text. A line `name: value` whose name the steps use as `{{name}}` is LINKED: the
 * suggestion is that name and that value, as the case wrote them, never renamed. Any other line (`Usuario válido:
 * standard_user`, from a file or an older case) becomes the suggested row `usuario_valido` = `standard_user`. Nothing is
 * added by this module and nothing leaves the page.
 *
 * No data a case needs is dropped: a second DIFFERENT value for the same label gets its own name (`contrasena_tc_003`).
 * Lines that are guidance and not a value are only shown as hints (X-97).
 */

export interface SuggestedTestData {
  /** Already valid under the name rule and not used by any entry of the list. */
  readonly name: string;
  /** The text after the first colon, trimmed and cut to 200 characters. */
  readonly value: string;
  /** The label of the line, as the case wrote it. */
  readonly label: string;
  /** The cases whose lines gave this label and value, in order. */
  readonly fromCases: readonly string[];
  /** Some entry of the list already holds this value (under another name): the lines it serves count as covered. */
  readonly covered: boolean;
}

/** A line that is guidance and not a value, or that cannot be a row: the agent resolves it by looking at the page. */
export interface TestDataHint {
  readonly caseId: string;
  readonly text: string;
}

export interface TestDataSuggestions {
  readonly suggestions: readonly SuggestedTestData[];
  readonly hints: readonly TestDataHint[];
  /** Some case has a line of test data: the run dialog will ask for it if none is entered. */
  readonly mentionsData: boolean;
}

/** A case needs only these fields: the edited version the person sees is passed as it is. `steps` tells which names it types. */
export interface CaseWithData {
  readonly id: string;
  readonly testData: readonly string[];
  /** The steps of the case: the `{{names}}` in them are the data it types. Absent for a case read without them. */
  readonly steps?: readonly string[];
  /** A Scenario Outline: its columns are its data, listed by the outline section of the panel. */
  readonly gherkin?: { readonly examples?: unknown } | undefined;
}

/** What the list holds; the names and the values are all that is looked at. */
export interface EntryLike {
  readonly name: string;
  readonly value: string;
}

export const HINT_NOTE = "El agente la resolverá mirando la página.";

const MAX_HINTS = 30;
const MAX_HINT_LENGTH = 200;
/** More words than this, or more characters, or a `;`: guidance, not a value (X-97). */
const MAX_VALUE_WORDS = 6;
const MAX_VALUE_CHARACTERS = 60;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g;
const URL_VALUE = /^https?:\/\/\S+$/i;

type ParsedLine =
  | { readonly kind: "value"; readonly label: string; readonly base: string; readonly value: string }
  /** `name: <description>`: the case names the datum and the person still has to give the value. */
  | { readonly kind: "pending"; readonly label: string; readonly base: string; readonly description: string }
  | { readonly kind: "hint"; readonly text: string };

/** Value or hint (X-97). A URL, or one short token, is always a value; `;`, more than 60 characters or more than 6 words is guidance. */
function parseLine(rawLine: string): ParsedLine | null {
  const line = rawLine.replace(CONTROL_CHARACTERS, " ").trim();
  if (line === "") {
    return null;
  }
  const hint: ParsedLine = { kind: "hint", text: line.slice(0, MAX_HINT_LENGTH) };
  const colon = line.indexOf(":");
  if (colon === -1) {
    return hint;
  }
  const label = line.slice(0, colon).trim();
  const text = line.slice(colon + 1).trim();
  const base = slugTestDataName(label);
  if (base === null || text === "") {
    return hint;
  }
  if (isPendingValue(text)) {
    return { kind: "pending", label, base, description: text.slice(1, -1).trim() };
  }
  const isToken = !/\s/.test(text) && text.length <= MAX_VALUE_CHARACTERS;
  const isGuidance = text.includes(";") || text.length > MAX_VALUE_CHARACTERS || text.split(/\s+/).length > MAX_VALUE_WORDS;
  if (!URL_VALUE.test(text) && !isToken && isGuidance) {
    return hint;
  }
  return { kind: "value", label, base, value: text.slice(0, MAX_TEST_DATA_VALUE_LENGTH).trimEnd() };
}

/** The names the steps of a case type (`{{usuario}}`), when the case is given with its steps. */
const typedNames = (testCase: CaseWithData): ReadonlySet<string> => new Set(testCase.steps === undefined ? [] : namesNeededBy({ steps: testCase.steps }));

/** A line is LINKED when its label is already a valid name and the steps use that name: the case and the panel say the same name. */
const isLinked = (line: { readonly label: string; readonly base: string }, names: ReadonlySet<string>): boolean => line.label === line.base && names.has(line.base);

/**
 * Reads the test-data lines of `cases` and proposes rows. One suggestion per (label, value): the same value for the same
 * label is offered once with every case that uses it; a different value for the same label gets a distinct name, the
 * plain one first and then the plain name plus `_` and the lowercase case id, with `_2`, `_3`... when that is taken too.
 * A suggestion already in `existing` (same name and same value) is not offered again; one whose value is already held
 * under another name is offered but marked `covered`. Lines that are guidance are listed as hints, once each.
 */
export function suggestTestData(cases: readonly CaseWithData[], existing: readonly EntryLike[] = []): TestDataSuggestions {
  const taken = new Set(existing.map((entry) => entry.name));
  const existingValues = new Set(existing.map((entry) => entry.value.trim()));
  const exact = new Set(existing.map((entry) => `${entry.name}\u0000${entry.value.trim()}`));
  const byKey = new Map<string, { name: string | null; label: string; value: string; fromCases: string[] }>();
  const hints: TestDataHint[] = [];
  const hintTexts = new Set<string>();
  let mentionsData = false;

  for (const testCase of cases) {
    const typed = typedNames(testCase);
    for (const rawLine of testCase.testData) {
      const parsed = parseLine(rawLine);
      if (parsed === null) {
        continue;
      }
      mentionsData = true;
      if (parsed.kind === "pending") {
        // The case names the datum and has no value for it: it is listed as needed (`neededNames`), never as a suggestion.
        continue;
      }
      if (parsed.kind === "hint") {
        if (hints.length < MAX_HINTS && !hintTexts.has(parsed.text)) {
          hintTexts.add(parsed.text);
          hints.push({ caseId: testCase.id, text: parsed.text });
        }
        continue;
      }
      const key = `${parsed.base}\u0000${parsed.value}`;
      const found = byKey.get(key);
      if (found !== undefined) {
        if (!found.fromCases.includes(testCase.id)) {
          found.fromCases.push(testCase.id);
        }
        continue;
      }
      // A linked line keeps its name: the steps already say it. A name the person already has is never renamed or overwritten.
      if (isLinked(parsed, typed)) {
        const free = !taken.has(parsed.base);
        if (free) {
          taken.add(parsed.base);
        }
        byKey.set(key, { name: free ? parsed.base : null, label: parsed.label, value: parsed.value, fromCases: [testCase.id] });
        continue;
      }
      // The first free name: the plain one, then with the case id, then with a counter.
      const slug = caseIdSlug(testCase.id);
      let name: string | null = null;
      for (let attempt = 0; attempt < 200 && name === null; attempt += 1) {
        const candidate = attempt === 0 ? parsed.base : fitTestDataName(parsed.base, `_${slug}${attempt === 1 ? "" : `_${attempt}`}`);
        if (exact.has(`${candidate}\u0000${parsed.value}`)) {
          break; // Already added by the person: nothing to offer.
        }
        if (!taken.has(candidate)) {
          name = candidate;
        }
      }
      if (name !== null) {
        taken.add(name);
      }
      byKey.set(key, { name, label: parsed.label, value: parsed.value, fromCases: [testCase.id] });
    }
  }
  return {
    suggestions: [...byKey.values()]
      .filter((item): item is typeof item & { name: string } => item.name !== null)
      .map((item) => ({ name: item.name, value: item.value, label: item.label, fromCases: item.fromCases, covered: existingValues.has(item.value) })),
    hints,
    mentionsData,
  };
}

/** What a case still needs (X-95). */
export interface CaseCoverage {
  readonly caseId: string;
  /** The lines of the case that are values (hints are not counted). A case with none needs nothing. */
  readonly total: number;
  readonly covered: number;
  /** The text of the lines no entry covers. */
  readonly missing: readonly string[];
}

/**
 * A line is covered when the person's list has what it needs: for a line the steps link (or one that only describes the datum)
 * an entry with that NAME and a value, whatever the value; for any other line (an older case, a file) some entry that holds the
 * same value, compared trimmed. A name the steps type that has no line at all counts too. Guidance lines never count as missing.
 */
export function coverageOf(cases: readonly CaseWithData[], entries: readonly EntryLike[]): CaseCoverage[] {
  const values = new Set(entries.map((entry) => entry.value.trim()));
  const named = new Set(entries.filter((entry) => entry.value.trim() !== "").map((entry) => entry.name));
  return cases.map((testCase) => {
    const typed = typedNames(testCase);
    let total = 0;
    let covered = 0;
    const missing: string[] = [];
    const seen = new Set<string>();
    for (const rawLine of testCase.testData) {
      const parsed = parseLine(rawLine);
      if (parsed === null || parsed.kind === "hint") {
        continue;
      }
      total += 1;
      const byName = parsed.kind === "pending" || isLinked(parsed, typed);
      if (byName) {
        seen.add(parsed.base);
      }
      if (byName ? named.has(parsed.base) : values.has(parsed.kind === "value" ? parsed.value : "")) {
        covered += 1;
      } else {
        missing.push(
          parsed.kind === "pending"
            ? `{{${parsed.base}}}: ${parsed.description}`.slice(0, MAX_HINT_LENGTH)
            : rawLine.replace(CONTROL_CHARACTERS, " ").trim().slice(0, MAX_HINT_LENGTH),
        );
      }
    }
    // A Scenario Outline's columns are its data: the outline section of the panel lists them.
    if (testCase.gherkin?.examples === undefined) {
      for (const name of typed) {
        if (seen.has(name)) continue;
        total += 1;
        if (named.has(name)) covered += 1;
        else missing.push(`{{${name}}}`);
      }
    }
    return { caseId: testCase.id, total, covered, missing };
  });
}

/** A name the steps of the cases to run type and the list has no value for: the case that uses it would end blocked. */
export interface MissingForRun {
  readonly name: string;
  readonly fromCases: readonly string[];
}

/** The names the chosen cases type that the list lacks, before the run starts. A Scenario Outline gets its values from its rows. */
export function missingNamesForRun(cases: readonly CaseWithData[], entries: readonly EntryLike[]): MissingForRun[] {
  const named = new Set(entries.filter((entry) => entry.value.trim() !== "").map((entry) => entry.name));
  const found = new Map<string, string[]>();
  for (const testCase of cases) {
    const columns = new Set((testCase.gherkin?.examples as { columns?: readonly string[] } | undefined)?.columns ?? []);
    for (const name of typedNames(testCase)) {
      if (named.has(name) || columns.has(name)) continue;
      found.set(name, [...(found.get(name) ?? []), testCase.id]);
    }
  }
  return [...found.entries()].map(([name, fromCases]) => ({ name, fromCases }));
}

/** A datum the cases name and the list still lacks (or holds with no value): the panel asks for it by name. */
export interface NeededName {
  readonly name: string;
  /** What the case says it needs, when it describes it (`usuario válido de la tienda`). */
  readonly description?: string;
  readonly fromCases: readonly string[];
}

/** The names the steps of `cases` type (and the lines that describe a datum), without a value in `entries`, in order. */
export function neededNames(cases: readonly CaseWithData[], entries: readonly EntryLike[]): NeededName[] {
  const named = new Set(entries.filter((entry) => entry.value.trim() !== "").map((entry) => entry.name));
  const found = new Map<string, { description?: string; fromCases: string[] }>();
  const add = (name: string, caseId: string, description?: string) => {
    if (named.has(name)) return;
    const current = found.get(name) ?? { fromCases: [] };
    if (!current.fromCases.includes(caseId)) current.fromCases.push(caseId);
    if (current.description === undefined && description !== undefined && description !== "") current.description = description;
    found.set(name, current);
  };
  for (const testCase of cases) {
    if (testCase.gherkin?.examples !== undefined) continue;
    const typed = typedNames(testCase);
    for (const rawLine of testCase.testData) {
      const parsed = parseLine(rawLine);
      if (parsed?.kind === "pending") add(parsed.base, testCase.id, parsed.description);
      else if (parsed?.kind === "value" && isLinked(parsed, typed) && !named.has(parsed.base)) {
        // A linked line with a value: the suggestion offers it; it is "needed" only until the person adds it.
        add(parsed.base, testCase.id);
      }
    }
    for (const name of typed) add(name, testCase.id);
  }
  return [...found.entries()].map(([name, item]) => ({ name, fromCases: item.fromCases, ...(item.description === undefined ? {} : { description: item.description }) }));
}

/** How many suggestions fit in the list. */
export const freeTestDataSlots = (currentCount: number, limit: number = MAX_TEST_DATA_ROWS): number => Math.max(0, limit - currentCount);

export interface AddOutcome {
  readonly entries: readonly EntryLike[];
  readonly added: number;
  /** Suggestions that did not fit under the limit: never dropped silently (X-96). */
  readonly notAdded: number;
}

/** Adds suggestions to the list up to `limit` entries and says how many did not fit. */
export function addSuggestions(entries: readonly EntryLike[], items: readonly Pick<SuggestedTestData, "name" | "value">[], limit: number = MAX_TEST_DATA_ROWS): AddOutcome {
  const free = freeTestDataSlots(entries.length, limit);
  const accepted = items.slice(0, free).map(({ name, value }) => ({ name, value }));
  return { entries: [...entries, ...accepted], added: accepted.length, notAdded: items.length - accepted.length };
}

export const describeNotAdded = (notAdded: number, limit: number = MAX_TEST_DATA_ROWS): string =>
  `${notAdded === 1 ? "No cupo 1 dato" : `No cupieron ${notAdded} datos`}: el máximo son ${limit} datos de prueba. Quite alguno de la lista y vuelva a intentarlo.`;
