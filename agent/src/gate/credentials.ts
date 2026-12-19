import type { ReviewRequest } from "../contract/index.js";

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

export type TextField = readonly [name: string, value: string | undefined];

/** Returns the names of the fields that look like they hold credentials, never their values. */
export function findCredentialFieldsIn(fields: readonly TextField[]): string[] {
  return fields.filter(([, value]) => value !== undefined && containsCredential(value)).map(([name]) => name);
}

/** Returns the names of the request fields that look like they hold credentials, never their values. */
export function findCredentialFields(request: ReviewRequest): string[] {
  const fields: TextField[] = [
    ["title", request.title],
    ["story", request.story],
    ["context", request.context],
    ...request.acceptanceCriteria.map(
      (criterion): TextField => [`acceptanceCriteria[${criterion.id}]`, criterion.text],
    ),
    ...(request.casesInput === undefined ? [] : casesInputFields(request.casesInput)),
    // Only an analysis sends them to the model; the other modes ignore the field.
    ...(request.mode === "analysis"
      ? (request.askedQuestions ?? []).map((text, index): TextField => [`askedQuestions[${index}]`, text])
      : []),
  ];
  return findCredentialFieldsIn(fields);
}

/** Every human-written text of the cases input: answers and comments are untrusted like the story. */
function casesInputFields(input: NonNullable<ReviewRequest["casesInput"]>): TextField[] {
  return [
    ...input.questions.flatMap((question): TextField[] => [
      [`questions[${question.id}].text`, question.text],
      [`questions[${question.id}].answer`, question.answer],
      [`questions[${question.id}].comment`, question.comment],
    ]),
    ...input.assumptions.flatMap((assumption): TextField[] => [
      [`assumptions[${assumption.id}].statement`, assumption.statement],
      [`assumptions[${assumption.id}].comment`, assumption.comment],
    ]),
    ...input.findings.flatMap((finding): TextField[] => [
      [`findings[${finding.id}].quote`, finding.quote],
      [`findings[${finding.id}].explanation`, finding.explanation],
      [`findings[${finding.id}].question`, finding.question],
    ]),
    ...input.openItems.map((item): TextField => [`openItems[${item.sourceId}]`, item.text]),
  ];
}
