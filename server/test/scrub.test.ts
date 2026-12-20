import { describe, expect, it } from "vitest";
import { createScrubber } from "../src/runs/scrub.js";

/**
 * The server's own safety net uses the agent's rule: values are removed from typed data and from free text of 4 or
 * more characters, and a click target (and the description built from it) is never rewritten.
 */
describe("scrub (X-27): the same rule as the agent", () => {
  const SECRET = "Zq7-SENTINEL-value";

  it("removes a long value everywhere it is text, including a URL-encoded copy", () => {
    const { scrub } = createScrubber([SECRET, "a b&c"]);
    const out = scrub({ observed: `Observed ${SECRET} and a%20b%26c`, nested: [{ reason: `typed ${SECRET}` }] });
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect(JSON.stringify(out)).not.toContain("a%20b%26c");
  });

  it("does not turn a click target into [redacted] when a value equals the element name", () => {
    const { scrub } = createScrubber(["Logout"]);
    const entry = {
      index: 2,
      action: "click",
      description: 'Click link "Logout"',
      reason: "Selecciono Logout.",
      status: "ok",
      step: { action: "click", advances: 1, target: { role: "link", name: "Logout" } },
    };
    expect(scrub(entry)).toEqual(entry);
    // A live event only has the description: the target is still read from it.
    const started = { type: "step_started", caseId: "TC-001", index: 2, advances: 1, action: "click", description: 'Click link "Logout"', reason: "Cierro la sesion." };
    expect(scrub(started)).toEqual(started);
  });

  it("still masks the value a fill types and keeps the field it goes to", () => {
    const { scrub } = createScrubber(["Username"]);
    const entry = {
      description: 'Fill label "Username" with "Username"',
      step: { action: "fill", advances: 1, target: { label: "Username" }, value: "Username" },
    };
    const out = scrub(entry);
    expect(out.step.target).toEqual({ label: "Username" });
    expect(out.step.value).toBe("[redacted]");
    expect(out.description).toBe('Fill label "Username" with "[redacted]"');
  });

  it("a one-letter or one-digit value does not corrupt unrelated words", () => {
    const { scrub } = createScrubber(["a", "1"]);
    expect(scrub({ observed: "Reset App State, step 1 of 3" })).toEqual({ observed: "Reset App State, step 1 of 3" });
  });

  it("returns the value untouched when there is nothing to hide", () => {
    const value = { a: ["b"] };
    expect(createScrubber([]).scrub(value)).toBe(value);
  });
});
