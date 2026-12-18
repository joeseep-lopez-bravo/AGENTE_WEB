import { describe, expect, it } from "vitest";
import type { Finding } from "@contract";
import { makeCompleted, makeRequest } from "../../../test/builders";
import {
  buildQuoteContext,
  buildVerdict,
  findingStatement,
  formatReviewProgress,
  sortFindingsBySeverity,
} from "./resultSummary";

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "F-001",
    severity: "major",
    category: "incomplete",
    sourceRef: { kind: "story" },
    quote: "discounts applied at checkout",
    explanation: "Rounding is not defined.",
    ...overrides,
  };
}

describe("W-09: buildVerdict", () => {
  it("W-09: gives a short plain-language verdict and one explanatory sentence per assessment", () => {
    expect(buildVerdict("ready")).toMatchObject({ label: "Listo para probar", tone: "positive" });
    expect(buildVerdict("needs_changes")).toMatchObject({
      label: "Necesita ajustes antes de probar",
      tone: "warning",
    });
    expect(buildVerdict("not_testable")).toMatchObject({
      label: "No se puede probar todavía",
      tone: "negative",
    });
    for (const assessment of ["ready", "needs_changes", "not_testable"] as const) {
      const verdict = buildVerdict(assessment);
      expect(verdict.explanation.length).toBeGreaterThan(20);
      expect(verdict.explanation).toMatch(/\.$/);
    }
  });

  it("W-09: always labels the result as a proposal pending human review", () => {
    for (const assessment of ["ready", "needs_changes", "not_testable"] as const) {
      expect(buildVerdict(assessment).proposalNotice).toMatch(/propuesta.*revisión humana/i);
    }
  });
});

describe("W-10: findings sorted by severity", () => {
  it("W-10: puts blockers first, then major, then minor, keeping the original order within a severity", () => {
    const findings = [
      finding({ id: "F-001", severity: "minor" }),
      finding({ id: "F-002", severity: "major" }),
      finding({ id: "F-003", severity: "blocker" }),
      finding({ id: "F-004", severity: "minor" }),
      finding({ id: "F-005", severity: "blocker" }),
      finding({ id: "F-006", severity: "major" }),
    ];
    expect(sortFindingsBySeverity(findings).map((item) => item.id)).toEqual([
      "F-003",
      "F-005",
      "F-002",
      "F-006",
      "F-001",
      "F-004",
    ]);
  });

  it("W-10: does not mutate the input and works on an empty list", () => {
    const findings = Object.freeze([finding({ severity: "minor" }), finding({ id: "F-002", severity: "blocker" })]);
    expect(sortFindingsBySeverity(findings)[0]?.id).toBe("F-002");
    expect(findings[0]?.id).toBe("F-001");
    expect(sortFindingsBySeverity([])).toEqual([]);
  });
});

describe("W-16: review progress line", () => {
  it("W-16: reads 'N de M revisados'", () => {
    expect(formatReviewProgress({ decided: 3, total: 20 })).toBe("3 de 20 revisados");
    expect(formatReviewProgress({ decided: 0, total: 6 })).toBe("0 de 6 revisados");
    expect(formatReviewProgress({ decided: 1, total: 1 })).toBe("1 de 1 revisados");
  });

  it("W-16: says there is nothing to review when the response has no items", () => {
    expect(formatReviewProgress({ decided: 0, total: 0 })).toBe("No hay elementos para revisar");
  });
});

