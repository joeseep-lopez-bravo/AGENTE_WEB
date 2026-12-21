/**
 * Test data referenced BY NAME in the steps of a case (the `{{name}}` convention the executor already uses). Pure, no Node
 * API: the agent applies it to the cases it generates and the web applies it to cases it imports, through `@contract`, so
 * the names the cases carry are exactly the names the test-data panel proposes.
 *
 * The convention for a case that is not written in Gherkin:
 * - every value typed into the application under test is written in the steps as `{{name}}` (`name`: lowercase snake_case
 *   without accents, at most 32 characters), and in the preconditions or the expected result when it belongs there;
 * - `testData` has one line per name, `name: value`, with the value only when the story states it verbatim; otherwise
 *   `name: <short description>` (angle brackets) and the case says in `missingInformation` that the value is missing;
 * - exact texts the case verifies (messages, headings, addresses) are not data: they stay quoted in the expected result.
 */

export const TEST_DATA_NAME_LENGTH = 32;
const TEST_DATA_NAME_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
const MAX_CASE_SLUG = 16;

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
  if (slug === "") return null;
  const prefixed = /^[0-9]/.test(slug) ? `dato_${slug}` : slug;
  const name = prefixed.slice(0, TEST_DATA_NAME_LENGTH).replace(/_+$/, "");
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
export function fitTestDataName(base: string, suffix: string): string {
  const room = Math.max(1, TEST_DATA_NAME_LENGTH - suffix.length);
  return `${base.slice(0, room).replace(/_+$/, "") || base.slice(0, 1)}${suffix}`;
}

/** The name a second, different value of the same datum gets in a case: the plain name plus the case id (`usuario_tc_004`). */
export const caseScopedName = (base: string, caseId: string): string => fitTestDataName(base, `_${caseIdSlug(caseId)}`);

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

const PLACEHOLDER_IN_TEXT = /\{\{\s*([^{}]{1,60}?)\s*\}\}/g;

/** The names of the `{{name}}` placeholders a text uses, in order, without repeats (as written: trimmed, nothing else changed). */
export function placeholderNamesIn(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER_IN_TEXT)].map((match) => (match[1] ?? "").trim()))];
}

/** A description in place of a value: `<usuario válido de la tienda>`. The person still has to give the value. */
const PENDING = /^<[^<>]{1,120}>$/;
export const isPendingValue = (text: string): boolean => PENDING.test(text.trim());

/** `label: text` split at the FIRST colon. `null` when the line has no colon or no label. */
export function splitDataLine(line: string): { readonly label: string; readonly text: string } | null {
  const colon = line.indexOf(":");
  if (colon <= 0) return null;
  const label = line.slice(0, colon).trim();
  return label === "" ? null : { label, text: line.slice(colon + 1).trim() };
}

/** The names a case types: those its steps use. (A name only in a precondition is a description of the state, not typed data.) */
export function namesNeededBy(testCase: { readonly steps: readonly string[] }): string[] {
  return [...new Set(testCase.steps.flatMap(placeholderNamesIn))];
}

// ---------------------------------------------------------------------------------------------
// Whole-token matching
// ---------------------------------------------------------------------------------------------

const WORD = /[\p{L}\p{N}_]/u;
const collapse = (value: string): string => value.normalize("NFC").replace(/\s+/g, " ").trim();

/**
 * True when `value` is written in `corpus` exactly (case and accents included), as a whole token: "17" is in "17 years" and
 * not in "2017". A value that starts or ends with a symbol is looked for as plain text.
 */
