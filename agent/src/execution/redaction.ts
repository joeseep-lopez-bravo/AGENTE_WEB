import type { TestCase } from "../contract/index.js";
import { INTERACTIVE_ROLES } from "./observation.js";

export const REDACTED = "[redacted]";

/**
 * The shortest test data value that is masked inside free text (a reason, a driver message, a title, a heading, a
 * URL). A shorter value (`1`, `a`, `OK`) is a piece of every other word, so replacing it would corrupt the page text
 * the agent has to read and click ("Reset App State" would become "Reset [redacted]pp St[redacted]te").
 */
export const MIN_FREE_TEXT_LENGTH = 4;
const MIN_MASKED_LENGTH = MIN_FREE_TEXT_LENGTH;

export interface Redactor {
  /**
   * Replaces test data values (and their URL-encoded form) with "[redacted]" in free text: only values of
   * `MIN_FREE_TEXT_LENGTH` characters or more, and never inside a phrase of `keep` (see the rule below).
   */
  redact(text: string, keep?: readonly string[]): string;
  /**
   * Applies the rule to every string inside a JSON-like value, returning a copy. The targets found in the value
   * (a step's `target`, the target a `description` names) are kept as they are, and so is the text built from them.
   */
  redactDeep<T>(value: T): T;
  /**
   * The page text the model reads (one line per element): the value of a typed field (`= "..."`) is masked at any
   * length; the name of a link, button, field or clickable is never touched; the rest is free text.
   */
  redactObservation(text: string): string;
  /** For prose sent to a model: a value of 4 or more characters becomes "(test data <name>)". */
  mask(text: string): string;
  /** `mask` over the human text of a case. */
  maskCase(testCase: TestCase): TestCase;
}

