/**
 * What is left of the credential detector. It no longer gates anything the user writes (product decision: the application
 * works with test data, so passwords, keys and tokens in a story, an answer or a context are allowed everywhere). It is used
 * for ONE thing: the output check of the web execution, which refuses a step where the model types a literal that looks like
 * a credential instead of the `{{name}}` placeholder of the test data (the values of the run's test data never reach the model).
 */

// Credentials with a recognizable shape.
const STRUCTURED_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{12,}/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/i,
  /\bAuthorization:\s*Basic\s+[A-Za-z0-9+/=]{16,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bxox[abp]-[A-Za-z0-9-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\./,
  /:\/\/[^\s/:@]+:[^\s/@]{3,}@/,
];

const KEYWORD_ASSIGNMENT =
  /(?:password|passwd|pwd|secret|token|api[_-]?key|contrase[ñn]a|clave)["']?\s*(?:[:=]|\s(?:is|es)\s)\s*["']?([^\s"']{8,})/gi;

// A keyword followed by a value is only treated as a credential when the value looks like one:
// plain words ("required", "minimum") and "8-characters" style requirements are ordinary acceptance criteria.
// A `{{name}}` placeholder is a reference to test data supplied at run time, never a secret itself.
function looksLikeSecretValue(value: string): boolean {
  if (/^\d+[-+]?[a-z]+$/i.test(value)) return false;
  if (/^\{\{[a-z][a-z0-9_]{0,31}\}\}[.,;)]*$/i.test(value)) return false;
  return /[A-Za-z]/.test(value) && /[^A-Za-z]/.test(value);
}

export function containsCredential(text: string): boolean {
  if (STRUCTURED_PATTERNS.some((pattern) => pattern.test(text))) return true;
  return [...text.matchAll(KEYWORD_ASSIGNMENT)].some((match) => looksLikeSecretValue(match[1] ?? ""));
}
