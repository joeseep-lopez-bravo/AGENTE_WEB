/** Text comparison for grounding: lowercase, no accents, only letters and digits, single spaces. */
export function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const MIN_WORD_LENGTH = 3;

/** Plural and singular read alike ("products" and "product", "productos" and "producto"): a trailing s is dropped. */
const stem = (word: string): string => (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word);
const stemmed = (text: string): string => text.split(" ").map(stem).join(" ");

/**
 * True when `candidate` is quoted from `haystack` (both already normalized): its words appear in the haystack as
 * a whole phrase, or every word of three letters or more appears in it. Singular and plural match (a trailing "s" is
 * ignored). A candidate with nothing to compare is not grounded.
 */
export function isQuotedFrom(rawCandidate: string, rawHaystack: string): boolean {
  if (rawCandidate === "") return false;
  const candidate = stemmed(rawCandidate);
  const haystack = stemmed(rawHaystack);
  if (` ${haystack} `.includes(` ${candidate} `)) return true;
  const words = candidate.split(" ").filter((word) => word.length >= MIN_WORD_LENGTH);
  if (words.length === 0) return false;
  const known = new Set(haystack.split(" "));
  return words.every((word) => known.has(word));
}
