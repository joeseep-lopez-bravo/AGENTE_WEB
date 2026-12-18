import { describe, expect, it } from "vitest";
import { findQuote, locateQuote, resolveSourceText, splitAroundMatch } from "./quoteMatcher";
import { makeRequest } from "../../../test/builders";

function slice(source: string, quote: string): string | null {
  const match = findQuote(source, quote);
  return match === null ? null : source.slice(match.start, match.end);
}

describe("findQuote", () => {
  it("finds an exact quote with offsets", () => {
    const source = "Gold members get 15% off orders.";
    expect(findQuote(source, "get 15% off")).toEqual({ start: 13, end: 24 });
  });

  it("ignores case", () => {
    expect(slice("Tras varios intentos fallidos la cuenta se bloquea.", "TRAS VARIOS INTENTOS")).toBe(
      "Tras varios intentos",
    );
  });

  it("collapses whitespace and returns offsets into the ORIGINAL text", () => {
    const source = "Start.  The   user\n\n  signs   in  quickly. End.";
    const match = findQuote(source, "the user signs in quickly");
    expect(match).not.toBeNull();
    expect(slice(source, "the user signs in quickly")).toBe("The   user\n\n  signs   in  quickly");
  });

  it("tolerates whitespace around the quote itself", () => {
    expect(slice("abc def ghi", "  def\n")).toBe("def");
  });

  it("matches curly quotes against straight quotes in both directions", () => {
    expect(slice('Expires after "30 minutes" idle.', "Expires after \u201C30 minutes\u201D idle.")).toBe(
      'Expires after "30 minutes" idle.',
    );
    expect(slice("It\u2019s \u201Cfast\u201D now.", "It's \"fast\" now.")).toBe("It\u2019s \u201Cfast\u201D now.");
  });

  it("matches guillemets against straight quotes", () => {
    expect(slice("«Rápido» no es medible.", '"rápido" no es medible')).toBe("«Rápido» no es medible");
  });

  it("returns null when the quote is not in the source", () => {
    expect(findQuote("Gold members get 15% off.", "Silver members")).toBeNull();
  });

  it("returns null for an empty or whitespace-only quote", () => {
    expect(findQuote("anything", "")).toBeNull();
    expect(findQuote("anything", "  \n ")).toBeNull();
  });

  it("returns the first occurrence", () => {
    expect(findQuote("ab ab", "ab")).toEqual({ start: 0, end: 2 });
  });

  it("handles characters outside the BMP without shifting offsets", () => {
    const source = "Pay 💳 now, then confirm.";
    expect(slice(source, "then CONFIRM")).toBe("then confirm");
  });
});

describe("splitAroundMatch", () => {
  it("splits into before, match and after as plain strings", () => {
    const source = "one two three";
    const match = findQuote(source, "two");
    expect(match).not.toBeNull();
    if (match) {
      expect(splitAroundMatch(source, match)).toEqual({ before: "one ", match: "two", after: " three" });
    }
  });
});

describe("resolveSourceText and locateQuote", () => {
  const request = makeRequest({ context: "Some context." });

  it("resolves each kind of source reference", () => {
    expect(resolveSourceText(request, { kind: "story" })).toBe(request.story);
    expect(resolveSourceText(request, { kind: "acceptance_criterion", id: "AC-2" })).toBe(
      "Silver members get 5% off.",
    );
    expect(resolveSourceText(request, { kind: "context" })).toBe("Some context.");
  });

  it("returns null for a missing criterion, a missing id or an absent context", () => {
    expect(resolveSourceText(request, { kind: "acceptance_criterion", id: "AC-9" })).toBeNull();
    expect(resolveSourceText(request, { kind: "acceptance_criterion" })).toBeNull();
    expect(resolveSourceText(makeRequest(), { kind: "context" })).toBeNull();
  });

  it("locates a quote in the text its reference points to, and not in another one", () => {
    const found = locateQuote(request, { kind: "acceptance_criterion", id: "AC-1" }, "gold members");
    expect(found.sourceText).toBe("Gold members get 15% off.");
    expect(found.match).toEqual({ start: 0, end: 12 });

    const wrongSource = locateQuote(request, { kind: "acceptance_criterion", id: "AC-2" }, "gold members");
    expect(wrongSource.match).toBeNull();
    expect(wrongSource.sourceText).not.toBeNull();

    expect(locateQuote(request, { kind: "acceptance_criterion", id: "AC-9" }, "x")).toEqual({
      sourceText: null,
      match: null,
    });
  });
});