export function occursAsToken(value: string, corpus: string): boolean {
  const wanted = collapse(value);
  if (wanted === "") return false;
  const text = collapse(corpus);
  const startsWithWord = WORD.test(wanted.charAt(0));
  const endsWithWord = WORD.test(wanted.charAt(wanted.length - 1));
  for (let at = text.indexOf(wanted); at !== -1; at = text.indexOf(wanted, at + 1)) {
    const before = at === 0 ? "" : text.charAt(at - 1);
    const after = text.charAt(at + wanted.length);
    if (startsWithWord && before !== "" && WORD.test(before)) continue;
    if (endsWithWord && after !== "" && WORD.test(after)) continue;
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// Replacing a literal by its name
// ---------------------------------------------------------------------------------------------

/** Values shorter than this are only replaced when they are the whole content of a quoted piece: "2" is a piece of many words. */
const MIN_BARE_LENGTH = 4;

const QUOTED = /"[^"\n]*"|“[^”\n]*”|«[^»\n]*»|`[^`\n]*`/g;
const PLACEHOLDER_SEGMENT = /\{\{[^{}]*\}\}/g;

const unquote = (piece: string): string => piece.slice(1, -1).trim();

/** Replaces the whole-token occurrences of `value` in a plain piece of text. */
function replaceBare(text: string, value: string, replacement: string): { text: string; count: number } {
  if (value.length < MIN_BARE_LENGTH || value === "") return { text, count: 0 };
  const startsWithWord = WORD.test(value.charAt(0));
  const endsWithWord = WORD.test(value.charAt(value.length - 1));
  let out = "";
  let count = 0;
  let from = 0;
  for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, from)) {
    const before = at === 0 ? "" : text.charAt(at - 1);
    const after = text.charAt(at + value.length);
    const insideWord = (startsWithWord && before !== "" && WORD.test(before)) || (endsWithWord && after !== "" && WORD.test(after));
    // An address or an email that merely contains the value is not the value.
    const insideAddress = before === "@" || before === "/" || after === "@" || (after === "/" && before !== "" && before !== " ");
    if (insideWord || insideAddress) {
      out += text.slice(from, at + 1);
      from = at + 1;
      continue;
    }
    out += text.slice(from, at) + replacement;
    from = at + value.length;
    count += 1;
  }
  return { text: out + text.slice(from), count };
}

/**
 * Replaces `value` by `{{name}}` in a text. Placeholders already there are never touched. A quoted piece that is exactly the
 * value becomes the placeholder (the quotes only marked what was typed), when `quoted` allows it; any other quoted piece is a
 * verbatim text and stays as it is. Outside the quotes, whole-token occurrences of a value of 4 or more characters.
 */
export function replaceValueByName(text: string, value: string, name: string, options: { readonly quoted: boolean }): { text: string; count: number } {
  const placeholder = `{{${name}}}`;
  let count = 0;
  const handlePlain = (plain: string): string => {
    const done = replaceBare(plain, value, placeholder);
    count += done.count;
    return done.text;
  };
  const handleQuotedAndPlain = (piece: string): string => {
    let out = "";
    let from = 0;
    for (const match of piece.matchAll(QUOTED)) {
      const at = match.index ?? 0;
      out += handlePlain(piece.slice(from, at));
      if (options.quoted && unquote(match[0]) === value) {
        out += placeholder;
        count += 1;
      } else {
        out += match[0];
      }
      from = at + match[0].length;
    }
    return out + handlePlain(piece.slice(from));
  };
  let out = "";
  let from = 0;
  for (const match of text.matchAll(PLACEHOLDER_SEGMENT)) {
    const at = match.index ?? 0;
    out += handleQuotedAndPlain(text.slice(from, at)) + match[0];
    from = at + match[0].length;
  }
  return { text: out + handleQuotedAndPlain(text.slice(from)), count };
}

/** `{{ Usuario }}` -> `{{usuario}}`: the name in its canonical shape. A name with nothing usable is left as written. */
export function canonicalizePlaceholders(text: string): string {
  return text.replace(PLACEHOLDER_IN_TEXT, (whole, inner: string) => {
    const name = slugTestDataName(inner);
    return name === null ? whole : `{{${name}}}`;
  });
}

const renamePlaceholder = (text: string, from: string, to: string): string => (from === to ? text : text.split(`{{${from}}}`).join(`{{${to}}}`));

