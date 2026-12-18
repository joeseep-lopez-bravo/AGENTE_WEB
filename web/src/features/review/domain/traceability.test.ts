import { describe, expect, it } from "vitest";
import { buildTraceability } from "./traceability";
import { makeCompleted, makeRequest, makeTestCase } from "../../../test/builders";

describe("buildTraceability (W-13)", () => {
  it("builds one row for the story and one per criterion", () => {
    const { rows } = buildTraceability(makeRequest(), makeCompleted());
    expect(rows.map((row) => row.key)).toEqual(["story", "AC-1", "AC-2"]);
  });

  it("links test cases to rows through their source references", () => {
    const { rows } = buildTraceability(makeRequest(), makeCompleted());
    const byKey = Object.fromEntries(rows.map((row) => [row.key, row]));
    expect(byKey["AC-1"]?.testCaseIds).toEqual(["TC-001", "TC-002", "TC-003"]);
    expect(byKey["story"]?.testCaseIds).toEqual(["TC-003"]);
    expect(byKey["AC-1"]?.status).toBe("covered");
    expect(byKey["AC-1"]?.flagged).toBe(false);
  });

  it("flags a criterion with a declared gap and no cases", () => {
    const trace = buildTraceability(makeRequest(), makeCompleted());
    const ac2 = trace.rows.find((row) => row.key === "AC-2");
    expect(ac2).toMatchObject({ status: "gap_declared", flagged: true, testCaseIds: [] });
    expect(ac2?.gapReasons).toEqual(["Contradiction unresolved."]);
    expect(trace.flaggedCount).toBe(1);
  });

  it("flags an uncovered criterion that has no declared gap either", () => {
    const trace = buildTraceability(makeRequest(), makeCompleted({ coverageGaps: [] }));
    const ac2 = trace.rows.find((row) => row.key === "AC-2");
    expect(ac2).toMatchObject({ status: "uncovered", flagged: true });
  });

  it("does not flag the story row while criteria exist, but does when there are none", () => {
    const withCriteria = buildTraceability(
      makeRequest(),
      makeCompleted({ testCases: [makeTestCase("TC-001")], coverageGaps: [] }),
    );
    const story = withCriteria.rows.find((row) => row.key === "story");
    expect(story).toMatchObject({ status: "uncovered", flagged: false });

    const noCriteria = buildTraceability(
      makeRequest({ acceptanceCriteria: [] }),
      makeCompleted({ testCases: [], coverageGaps: [] }),
    );
    expect(noCriteria.rows).toHaveLength(1);
    expect(noCriteria.rows[0]).toMatchObject({ key: "story", flagged: true });
  });

  it("reports test cases that point at no row", () => {
    const orphan = makeTestCase("TC-009", { sourceRefs: [{ kind: "acceptance_criterion", id: "AC-9" }] });
    const trace = buildTraceability(makeRequest(), makeCompleted({ testCases: [orphan] }));
    expect(trace.unlinkedTestCaseIds).toEqual(["TC-009"]);
  });

  it("lists a case once per row even when it references the same row twice", () => {
    const twice = makeTestCase("TC-001", {
      sourceRefs: [
        { kind: "acceptance_criterion", id: "AC-1" },
        { kind: "acceptance_criterion", id: "AC-1" },
      ],
    });
    const trace = buildTraceability(makeRequest(), makeCompleted({ testCases: [twice] }));
    expect(trace.rows.find((row) => row.key === "AC-1")?.testCaseIds).toEqual(["TC-001"]);
  });

  it("W-13: keeps a declared gap that points at no row, such as the context, so it is not lost", () => {
    const gaps = [
      { sourceRef: { kind: "context" as const }, reason: "Context is vague." },
      { sourceRef: { kind: "acceptance_criterion" as const, id: "AC-2" }, reason: "Contradiction unresolved." },
    ];
    const trace = buildTraceability(makeRequest(), makeCompleted({ coverageGaps: gaps }));
    expect(trace.unlinkedGaps).toEqual([{ sourceRef: { kind: "context" }, reason: "Context is vague." }]);
    expect(trace.rows.find((row) => row.key === "AC-2")?.gapReasons).toEqual(["Contradiction unresolved."]);
  });
});
