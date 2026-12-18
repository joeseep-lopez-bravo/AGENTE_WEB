import type { ReviewRequest, SourceRef } from "@contract";

/** Half-open range `[start, end)` of UTF-16 offsets into the ORIGINAL text. */
export interface QuoteMatch {
  readonly start: number;
  readonly end: number;
}

interface Normalized {
  readonly text: string;
  /** For each normalized UTF-16 unit, the original offset where it starts. */
  readonly starts: number[];
  /** For each normalized UTF-16 unit, the original offset where it ends. */
  readonly ends: number[];
}

const SINGLE_QUOTES = new Set(["'", "\u2018", "\u2019", "\u201A", "\u201B", "\u2032", "`", "\u00B4"]);
const DOUBLE_QUOTES = new Set([
  '"',
  "\u201C",
  "\u201D",
  "\u201E",
  "\u201F",
  "\u00AB",
  "\u00BB",
  "\u2033",
  "\u2039",
  "\u203A",
]);
const WHITESPACE = /^\s$/u;

function normalizeChar(char: string): string {
  if (SINGLE_QUOTES.has(char)) {
    return "'";
  }
  if (DOUBLE_QUOTES.has(char)) {
    return '"';
  }
  return char.toLowerCase();
}

/**
 * Lowercases, maps quote characters to one canonical form and collapses every
 * whitespace run to one space, keeping a map back to the original offsets.
 */
function normalize(text: string): Normalized {
  let out = "";
  const starts: number[] = [];
  const ends: number[] = [];
  let index = 0;
  let pendingSpaceStart = -1;

  const push = (value: string, start: number, end: number) => {
    out += value;
    for (let unit = 0; unit < value.length; unit += 1) {
      starts.push(start);
      ends.push(end);
    }
  };

  for (const char of text) {
    const start = index;
    index += char.length;
    if (WHITESPACE.test(char)) {
      if (pendingSpaceStart === -1) {
        pendingSpaceStart = start;
      }
      continue;
    }
    if (pendingSpaceStart !== -1) {
      push(" ", pendingSpaceStart, start);
      pendingSpaceStart = -1;
    }
    push(normalizeChar(char), start, index);
  }
  if (pendingSpaceStart !== -1) {
    push(" ", pendingSpaceStart, index);
  }
  return { text: out, starts, ends };
}

/**
 * Finds a quote in a source text, tolerating differences in case, whitespace
 * (including line breaks) and quote characters (straight, curly, guillemets).
 * Returns the first match as offsets into the original text, or `null`.
 */
export function findQuote(source: string, quote: string): QuoteMatch | null {
  const needle = normalize(quote).text.trim();
  if (needle.length === 0) {
    return null;
  }
  const haystack = normalize(source);
  const at = haystack.text.indexOf(needle);
  if (at === -1) {
    return null;
  }
  const start = haystack.starts[at];
  const end = haystack.ends[at + needle.length - 1];
  if (start === undefined || end === undefined) {
    return null;
  }
  return { start, end };
}

export interface HighlightSegments {
  readonly before: string;
  readonly match: string;
  readonly after: string;
}

/** Splits a text around a match, so the UI renders each part as plain text. */
export function splitAroundMatch(source: string, match: QuoteMatch): HighlightSegments {
  return {
    before: source.slice(0, match.start),
    match: source.slice(match.start, match.end),
    after: source.slice(match.end),
  };
}

/**
 * The submitted text a source reference points to, or `null` when it does not
 * exist in the request (for example a criterion id that was never submitted).
 */
export function resolveSourceText(request: ReviewRequest, ref: SourceRef): string | null {
  switch (ref.kind) {
    case "story":
      return request.story;
    case "context":
      return request.context ?? null;
    case "acceptance_criterion": {
      const criterion = request.acceptanceCriteria.find((item) => item.id === ref.id);
      return criterion === undefined ? null : criterion.text;
    }
  }
}

export interface QuoteLocation {
  /** The submitted text the quote was searched in, or `null` if the source is missing. */
  readonly sourceText: string | null;
  readonly match: QuoteMatch | null;
}

/** Locates a finding's quote in the text its source reference points to. */
export function locateQuote(request: ReviewRequest, ref: SourceRef, quote: string): QuoteLocation {
  const sourceText = resolveSourceText(request, ref);
  if (sourceText === null) {
    return { sourceText: null, match: null };
  }
  return { sourceText, match: findQuote(sourceText, quote) };
}
