/** Rules that make review rounds converge (CH-30 to CH-34). Free of Node APIs: the web app imports it too. */

/** CH-31: the most questions one analysis round may return. */
export const MAX_QUESTIONS_PER_ROUND = 5;

/** CH-33: from this round on, only a blocker finding may carry a question. */
export const BLOCKER_ONLY_FROM_ROUND = 3;

export const MAX_ROUND = 50;
export const MAX_ASKED_QUESTIONS = 100;
export const MAX_ASKED_QUESTION_LENGTH = 500;

/**
 * The headings of the block of human answers that the web application appends to the review context
 * (web/src/features/review/domain/clarifications.ts). The analysis prompt (CH-32) and the `converge` command
 * key on them: if the web changes a heading, change it here too.
 */
export const CLARIFICATIONS_HEADINGS = {
  es: "Aclaraciones de la persona responsable de la historia:",
  en: "Clarifications from the person responsible for the story:",
} as const;

// Short function words only. Negations ("no", "not", "sin"), modals ("must", "can") and interrogatives ("how",
// "cómo", "qué") stay: dropping them would make "Is it required?" and "Is it not required?", or "How is the
// account locked?" and "When is the account locked?", look identical.
const STOPWORDS: ReadonlySet<string> = new Set([
  // en
  "a", "an", "the", "of", "to", "in", "on", "at", "for", "by", "with", "and", "or", "is", "are", "was", "were",
  "be", "been", "do", "does", "did", "it", "its", "this", "that", "these", "those", "as", "from", "into", "will",
  "would", "there", "their", "they",
  // es
  "el", "la", "los", "las", "un", "una", "unos", "unas", "de", "del", "al", "en", "y", "o", "u", "se",
  "es", "son", "ser", "por", "para", "con", "lo", "su", "sus", "les", "le",
]);

// Naive plural stripping, applied to both sides of every comparison: "failures" and "failure" must match.
const stem = (word: string) => (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word);

/** The words of a question that carry meaning: lowercase, without accents or punctuation, without stopwords. */
export function questionTokens(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0 && !STOPWORDS.has(word))
    .map(stem);
}

/** Jaccard needs both sides to be a full match; containment needs a shorter side with enough words to mean something. */
const JACCARD_THRESHOLD = 0.8;
const CONTAINMENT_THRESHOLD = 0.9;
const MIN_WORDS_FOR_CONTAINMENT = 4;
const MAX_LENGTH_RATIO_FOR_CONTAINMENT = 2;

/**
 * Words that pick one case out of several: anything with a digit, and a capitalized word that does not open
 * the question (a tier, a channel, a product: "Gold", "SMS"). Two questions that differ in one of these are
 * different questions even when everything else is shared.
 */
function decisiveTokens(text: string): Set<string> {
  const decisive = new Set<string>();
  const words = text.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 0);
  words.forEach((word, index) => {
    if (/\d/.test(word) || (index > 0 && /^\p{Lu}/u.test(word))) {
      for (const token of questionTokens(word)) decisive.add(token);
    }
  });
  return decisive;
}

/**
 * True when two questions are an obvious repeat of each other (CH-34). The check is lexical and conservative:
 * it prefers missing a rephrase over rejecting a genuinely different question about the same topic.
 *
 * Two questions match when their word sets (see `questionTokens`) have a Jaccard index of at least 0.8, or when
 * at least 90% of the shorter one is contained in the longer one. Containment applies only when the shorter
 * question has 4 or more words and the longer one is at most twice its size: a short question inside a long
 * one is usually the long question narrowing it down. Even then they are not a repeat when the words that
 * differ include a number or a capitalized word that does not open the question (see `decisiveTokens`).
 *
 * Limits: it catches case, accent, punctuation, stopword and plural changes, and small additions or removals.
 * It does not catch a rewording with different words ("How long is the link valid?" against "What is the
 * validity period of the link?"), a translation, or a question that only asks the same thing indirectly. Those
 * are left to the prompt. A decisive word written in lowercase ("gold" for "Gold") is not recognized, so two
 * questions that differ only in that word can still match.
 */
export function areQuestionsSimilar(first: string, second: string): boolean {
  const a = new Set(questionTokens(first));
  const b = new Set(questionTokens(second));
  if (a.size === 0 || b.size === 0) return false;

  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;

  const jaccard = shared / (a.size + b.size - shared);
  const shorter = Math.min(a.size, b.size);
  const longer = Math.max(a.size, b.size);
  const similar =
    jaccard >= JACCARD_THRESHOLD ||
    (shorter >= MIN_WORDS_FOR_CONTAINMENT &&
      longer <= shorter * MAX_LENGTH_RATIO_FOR_CONTAINMENT &&
      shared / shorter >= CONTAINMENT_THRESHOLD);
  if (!similar) return false;

  const decisive = new Set([...decisiveTokens(first), ...decisiveTokens(second)]);
  for (const word of a) if (!b.has(word) && decisive.has(word)) return false;
  for (const word of b) if (!a.has(word) && decisive.has(word)) return false;
  return true;
}

/** The first already-asked question that `question` repeats, if any. */
export function findRepeatedQuestion(question: string, askedQuestions: readonly string[]): string | undefined {
  return askedQuestions.find((asked) => areQuestionsSimilar(question, asked));
}
