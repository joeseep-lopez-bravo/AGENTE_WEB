import type { TestCase } from "../contract/index.js";

export const REDACTED = "[redacted]";
const MIN_MASKED_LENGTH = 3;

export interface Redactor {
  /** Replaces every test data value (and its URL-encoded form) with "[redacted]". Any length. */
  redact(text: string): string;
  /** Applies `redact` to every string inside a JSON-like value, returning a copy. */
  redactDeep<T>(value: T): T;
  /** For prose sent to a model: a value of 3 or more characters becomes "(test data <name>)". */
  mask(text: string): string;
  /** `mask` over the human text of a case. */
  maskCase(testCase: TestCase): TestCase;
}

/**
 * Keeps test data values out of everything that leaves the runner (X-27): ICA requests, events, results.
 * The runner substitutes values only right before `driver.perform`; this is the safety net for every place a value
 * could come back, such as a driver message or a page snapshot taken after typing.
 */
export function createRedactor(testData: Readonly<Record<string, string>>): Redactor {
  const entries = Object.entries(testData)
    .filter(([, value]) => value.length > 0)
    .sort(([, left], [, right]) => right.length - left.length);

  const secrets = [...new Set(entries.flatMap(([, value]) => [value, encodeURIComponent(value)]))].sort(
    (left, right) => right.length - left.length,
  );

  const redact = (text: string): string => secrets.reduce((current, secret) => current.split(secret).join(REDACTED), text);

  const mask = (text: string): string =>
    entries.reduce(
      (current, [name, value]) =>
        value.length < MIN_MASKED_LENGTH ? current : current.split(value).join(`(test data ${name})`),
      text,
    );

  const redactDeep = <T>(value: T): T => {
    if (typeof value === "string") return redact(value) as T;
    if (Array.isArray(value)) return value.map((item) => redactDeep(item)) as T;
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactDeep(item)])) as T;
    }
    return value;
  };

  const maskCase = (testCase: TestCase): TestCase => ({
    ...testCase,
    title: mask(testCase.title),
    preconditions: testCase.preconditions.map(mask),
    testData: testCase.testData.map(mask),
    steps: testCase.steps.map(mask),
    expectedResult: testCase.expectedResult === null ? null : mask(testCase.expectedResult),
  });

  return { redact, redactDeep, mask, maskCase };
}
