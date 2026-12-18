import { describe, expect, it } from "vitest";
import { computeClosure, type ClosureInput } from "../src/contract/index.js";
import * as entryPoint from "../src/index.js";

const closed: ClosureInput = {
  questions: [
    { id: "Q-001", state: "answered" },
    { id: "Q-002", state: "not_applicable" },
  ],
  findings: [
    { id: "F-001", decision: "pending", verdict: "resolved", questionId: "Q-001" },
    { id: "F-002", decision: "rejected" },
    { id: "F-003", decision: "pending", questionId: "Q-002" },
  ],
  newProblems: [{ id: "N-001", severity: "minor" }],
  assumptions: [
    { id: "A-001", decision: "confirmed" },
    { id: "A-002", decision: "incorrect" },
  ],
};

const patch = (changes: Partial<ClosureInput>): ClosureInput => ({ ...closed, ...changes });

describe("computeClosure (CH-22)", () => {
  it("is exported from the package entry point", () => {
    expect(entryPoint.computeClosure).toBe(computeClosure);
  });

  it("is ready when every clause holds, and lists No aplica items as accepted limitations", () => {
    expect(computeClosure(closed)).toEqual({
      ready: true,
      missing: [],
      acceptedLimitations: [{ kind: "not_applicable_question", id: "Q-002", findingIds: ["F-003"] }],
    });
  });

  it("a review with no findings needs no verification", () => {
    const result = computeClosure({ questions: [], findings: [], newProblems: [], assumptions: [] });
    expect(result).toEqual({ ready: true, missing: [], acceptedLimitations: [] });
  });

  describe("pending questions block (not answered and not No aplica)", () => {
    it("blocks on an unanswered question and reports its id", () => {
      const result = computeClosure(patch({ questions: [...closed.questions, { id: "Q-003", state: "unanswered" }, { id: "Q-004", state: "unanswered" }] }));
      expect(result.ready).toBe(false);
      expect(result.missing).toEqual([{ kind: "pending_questions", count: 2, ids: ["Q-003", "Q-004"] }]);
    });

    it.each(["answered", "not_applicable"] as const)("does not block on a question that is %s", (state) => {
      expect(computeClosure(patch({ questions: [{ id: "Q-009", state }], findings: [] })).ready).toBe(true);
    });
  });

  describe("findings are closed when resolved, rejected by the human, or their question is No aplica", () => {
    const finding = (overrides: Record<string, unknown>) =>
      patch({ findings: [{ id: "F-010", decision: "pending", ...overrides } as ClosureInput["findings"][number]] });

    it.each([
      ["verified resolved", { verdict: "resolved" }, true],
      ["rejected by the human", { decision: "rejected" }, true],
      ["rejected by the human even when still open", { decision: "rejected", verdict: "still_open" }, true],
      ["its question is No aplica", { questionId: "Q-002" }, true],
      ["partially resolved", { verdict: "partially_resolved" }, false],
      ["still open", { verdict: "still_open" }, false],
      ["never verified and pending", {}, false],
      ["approved by the human but not resolved", { decision: "approved" }, false],
      ["approved by the human and still open", { decision: "approved", verdict: "still_open" }, false],
      ["its question was answered but nothing verified", { questionId: "Q-001" }, false],
      ["pointing to a question that does not exist", { questionId: "Q-099" }, false],
    ])("%s", (_name, overrides, isClosed) => {
      const result = computeClosure(finding(overrides));
      expect(result.ready).toBe(isClosed);
      if (!isClosed) {
        expect(result.missing).toEqual([{ kind: "open_findings", count: 1, ids: ["F-010"] }]);
      }
    });
  });

  describe("new problems", () => {
    const problems = (items: ClosureInput["newProblems"]) => computeClosure(patch({ newProblems: items }));

    it.each(["blocker", "major"] as const)("an open %s blocks", (severity) => {
      const result = problems([{ id: "N-001", severity }]);
      expect(result.ready).toBe(false);
      expect(result.missing).toEqual([{ kind: "open_new_problems", count: 1, ids: ["N-001"] }]);
    });

    it("a minor problem does not block", () => {
      expect(problems([{ id: "N-001", severity: "minor" }]).ready).toBe(true);
    });

    it("a major problem the human rejected does not block", () => {
      expect(problems([{ id: "N-001", severity: "major", decision: "rejected" }]).ready).toBe(true);
    });

    it.each(["pending", "approved"] as const)("a major problem with human decision %s blocks", (decision) => {
      expect(problems([{ id: "N-001", severity: "major", decision }]).ready).toBe(false);
    });
  });

  describe("assumptions", () => {
    it.each(["confirmed", "incorrect"] as const)("a %s assumption is decided", (decision) => {
      expect(computeClosure(patch({ assumptions: [{ id: "A-001", decision }] })).ready).toBe(true);
    });

    it("an undecided assumption blocks", () => {
      const result = computeClosure(patch({ assumptions: [...closed.assumptions, { id: "A-003", decision: "undecided" }] }));
      expect(result.ready).toBe(false);
      expect(result.missing).toEqual([{ kind: "undecided_assumptions", count: 1, ids: ["A-003"] }]);
    });
  });

  it("reports every missing group in a fixed order with the counts the UI needs", () => {
    const result = computeClosure({
      questions: [{ id: "Q-001", state: "unanswered" }],
      findings: [{ id: "F-001", decision: "approved" }, { id: "F-002", decision: "pending" }],
      newProblems: [{ id: "N-001", severity: "blocker" }],
      assumptions: [{ id: "A-001", decision: "undecided" }],
    });
    expect(result.ready).toBe(false);
    expect(result.missing.map((group) => [group.kind, group.count])).toEqual([
      ["pending_questions", 1],
      ["open_findings", 2],
      ["open_new_problems", 1],
      ["undecided_assumptions", 1],
    ]);
  });

  it("is pure: it does not change its input", () => {
    const snapshot = structuredClone(closed);
    computeClosure(closed);
    expect(closed).toEqual(snapshot);
  });

  it("does not list an accepted limitation for a question that was answered", () => {
    const result = computeClosure(patch({ findings: [], questions: [{ id: "Q-001", state: "answered" }] }));
    expect(result.acceptedLimitations).toEqual([]);
  });

  it("lists a No aplica question as a limitation even when no finding points to it", () => {
    const result = computeClosure(patch({ findings: [], questions: [{ id: "Q-007", state: "not_applicable" }] }));
    expect(result.acceptedLimitations).toEqual([{ kind: "not_applicable_question", id: "Q-007", findingIds: [] }]);
  });
});

