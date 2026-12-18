import { describe, expect, it } from "vitest";
import { fixturesEnabled, scenarioSelectorEnabled } from "./devFlags";

describe("fixturesEnabled", () => {
  it("is on only in a development run with the escenarios flag", () => {
    expect(fixturesEnabled(true, "?escenarios")).toBe(true);
    expect(fixturesEnabled(true, "")).toBe(false);
  });

  it("is never on in a production build, so the fixture service is unreachable there", () => {
    expect(fixturesEnabled(false, "?escenarios")).toBe(false);
    expect(fixturesEnabled(false, "")).toBe(false);
  });
});

describe("scenarioSelectorEnabled", () => {
  it("is off in a development run unless the developer asks for it in the URL", () => {
    expect(scenarioSelectorEnabled(true, "")).toBe(false);
    expect(scenarioSelectorEnabled(true, "?otro=1")).toBe(false);
  });

  it("is on in a development run when the URL carries the escenarios flag", () => {
    expect(scenarioSelectorEnabled(true, "?escenarios")).toBe(true);
    expect(scenarioSelectorEnabled(true, "?x=1&escenarios=1")).toBe(true);
  });

  it("is never on in a production build, even with the flag", () => {
    expect(scenarioSelectorEnabled(false, "?escenarios")).toBe(false);
  });
});