// ---------------------------------------------------------------------------------------------
// Linking the data of a set of cases
// ---------------------------------------------------------------------------------------------

/** The part of a test case the linking reads and writes. A case with `gherkin` keeps its own derivation and is left alone. */
export interface LinkableCase {
  readonly id: string;
  readonly preconditions: string[];
  readonly testData: string[];
  readonly steps: string[];
  readonly expectedResult: string | null;
  readonly missingInformation: string[];
  readonly gherkin?: unknown;
}

export interface LinkOptions {
  readonly language: "es" | "en";
  /**
   * What a value may be quoted from: the story, the criteria, the context and the answers. With it, a value that is not
   * written there is never kept: the line becomes a description and the case says the value is missing. Without it (cases
   * read from a file, whose story is not at hand) every value stays as it is.
   */
  readonly corpus?: string;
}

export interface LinkResult<T extends LinkableCase> {
  readonly cases: T[];
  /** Ids of the cases that changed. */
  readonly changedIds: string[];
}

const NOTE_PREFIX = { es: "Falta el valor de los datos de prueba: ", en: "Missing the value of these test data: " } as const;
const isNote = (line: string): boolean => line.startsWith(NOTE_PREFIX.es) || line.startsWith(NOTE_PREFIX.en);
const humanName = (name: string): string => name.replaceAll("_", " ");
const genericDescription = (name: string, language: "es" | "en"): string => (language === "es" ? `<valor de ${humanName(name)}>` : `<value of ${humanName(name)}>`);

/** The description a model wrote in place of a value, when it reads as prose; otherwise a generic one. */
function describe(text: string, name: string, language: "es" | "en"): string {
  const clean = text.replace(/[<>]/g, "").trim();
  return /\s/.test(clean) && clean.length <= 80 ? `<${clean}>` : genericDescription(name, language);
}

interface Entry {
  /** Index in `testData`, or -1 for a line added here. */
  readonly index: number;
  readonly label: string;
  name: string;
  /** The value as written, `""` for a pending line. */
  value: string;
  pending: boolean;
  /** The line is about data typed into the application: it is written back as `name: value`. */
  linked: boolean;
  /** The model's own wording of a description, kept when it reads well. */
  written: string;
}

