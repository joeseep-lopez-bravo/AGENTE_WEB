/**
 * Deterministic invention guard for the improved story (CH-04).
 *
 * It flags two kinds of tokens in the improved text that appear in none of the allowed sources (the original
 * story, criteria and context, and the human answers, comments and confirmed assumptions):
 *   - numbers: any digit sequence, so percentages, amounts and durations are covered through their number;
 *   - proper-noun-like words: capitalized words in mid-sentence, acronyms and camel-case names.
 *
 * It is conservative on purpose: a false alarm costs one repair attempt, a miss lets an invented rule reach a
 * human. Known limits:
 *   - Numbers are compared by value, not by unit or language: "30 minutes" matches "30 minutos", and "30 days"
 *     would match a source that says "30 minutes". Numbers spelled out as words ("thirty") are not checked.
 *   - A value with one separator and exactly three trailing digits ("200.000", "1,000") is ambiguous between a
 *     thousands group and a decimal; both readings are accepted, so "200.000" also matches a source "200".
 *     Digit groups separated by spaces ("200 000") are read as two numbers.
 *   - Numbers glued to letters ("v3", "OAuth2", "AC-1") are treated as identifiers and ignored, as are list
 *     markers at the start of a line ("1." or "2)").
 *   - A proper noun is accepted when its lower-case form, its plural or its singular appears in the sources or
 *     elsewhere in the improved text in lower case, ignoring accents. It is a vocabulary check, not
 *     named-entity recognition: a source word reused with a new meaning, or an invented name that happens to be a
 *     common word, passes. A sentence-initial capitalized word is never flagged, unless it is an acronym or
 *     camel-case. Title Case titles are not checked for capitalized words.
 *   - A short answer such as "Yes" confirms a value written only in the question; the guard does not read question
 *     text, so the human must state the value in the answer for it to be used.
 */

export interface InventionPart {
  /** Where the text comes from, for the error message (for example "acceptance criterion AC-1"). */
  where: string;
  text: string;
  /** A title is often written in Title Case, where every word is capitalized. */
  isTitle?: boolean;
}

export interface InventedValue {
  token: string;
  kind: "number" | "proper_noun";
  where: string;
}

