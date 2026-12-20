import { createRedactor } from "@hackaton/qa-agent";

/**
 * Removes test data values from anything a run produces (X-27). The agent already redacts what it returns; this is
 * the server's own safety net, applied to every event and result before it is stored, so a value can never reach a
 * response or a log even if a lower layer slips.
 *
 * It applies the SAME rule as the agent (it is the agent's redactor, not a copy): a value is replaced where it can be
 * typed data or an echo of it (the value a step types, free text of 4 or more characters), and never in the target of
 * a step (the name, label or text of the element a step clicks, fills or checks) or in the description built from it.
 * A value that equals a page word such as "Logout" must not turn a click target into "[redacted]".
 */
export const REDACTED = "[redacted]";

export interface Scrubber {
  scrub<T>(value: T): T;
}

export function createScrubber(values: readonly string[]): Scrubber {
  const redactor = createRedactor(Object.fromEntries(values.map((value, index) => [`value${index}`, value])));
  return { scrub: <T>(value: T): T => redactor.redactDeep(value) };
}
