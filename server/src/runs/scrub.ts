/**
 * Removes test data values from anything a run produces (X-27). The agent already redacts what it returns; this is
 * the server's own safety net, applied to every event and result before it is stored, so a value can never reach a
 * response or a log even if a lower layer slips.
 */
export const REDACTED = "[redacted]";

export interface Scrubber {
  scrub<T>(value: T): T;
}

export function createScrubber(values: readonly string[]): Scrubber {
  const secrets = [...new Set(values.filter((value) => value.length > 0).flatMap((value) => [value, encodeURIComponent(value)]))].sort(
    (left, right) => right.length - left.length,
  );
  const scrubText = (text: string): string => secrets.reduce((current, secret) => current.split(secret).join(REDACTED), text);

  function scrub<T>(value: T): T {
    if (secrets.length === 0) return value;
    if (typeof value === "string") return scrubText(value) as T;
    if (Array.isArray(value)) return value.map((item) => scrub(item)) as T;
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrub(item)])) as T;
    }
    return value;
  }
  return { scrub };
}