function linkOne<T extends LinkableCase>(testCase: T, registry: Map<string, string>, options: LinkOptions): T {
  const language = options.language;
  const texts = {
    preconditions: testCase.preconditions.map(canonicalizePlaceholders),
    steps: testCase.steps.map(canonicalizePlaceholders),
    expectedResult: testCase.expectedResult === null ? null : canonicalizePlaceholders(testCase.expectedResult),
  };
  const used = (): Set<string> => new Set([...texts.steps, ...texts.preconditions].flatMap(placeholderNamesIn));

  // 1. The lines "label: value" or "label: <description>" the case already has.
  const entries: Entry[] = [];
  testCase.testData.forEach((line, index) => {
    const split = splitDataLine(line);
    const name = split === null ? null : slugTestDataName(split.label);
    if (split === null || name === null) return;
    const pending = split.text === "" || isPendingValue(split.text);
    // A value written at the end of a sentence ("qa_inicio.") is the value without the full stop.
    const value = split.text.replace(/(?<=[\p{L}\p{N}_)\]])[.;,]+$/u, "");
    entries.push({ index, label: split.label, name, value: pending ? "" : value, pending, linked: false, written: split.text });
  });

  // 2. A value that appears literally in the steps is replaced by its name; a name already used makes the line linked too.
  for (const entry of entries) {
    const isUsed = used().has(entry.name);
    let replaced = 0;
    if (!entry.pending && entry.value !== "") {
      // A different value of a name another case already holds is a different datum: it gets the name of this case.
      const held = registry.get(entry.name);
      const target = held !== undefined && held !== entry.value ? caseScopedName(entry.name, testCase.id) : entry.name;
      const inSteps = texts.steps.map((text) => replaceValueByName(text, entry.value, target, { quoted: true }));
      replaced = inSteps.reduce((sum, item) => sum + item.count, 0);
      // A value is data when a step types it (or the case already names it). Only then does it also become a name in the
      // preconditions and the expected result: a value that only appears there is not typed, so it stays as written.
      if (replaced > 0 || isUsed) {
        texts.steps = inSteps.map((item) => item.text);
        texts.preconditions = texts.preconditions.map((text) => replaceValueByName(text, entry.value, target, { quoted: true }).text);
        if (texts.expectedResult !== null) texts.expectedResult = replaceValueByName(texts.expectedResult, entry.value, target, { quoted: false }).text;
      }
      if (target !== entry.name && (replaced > 0 || isUsed)) {
        texts.preconditions = texts.preconditions.map((text) => renamePlaceholder(text, entry.name, target));
        texts.steps = texts.steps.map((text) => renamePlaceholder(text, entry.name, target));
        if (texts.expectedResult !== null) texts.expectedResult = renamePlaceholder(texts.expectedResult, entry.name, target);
        entry.name = target;
      }
    }
    entry.linked = replaced > 0 || isUsed;
  }

  // 3. The lines, written back by name. A value the story does not state is never kept (when we know what the story says).
  const lines = [...testCase.testData];
  const pendingNames: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry.linked) continue;
    seen.add(entry.name);
    const held = registry.get(entry.name);
    if (entry.pending && held !== undefined) {
      // Another case already states the value of this datum: the same name, the same value.
      lines[entry.index] = `${entry.name}: ${held}`;
    } else if (!entry.pending && (options.corpus === undefined || occursAsToken(entry.value, options.corpus))) {
      lines[entry.index] = `${entry.name}: ${entry.value}`;
      registry.set(entry.name, entry.value);
    } else {
      lines[entry.index] = `${entry.name}: ${entry.pending && isPendingValue(entry.written) ? entry.written.trim() : describe(entry.written, entry.name, language)}`;
      pendingNames.push(entry.name);
    }
  }

  // 4. A name the steps use that has no line gets one: with the value another case holds for it, or as a description.
  for (const name of used()) {
    if (seen.has(name)) continue;
    const held = registry.get(name);
    if (held !== undefined) {
      lines.push(`${name}: ${held}`);
    } else {
      lines.push(`${name}: ${genericDescription(name, language)}`);
      pendingNames.push(name);
    }
    seen.add(name);
  }

  // 5. Say what is missing, once, in the language of the story.
  const rest = testCase.missingInformation.filter((line) => !isNote(line));
  const missing = [...new Set(pendingNames)];
  const missingInformation = missing.length === 0 ? rest : [...rest, `${NOTE_PREFIX[language]}${missing.join(", ")}.`];

  const next = {
    ...testCase,
    preconditions: texts.preconditions,
    steps: texts.steps,
    expectedResult: texts.expectedResult,
    testData: lines,
    missingInformation,
  };
  return JSON.stringify([next.preconditions, next.steps, next.expectedResult, next.testData, next.missingInformation]) ===
    JSON.stringify([testCase.preconditions, testCase.steps, testCase.expectedResult, testCase.testData, testCase.missingInformation])
    ? testCase
    : next;
}

/**
 * Links the test data of `cases` by name, in order: the first case that holds a value for a name keeps the plain name, and a
 * different value of the same datum in a later case gets the plain name plus its case id (`usuario_tc_004`), the same shape
 * the test-data panel proposes. Pure and idempotent: a second pass changes nothing. A case written in Gherkin is left alone.
 */
export function linkTestData<T extends LinkableCase>(cases: readonly T[], options: LinkOptions): LinkResult<T> {
  const registry = new Map<string, string>();
  const changedIds: string[] = [];
  const linked = cases.map((testCase) => {
    if (testCase.gherkin !== undefined) return testCase;
    const next = linkOne(testCase, registry, options);
    if (next !== testCase) changedIds.push(testCase.id);
    return next;
  });
  return { cases: linked, changedIds };
}