const NUMBER = /(?<![\p{L}\p{N}_])(?<![\p{L}][-_])\d+(?:[.,]\d+)*/gu;
const LIST_MARKER = /^([ \t]*)\d+[.)][ \t]+/gm;
const IDENTIFIER = /\b\p{Lu}{1,4}-\d+\b/gu;
const WORD = /\p{L}[\p{L}\p{M}\p{N}'’]*/gu;
const SENTENCE_END = /[.!?:]\s*["“”'‘(\[¿¡]*$/u;
const LINE_START = /^\s*(?:[-*•]\s+)?["“”'‘(\[¿¡]*$/u;

const COMMON_CAPITALIZED = new Set([
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
  "lunes", "martes", "miercoles", "jueves", "viernes", "sabado", "domingo",
  "enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
  "i'm", "i'll", "i've", "i'd",
]);

const fold = (word: string) =>
  word
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();

const canonicalInteger = (digits: string) => digits.replace(/^0+(?=\d)/, "");

function canonicalDecimal(integer: string, fraction: string): string {
  const trimmed = fraction.replace(/0+$/, "");
  return trimmed === "" ? canonicalInteger(integer) : `${canonicalInteger(integer)}.${trimmed}`;
}

/** Every value a numeric token can mean, so "200.000" and "200000" compare equal. Ambiguous tokens give two. */
export function numberValues(raw: string): string[] {
  const hasDot = raw.includes(".");
  const hasComma = raw.includes(",");
  if (!hasDot && !hasComma) return [canonicalInteger(raw)];

  if (hasDot && hasComma) {
    const decimalSeparator = raw.lastIndexOf(".") > raw.lastIndexOf(",") ? "." : ",";
    const groupSeparator = decimalSeparator === "." ? "," : ".";
    const at = raw.lastIndexOf(decimalSeparator);
    return [canonicalDecimal(raw.slice(0, at).split(groupSeparator).join(""), raw.slice(at + 1))];
  }

  const separator = hasDot ? "." : ",";
  const parts = raw.split(separator);
  const [head = "", ...rest] = parts;
  if (rest.length > 1) {
    const isGrouping = head.length <= 3 && !head.startsWith("0") && rest.every((part) => part.length === 3);
    return isGrouping ? [canonicalInteger(parts.join(""))] : [raw];
  }
  const fraction = rest[0] ?? "";
  const mayBeThousands = fraction.length === 3 && head.length <= 3 && !head.startsWith("0");
  return mayBeThousands
    ? [canonicalInteger(head + fraction), canonicalDecimal(head, fraction)]
    : [canonicalDecimal(head, fraction)];
}

function numbersIn(text: string): string[] {
  return [...text.replace(LIST_MARKER, "$1").matchAll(NUMBER)].map((match) => match[0]);
}

interface WordToken {
  word: string;
  sentenceStart: boolean;
}

function wordsIn(text: string): WordToken[] {
  const clean = text.replace(LIST_MARKER, "$1").replace(IDENTIFIER, (id) => " ".repeat(id.length));
  return [...clean.matchAll(WORD)].map((match) => {
    const prefix = clean.slice(0, match.index);
    const linePrefix = prefix.slice(prefix.lastIndexOf("\n") + 1);
    return {
      word: match[0],
      sentenceStart: LINE_START.test(linePrefix) || SENTENCE_END.test(prefix),
    };
  });
}

const hasUpper = (word: string) => /\p{Lu}/u.test(word);
const isCapitalized = (word: string) => /^\p{Lu}[\p{Ll}\p{M}'’]*$/u.test(word) && word.length > 1;

function variants(word: string): string[] {
  const folded = fold(word);
  const forms = [folded];
  if (folded.length > 3 && folded.endsWith("s")) forms.push(folded.slice(0, -1));
  if (folded.length > 4 && folded.endsWith("es")) forms.push(folded.slice(0, -2));
  return forms;
}

function isTitleCase(words: readonly WordToken[]): boolean {
  const long = words.filter(({ word }) => word.length > 1);
  if (long.length < 3) return false;
  return long.filter(({ word }) => hasUpper(word.charAt(0))).length / long.length >= 0.6;
}

/** Returns the numbers and proper-noun-like tokens of `parts` that no source contains. */
export function findInventedValues(parts: readonly InventionPart[], sources: readonly string[]): InventedValue[] {
  const knownNumbers = new Set(sources.flatMap(numbersIn).flatMap(numberValues));
  const knownWords = new Set(
    sources.flatMap((source) => wordsIn(source).flatMap(({ word }) => [fold(word), ...variants(word)])),
  );

  const found: InventedValue[] = [];
  const seen = new Set<string>();
  const report = (item: InventedValue) => {
    const key = `${item.kind}|${item.token}|${item.where}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push(item);
  };

  for (const part of parts) {
    for (const raw of numbersIn(part.text)) {
      if (!numberValues(raw).some((value) => knownNumbers.has(value))) {
        report({ token: raw, kind: "number", where: part.where });
      }
    }

    const words = wordsIn(part.text);
    const lowerCaseHere = new Set(words.filter(({ word }) => word === word.toLowerCase()).map(({ word }) => fold(word)));
    const titleCase = part.isTitle === true && isTitleCase(words);

    for (const { word, sentenceStart } of words) {
      if (!hasUpper(word) || word.length < 2) continue;
      const capitalized = isCapitalized(word);
      // An acronym or a camel-case name is never excused by its position; a plain capitalized word is.
      if (capitalized && (sentenceStart || titleCase)) continue;
      const forms = variants(word);
      if (COMMON_CAPITALIZED.has(fold(word))) continue;
      if (forms.some((form) => knownWords.has(form) || lowerCaseHere.has(form))) continue;
      report({ token: word, kind: "proper_noun", where: part.where });
    }
  }
  return found;
}
