import { describe, expect, it } from "vitest";
import { makeRequest } from "../../../test/builders";
import { importRequestJson } from "./input";
import { reviewRequestWithGherkin, reviewRequestWithModel } from "./models";

describe("the Gherkin box travels in the cases request only (G-01, AC-G2)", () => {
  const analysis = { ...makeRequest(), mode: "analysis" as const };
  const cases = { ...makeRequest(), mode: "cases" as const, casesInput: { closed: true, questions: [], findings: [], assumptions: [], openItems: [] } };

  it("off: the request is the very same object, so nothing changes byte for byte", () => {
    expect(reviewRequestWithGherkin(cases, false)).toBe(cases);
    expect(reviewRequestWithGherkin(analysis, false)).toBe(analysis);
    expect(JSON.stringify(reviewRequestWithGherkin(cases, false))).toBe(JSON.stringify(cases));
  });

  it("on: the cases request gets `gherkin: true`; an analysis or a review never does", () => {
    expect(reviewRequestWithGherkin(cases, true)).toEqual({ ...cases, gherkin: true });
    expect(reviewRequestWithGherkin(analysis, true)).toBe(analysis);
    const full = makeRequest();
    expect(reviewRequestWithGherkin(full, true)).toBe(full);
  });

  it("composes with the model choice in either order", () => {
    const a = reviewRequestWithGherkin(reviewRequestWithModel(cases, "m"), true);
    const b = reviewRequestWithModel(reviewRequestWithGherkin(cases, true), "m");
    expect(a).toEqual(b);
  });
});

describe("a request file may ask for the box", () => {
  const file = (extra: Record<string, unknown>) =>
    JSON.stringify({ title: "Sign in", story: "As a user I sign in.", acceptanceCriteria: [], language: "en", dataAuthorization: { classification: "synthetic" }, ...extra });

  it("reads `gherkin: true` apart from the story, which stays valid for the contract", () => {
    const result = importRequestJson(file({ gherkin: true }));
    expect(result.ok && result.gherkin).toBe(true);
    expect(result.ok && result.draft.title).toBe("Sign in");
    const off = importRequestJson(file({ gherkin: false }));
    expect(off.ok && off.gherkin).toBe(false);
  });

  it("a file without the field changes nothing, and a field that is not a boolean is refused without echoing it", () => {
    const plain = importRequestJson(file({}));
    expect(plain.ok && "gherkin" in plain).toBe(false);
    const bad = importRequestJson(file({ gherkin: "SECRET-VALUE" }));
    expect(bad.ok).toBe(false);
    expect(JSON.stringify(bad)).not.toContain("SECRET-VALUE");
  });
});
