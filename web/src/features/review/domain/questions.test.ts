import { describe, expect, it } from "vitest";
import { makeCompleted } from "../../../test/builders";
import {
  ANSWER_MAX_LENGTH,
  buildQuestionItems,
  findQuestionForFinding,
  questionStatus,
  validateAnswer,
} from "./questions";

const story = { kind: "story" } as const;
const ac1 = { kind: "acceptance_criterion", id: "AC-1" } as const;

function finding(id: string, question: string | undefined, sourceRef: typeof story | typeof ac1 = ac1) {
  return {
    id,
    severity: "major" as const,
    category: "incomplete" as const,
    sourceRef,
    quote: "quote",
    explanation: "explanation",
    ...(question === undefined ? {} : { question }),
  };
}

describe("W-11, AC-W13: building the question list from a response", () => {
  it("W-11: merges a finding's question with the identical listed question into one item", () => {
    const items = buildQuestionItems(makeCompleted());
    // Q-001 is the merged question; the second item is the blocker F-003, which has no question (CH-44).
    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({
      id: "Q-001",
      text: "Is there a minimum order?",
      sourceRef: ac1,
      findingId: "F-001",
      listedByAgent: true,
      origin: "agent_list",
    });
  });

  it("W-11: keeps a link to the finding so the same item shows in both places", () => {
    const items = buildQuestionItems(makeCompleted());
    expect(findQuestionForFinding(items, "F-001")?.id).toBe("Q-001");
    expect(findQuestionForFinding(items, "F-002")).toBeUndefined();
  });

  it("W-11: a finding question missing from the list becomes its own item with a derived id", () => {
    const response = makeCompleted({
      findings: [finding("F-007", "What is the rounding rule?", story)],
      questions: [],
    });
    expect(buildQuestionItems(response)).toEqual([
      {
        id: "Q-F-007",
        text: "What is the rounding rule?",
        sourceRef: story,
        findingId: "F-007",
        listedByAgent: false,
        origin: "finding_question",
      },
    ]);
  });

  it("W-11: merges a reworded question of the same source when the wording overlaps enough", () => {
    const response = makeCompleted({
      findings: [
        finding(
          "F-001",
          "How many failed attempts exactly cause the lockout, must they be consecutive and is there a time window?",
        ),
      ],
      questions: [
        {
          id: "Q-004",
          text: "How many failed attempts cause the lockout and within what time window?",
          sourceRef: ac1,
        },
      ],
    });
    const items = buildQuestionItems(response);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: "Q-004", findingId: "F-001" });
    expect(items[0]?.text).toContain("must they be consecutive");
  });

  it("W-11: does not merge unrelated questions of the same source", () => {
    const response = makeCompleted({
      findings: [finding("F-001", "Which currency applies to the discount amount?")],
      questions: [{ id: "Q-001", text: "Who approves manual overrides of the rate?", sourceRef: ac1 }],
    });
    expect(buildQuestionItems(response).map((item) => item.id)).toEqual(["Q-001", "Q-F-001"]);
    expect(buildQuestionItems(response)[0]?.findingId).toBeNull();
  });

  it("W-11: does not merge identical text that belongs to different sources", () => {
    const response = makeCompleted({
      findings: [finding("F-001", "Is there a minimum order?", story)],
      questions: [{ id: "Q-001", text: "Is there a minimum order?", sourceRef: ac1 }],
    });
    expect(buildQuestionItems(response)).toHaveLength(2);
  });

  it("W-11: a listed question is linked to at most one finding", () => {
    const response = makeCompleted({
      findings: [finding("F-001", "Is there a minimum order?"), finding("F-002", "Is there a minimum order?")],
      questions: [{ id: "Q-001", text: "Is there a minimum order?", sourceRef: ac1 }],
    });
    const items = buildQuestionItems(response);
    expect(items.map((item) => [item.id, item.findingId])).toEqual([
      ["Q-001", "F-001"],
      ["Q-F-002", "F-002"],
    ]);
  });

  it("W-11: lists the agent's questions first, then the findings' own, with unique ids", () => {
    const response = makeCompleted({
      findings: [
        finding("F-001", "Unlinked finding question about taxes?", story),
        finding("F-002", "Is there a minimum order?"),
      ],
      questions: [
        { id: "Q-002", text: "Is there a minimum order?", sourceRef: ac1 },
        { id: "Q-001", text: "Completely different question about audit trails?", sourceRef: story },
      ],
    });
    const ids = buildQuestionItems(response).map((item) => item.id);
    expect(ids).toEqual(["Q-002", "Q-001", "Q-F-001"]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("W-11: returns the same list for the same response, so the UI can rely on identity", () => {
    const response = makeCompleted();
    expect(buildQuestionItems(response)).toBe(buildQuestionItems(response));
  });

  it("W-11: a response without questions gives an empty list", () => {
    expect(buildQuestionItems(makeCompleted({ findings: [], questions: [] }))).toEqual([]);
  });
});

describe("W-31: question status and answer validation", () => {
  it("W-31: a non-blank answer means answered; blank means pending", () => {
    expect(questionStatus({ answer: "", notApplicable: false })).toBe("pending");
    expect(questionStatus({ answer: "  \n ", notApplicable: false })).toBe("pending");
    expect(questionStatus({ answer: "No minimum.", notApplicable: false })).toBe("answered");
  });

  it("W-31: an explicit not applicable mark wins over the answer text", () => {
    expect(questionStatus({ answer: "No minimum.", notApplicable: true })).toBe("not_applicable");
    expect(questionStatus({ answer: "", notApplicable: true })).toBe("not_applicable");
  });

  it("W-31: the answer limit is 1000 characters", () => {
    expect(ANSWER_MAX_LENGTH).toBe(1000);
    expect(validateAnswer("a".repeat(1000))).toEqual({ ok: true });
    const result = validateAnswer("a".repeat(1003));
    expect(result).toMatchObject({ ok: false, code: "too_long", excess: 3 });
    expect(result.ok === false && result.message).toContain("1000");
    expect(result.ok === false && result.message).toContain("3");
  });
});