describe("W-10: short statement of a finding", () => {
  it("W-10: uses the explanation, with whitespace collapsed", () => {
    expect(findingStatement(finding({ explanation: "  Rounding   is\nnot defined. " }))).toBe(
      "Rounding is not defined.",
    );
  });

  it("W-10: truncates a long explanation at a word boundary and marks it", () => {
    const explanation = "The rule says members get a discount but never states whether it applies before or after taxes and shipping costs are added to the order total.";
    const statement = findingStatement(finding({ explanation }), 60);
    expect(statement.length).toBeLessThanOrEqual(60);
    expect(statement.endsWith("…")).toBe(true);
    expect(explanation.startsWith(statement.slice(0, -1))).toBe(true);
    expect(statement.slice(0, -1)).toMatch(/\S$/);
    expect(explanation.charAt(statement.length - 1)).toBe(" ");
  });

  it("W-10: cuts a single very long word instead of overflowing", () => {
    const statement = findingStatement(finding({ explanation: "x".repeat(300) }), 50);
    expect(statement).toHaveLength(50);
    expect(statement.endsWith("…")).toBe(true);
  });

  it("W-10: does not touch a statement that fits exactly", () => {
    const explanation = "a".repeat(110);
    expect(findingStatement(finding({ explanation }))).toBe(explanation);
  });
});

describe("AC-W6: source excerpt with the quote highlighted", () => {
  it("AC-W6: returns the whole source and the highlighted segments when the source is short", () => {
    const request = makeRequest();
    const result = buildQuoteContext(request, finding({
      sourceRef: { kind: "acceptance_criterion", id: "AC-1" },
      quote: "gold MEMBERS get 15%",
    }));
    expect(result).toEqual({
      status: "found",
      sourceLabel: "AC-1",
      segments: { before: "", match: "Gold members get 15%", after: " off." },
      leadingEllipsis: false,
      trailingEllipsis: false,
    });
  });

  it("AC-W6: shows a window around the quote in a long source, without cutting words", () => {
    const filler = "palabra ".repeat(100);
    const story = `${filler}La cuenta se bloquea tras varios intentos fallidos. ${filler}`;
    const result = buildQuoteContext(makeRequest({ story }), finding({
      quote: "se bloquea tras varios intentos",
    }), { contextChars: 40 });
    expect(result.status).toBe("found");
    if (result.status !== "found") {
      return;
    }
    expect(result.segments.match).toBe("se bloquea tras varios intentos");
    expect(result.leadingEllipsis).toBe(true);
    expect(result.trailingEllipsis).toBe(true);
    expect(result.segments.before.length).toBeLessThanOrEqual(40);
    expect(result.segments.after.length).toBeLessThanOrEqual(40);
    expect(result.segments.before.startsWith("palabra") || result.segments.before.startsWith("La")).toBe(true);
    expect(result.segments.after.endsWith("palabra") || result.segments.after.endsWith(".")).toBe(true);
    expect(story).toContain(`${result.segments.before}${result.segments.match}${result.segments.after}`);
  });

  it("AC-W6: reports a quote that is not in its source and still gives the beginning of the source", () => {
    const result = buildQuoteContext(makeRequest(), finding({
      sourceRef: { kind: "acceptance_criterion", id: "AC-1" },
      quote: "something the author never wrote",
    }));
    expect(result).toMatchObject({
      status: "quote_not_found",
      sourceLabel: "AC-1",
      excerpt: "Gold members get 15% off.",
      truncated: false,
    });
    expect(result.status === "quote_not_found" && result.message).toMatch(/no se pudo ubicar la cita/i);
  });

  it("AC-W6: truncates the excerpt of a long source when the quote is missing", () => {
    const result = buildQuoteContext(makeRequest({ story: "abc ".repeat(500) }), finding({ quote: "zzz" }), {
      contextChars: 40,
    });
    expect(result.status === "quote_not_found" && result.truncated).toBe(true);
    expect(result.status === "quote_not_found" && result.excerpt.length).toBeLessThanOrEqual(80);
  });

  it("AC-W6: reports a source that does not exist in the submitted request", () => {
    const result = buildQuoteContext(makeRequest(), finding({ sourceRef: { kind: "acceptance_criterion", id: "AC-9" } }));
    expect(result).toMatchObject({ status: "source_missing", sourceLabel: "AC-9" });
    expect(result.status === "source_missing" && result.message).toMatch(/AC-9/);
  });

  it("AC-W6: works with the findings of a response", () => {
    const response = makeCompleted();
    const [first] = response.findings;
    expect(first).toBeDefined();
    expect(first && buildQuoteContext(makeRequest(), first).status).toBe("found");
  });
});