/** The target a step description names: `Click link "Logout"`, `Fill label "User" with "{{user}}"`, ... */
const DESCRIPTION_TARGETS: readonly RegExp[] = [
  /^Click \S+ "(.*)"(?: #\d+)?$/,
  /^Fill \S+ "(.*)"(?: #\d+)? with ".*"$/,
  /^Select ".*" in \S+ "(.*)"(?: #\d+)?$/,
  /^Expect \S+ "(.*)"(?: #\d+)? to be visible$/,
  /^Expect \S+ "(.*)"(?: #\d+)? to contain ".*"$/,
];
const FILL_DESCRIPTION = /^(Fill .* with ")(.*)(")$/;
const SELECT_DESCRIPTION = /^(Select ")(.*?)(" in .*)$/;
const TYPED_SUFFIX = /^(.*) = ("(?:[^"\\]|\\.)*")((?: \(x\d+\))?)$/;
const ELEMENT_LINE = /^- ([A-Za-z]+) "((?:[^"\\]|\\.)*)"/;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The name a step description points at, or undefined when the text is not a step description. */
function targetOfDescription(text: string): string | undefined {
  for (const pattern of DESCRIPTION_TARGETS) {
    const found = pattern.exec(text)?.[1];
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Every element name a value points at: `target` objects and step descriptions, wherever they are in it. */
function collectKeep(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectKeep(item, into);
    return;
  }
  if (!isRecord(value)) return;
  const target = value["target"];
  if (isRecord(target)) {
    for (const key of ["name", "label", "text"] as const) {
      const text = target[key];
      if (typeof text === "string" && text !== "") into.add(text);
    }
  }
  for (const key of ["description", "expected"] as const) {
    const text = value[key];
    if (typeof text === "string") {
      const named = targetOfDescription(text);
      if (named !== undefined && named !== "") into.add(named);
    }
  }
  for (const item of Object.values(value)) collectKeep(item, into);
}

/**
 * What a test data value may be replaced in, and what it never is (the "[redacted]" click bug).
 *
 * A value is replaced where it can be a typed value or an echo of one: the value a step types (`fill`, `select`), the
 * value shown in a field of the page (`textbox "Name" = "value"`), and free text (a reason, a driver message, a title,
 * a heading, a URL) when the value has `MIN_FREE_TEXT_LENGTH` characters or more.
 *
 * It is never replaced in the target of a step (the role and name, the label or the text of the element a step clicks,
 * fills or checks), in the name of an interactive element of the observation, or in the step description built from
 * those: that is page text, not data. A secret that equals a UI word ("Logout") would otherwise turn the target into
 * "[redacted]", the browser would look for that literal text and the step could never work.
 */
function replaceSecrets(text: string, secrets: readonly string[], keep: readonly string[]): string {
  if (secrets.length === 0 || text === "") return text;
  const protectedRanges: Array<[number, number]> = [];
  for (const phrase of new Set(keep)) {
    if (phrase === "") continue;
    for (let at = text.indexOf(phrase); at !== -1; at = text.indexOf(phrase, at + 1)) protectedRanges.push([at, at + phrase.length]);
  }
  let out = "";
  let position = 0;
  while (position < text.length) {
    // `secrets` is sorted from the longest, so the first that matches is the longest at this position.
    const secret = secrets.find((candidate) => text.startsWith(candidate, position));
    const end = secret === undefined ? 0 : position + secret.length;
    if (secret !== undefined && !protectedRanges.some(([from, to]) => from <= position && end <= to)) {
      out += REDACTED;
      position = end;
    } else {
      out += text[position];
      position += 1;
    }
  }
  return out;
}

/**
 * Keeps test data values out of everything that leaves the runner (X-27): ICA requests, events, results.
 * The runner substitutes values only right before `driver.perform`; this is the safety net for every place a value
 * could come back, such as a driver message or a page snapshot taken after typing. See `replaceSecrets` for the rule.
 */
export function createRedactor(testData: Readonly<Record<string, string>>): Redactor {
  const entries = Object.entries(testData)
    .filter(([, value]) => value.length > 0)
    .sort(([, left], [, right]) => right.length - left.length);

  const sortedLongestFirst = (values: readonly string[]) => [...new Set(values)].sort((left, right) => right.length - left.length);
  /** Typed positions: any length. */
  const typedSecrets = sortedLongestFirst(entries.flatMap(([, value]) => [value, encodeURIComponent(value)]));
  /** Free text: values long enough not to be a piece of every word. */
  const freeSecrets = typedSecrets.filter((secret) => secret.length >= MIN_FREE_TEXT_LENGTH);

  const redact = (text: string, keep: readonly string[] = []): string => replaceSecrets(text, freeSecrets, keep);
  const redactTyped = (text: string): string => replaceSecrets(text, typedSecrets, []);

  const mask = (text: string): string =>
    entries.reduce(
      (current, [name, value]) =>
        value.length < MIN_MASKED_LENGTH ? current : current.split(value).join(`(test data ${name})`),
      text,
    );

  /** A step description: the typed value is masked at any length, the target it names is kept. */
  const redactDescription = (text: string, keep: readonly string[]): string => {
    const fill = FILL_DESCRIPTION.exec(text);
    if (fill !== null) return `${redact(fill[1]!, keep)}${redactTyped(fill[2]!)}${fill[3]!}`;
    const select = SELECT_DESCRIPTION.exec(text);
    if (select !== null) return `${select[1]!}${redactTyped(select[2]!)}${redact(select[3]!, keep)}`;
    return redact(text, keep);
  };

  const redactNode = (value: unknown, keep: readonly string[], key: string | undefined, parent: Record<string, unknown> | undefined): unknown => {
    if (typeof value === "string") {
      if (key === "description" || key === "expected") return redactDescription(value, keep);
      // The value a fill or select types is typed data, whatever its length.
      if (key === "value" && parent !== undefined && (parent["action"] === "fill" || parent["action"] === "select")) return redactTyped(value);
      return redact(value, keep);
    }
    if (Array.isArray(value)) return value.map((item) => redactNode(item, keep, undefined, undefined));
    if (isRecord(value)) {
      // The target of a step is page text: it is copied as it is.
      return Object.fromEntries(
        Object.entries(value).map(([name, item]) => [name, name === "target" && isRecord(item) ? item : redactNode(item, keep, name, value)]),
      );
    }
    return value;
  };

  const redactDeep = <T>(value: T): T => {
    if (typedSecrets.length === 0) return value;
    const keep = new Set<string>();
    collectKeep(value, keep);
    return redactNode(value, [...keep], undefined, undefined) as T;
  };

  const redactObservationLine = (line: string): string => {
    const typed = TYPED_SUFFIX.exec(line);
    const head = typed === null ? line : typed[1]!;
    const element = ELEMENT_LINE.exec(head);
    const isClickable = element !== null && (INTERACTIVE_ROLES.has(element[1]!.toLowerCase()) || element[1] === "text");
    const safeHead = redact(head, isClickable ? [element![2]!] : []);
    return typed === null ? safeHead : `${safeHead} = ${redactTyped(typed[2]!)}${typed[3]!}`;
  };

  const redactObservation = (text: string): string =>
    typedSecrets.length === 0 ? text : text.split("\n").map(redactObservationLine).join("\n");

  /**
   * `mask` over the human text of a case, for the model. The Gherkin lists are left out: the usual fields are derived
   * from them, and the Examples table holds the person's values, which never go to a model (G-14, X-27).
   */
  const maskCase = (testCase: TestCase): TestCase => {
    const { gherkin: _gherkin, ...rest } = testCase;
    return {
      ...rest,
      title: mask(testCase.title),
      preconditions: testCase.preconditions.map(mask),
      testData: testCase.testData.map(mask),
      steps: testCase.steps.map(mask),
      expectedResult: testCase.expectedResult === null ? null : mask(testCase.expectedResult),
    };
  };

  return { redact, redactDeep, redactObservation, mask, maskCase };
}
