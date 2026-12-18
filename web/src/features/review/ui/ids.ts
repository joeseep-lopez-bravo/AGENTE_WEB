/** Builds a stable kebab-case `data-test-id` from its parts: `testId("finding", "F-001", "approve")` -> `finding-f-001-approve`. */
export function testId(...parts: readonly (string | number)[]): string {
  return parts
    .join("-")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
