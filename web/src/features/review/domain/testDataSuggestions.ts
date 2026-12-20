import { MAX_TEST_DATA_ROWS, MAX_TEST_DATA_VALUE_LENGTH, TEST_DATA_NAME_PATTERN } from "./execution";

/**
 * Suggestions of execution test data taken from the cases the person sees (qa-agent-web-execution X-91, X-94 to X-97).
 * Pure. A case lists its data as lines of text (`Usuario válido: standard_user`); the line `Label: value` becomes the
 * suggested row `usuario_valido` = `standard_user`. Nothing is added by this module and nothing leaves the page.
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

/** A case needs only these two fields: the edited version the person sees is passed as it is. */
export interface CaseWithData {
  readonly id: string;
  readonly testData: readonly string[];
}

/** What the list holds; the names and the values are all that is looked at. */
export interface EntryLike {
  readonly name: string;
  readonly value: string;
}

export const HINT_NOTE = "El agente la resolverá mirando la página.";

const MAX_HINTS = 30;
const MAX_HINT_LENGTH = 200;
const NAME_LENGTH = 32;
const MAX_CASE_SLUG = 16;
/** More words than this, or more characters, or a `;`: guidance, not a value (X-97). */
const MAX_VALUE_WORDS = 6;
const MAX_VALUE_CHARACTERS = 60;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g;
const URL_VALUE = /^https?:\/\/\S+$/i;

/**
 * The name a label gives: lowercase, accents removed, everything that is not a letter or digit becomes `_`, no `_` at the
 * ends, `dato_` in front when it would start with a digit, cut to 32 characters. `null` when nothing usable is left (an
 * empty label, or one made of symbols or of letters outside the Latin alphabet).
 */
export function slugTestDataName(label: string): string | null {
  const slug = label
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (slug === "") {
    return null;
  }
  const prefixed = /^[0-9]/.test(slug) ? `dato_${slug}` : slug;
  const name = prefixed.slice(0, NAME_LENGTH).replace(/_+$/, "");
  return TEST_DATA_NAME_PATTERN.test(name) ? name : null;
}

/** `TC-003` -> `tc_003`: lowercase, anything that is not a letter or digit becomes `_`, no `_` at the ends, at most 16 characters. */
export function caseIdSlug(caseId: string): string {
  const slug = caseId
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, MAX_CASE_SLUG)
    .replace(/_+$/, "");
  return slug === "" ? "caso" : slug;
}

/** `base` + `suffix` within 32 characters: the base is shortened to make room (never the suffix), with no `_` left at its end. */
function fitName(base: string, suffix: string): string {
  const room = Math.max(1, NAME_LENGTH - suffix.length);
  return `${base.slice(0, room).replace(/_+$/, "") || base.slice(0, 1)}${suffix}`;
}

type ParsedLine = { readonly kind: "value"; readonly label: string; readonly base: string; readonly value: string } | { readonly kind: "hint"; readonly text: string };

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
  const isToken = !/\s/.test(text) && text.length <= MAX_VALUE_CHARACTERS;
  const isGuidance = text.includes(";") || text.length > MAX_VALUE_CHARACTERS || text.split(/\s+/).length > MAX_VALUE_WORDS;
  if (!URL_VALUE.test(text) && !isToken && isGuidance) {
    return hint;
  }
  return { kind: "value", label, base, value: text.slice(0, MAX_TEST_DATA_VALUE_LENGTH).trimEnd() };
}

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
    for (const rawLine of testCase.testData) {
      const parsed = parseLine(rawLine);
      if (parsed === null) {
        continue;
      }
      mentionsData = true;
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
      // The first free name: the plain one, then with the case id, then with a counter.
      const slug = caseIdSlug(testCase.id);
      let name: string | null = null;
      for (let attempt = 0; attempt < 200 && name === null; attempt += 1) {
        const candidate = attempt === 0 ? parsed.base : fitName(parsed.base, `_${slug}${attempt === 1 ? "" : `_${attempt}`}`);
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

/** A line is covered when some entry holds the same value, compared trimmed. Guidance lines never count as missing. */
export function coverageOf(cases: readonly CaseWithData[], entries: readonly EntryLike[]): CaseCoverage[] {
  const values = new Set(entries.map((entry) => entry.value.trim()));
  return cases.map((testCase) => {
    let total = 0;
    let covered = 0;
    const missing: string[] = [];
    for (const rawLine of testCase.testData) {
      const parsed = parseLine(rawLine);
      if (parsed === null || parsed.kind === "hint") {
        continue;
      }
      total += 1;
      if (values.has(parsed.value)) {
        covered += 1;
      } else {
        missing.push(rawLine.replace(CONTROL_CHARACTERS, " ").trim().slice(0, MAX_HINT_LENGTH));
      }
    }
    return { caseId: testCase.id, total, covered, missing };
  });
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