describe("computeClosure finding severity (CH-35, AC-C15)", () => {
  type Item = ClosureInput["findings"][number];
  const withFindings = (findings: Item[], overrides: Partial<ClosureInput> = {}) =>
    computeClosure({ questions: [], findings, newProblems: [], assumptions: [], ...overrides });

  it("treats a finding without severity as major, so existing callers keep their result", () => {
    const result = withFindings([{ id: "F-001", decision: "pending" }]);
    expect(result.ready).toBe(false);
    expect(result.missing).toEqual([{ kind: "open_findings", count: 1, ids: ["F-001"] }]);
    expect(result.acceptedLimitations).toEqual([]);
  });

  it.each([
    ["blocker", false],
    ["major", false],
    ["minor", true],
  ] as const)("an open %s finding: ready is %s", (severity, ready) => {
    expect(withFindings([{ id: "F-001", decision: "pending", severity }]).ready).toBe(ready);
  });

  it("only minors open: ready, and they are accepted limitations in input order", () => {
    const result = withFindings([
      { id: "F-003", decision: "pending", severity: "minor" },
      { id: "F-001", decision: "pending", severity: "minor", verdict: "still_open" },
      { id: "F-002", decision: "approved", severity: "minor", verdict: "partially_resolved" },
    ]);
    expect(result.ready).toBe(true);
    expect(result.missing).toEqual([]);
    expect(result.acceptedLimitations).toEqual([
      { kind: "minor_finding", id: "F-003", findingId: "F-003" },
      { kind: "minor_finding", id: "F-001", findingId: "F-001" },
      { kind: "minor_finding", id: "F-002", findingId: "F-002" },
    ]);
  });

  it("one major open next to minors: not ready, minors are still listed", () => {
    const result = withFindings([
      { id: "F-001", decision: "pending", severity: "minor" },
      { id: "F-002", decision: "pending", severity: "major" },
    ]);
    expect(result.ready).toBe(false);
    expect(result.missing).toEqual([{ kind: "open_findings", count: 1, ids: ["F-002"] }]);
    expect(result.acceptedLimitations).toEqual([{ kind: "minor_finding", id: "F-001", findingId: "F-001" }]);
  });

  it.each([
    ["verified resolved", { verdict: "resolved" }],
    ["rejected by the human", { decision: "rejected" }],
    ["its question is No aplica", { questionId: "Q-001" }],
  ] as const)("a minor finding that is %s is closed, not a limitation of its own", (_name, overrides) => {
    const result = withFindings([{ id: "F-001", decision: "pending", severity: "minor", ...overrides } as Item], {
      questions: [{ id: "Q-001", state: "not_applicable" }],
    });
    expect(result.ready).toBe(true);
    expect(result.acceptedLimitations.filter((limitation) => limitation.kind === "minor_finding")).toEqual([]);
  });

  it("a pending question still blocks even when only minors remain", () => {
    const result = withFindings([{ id: "F-001", decision: "pending", severity: "minor", questionId: "Q-001" }], {
      questions: [{ id: "Q-001", state: "unanswered" }],
    });
    expect(result.ready).toBe(false);
    expect(result.missing).toEqual([{ kind: "pending_questions", count: 1, ids: ["Q-001"] }]);
  });

  it("an undecided assumption still blocks even when only minors remain", () => {
    const result = withFindings([{ id: "F-001", decision: "pending", severity: "minor" }], {
      assumptions: [{ id: "A-001", decision: "undecided" }],
    });
    expect(result.ready).toBe(false);
  });

  it("lists No aplica questions first, then minor findings, in a stable order", () => {
    const result = withFindings(
      [
        { id: "F-002", decision: "pending", severity: "minor" },
        { id: "F-001", decision: "pending", severity: "major", questionId: "Q-002" },
      ],
      { questions: [{ id: "Q-002", state: "not_applicable" }] },
    );
    expect(result.ready).toBe(true);
    expect(result.acceptedLimitations).toEqual([
      { kind: "not_applicable_question", id: "Q-002", findingIds: ["F-001"] },
      { kind: "minor_finding", id: "F-002", findingId: "F-002" },
    ]);
  });
});
