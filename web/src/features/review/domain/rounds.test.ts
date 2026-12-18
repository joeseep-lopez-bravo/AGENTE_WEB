import { describe, expect, it } from "vitest";
import { makeCompleted, makeRequest } from "../../../test/builders";
import { MAX_ASKED_QUESTIONS, MAX_ASKED_QUESTION_LENGTH } from "@contract";
import { collectAskedQuestions, compareRounds, describeConvergenceWarning, reviewAgainLabel, summarizeCounts, withRoundContext } from "./rounds";
import { buildTraceability } from "./traceability";

describe("W-09: summarizeCounts", () => {
  it("W-09: counts problems, questions, test cases and criteria without a test", () => {
    // AC-2 has no test case (only a declared gap), so it counts as without a test.
    expect(summarizeCounts(makeRequest(), makeCompleted())).toEqual({
      problems: 3,
      questions: 2,
      testCases: 3,
      criteriaWithoutTest: 1,
    });
  });

  it("W-09: counts the questions of the list once, even when a finding carries the same one", () => {
    const response = makeCompleted({ findings: makeCompleted().findings.slice(0, 2) });
    expect(response.findings.filter((finding) => finding.question !== undefined)).toHaveLength(1);
    expect(summarizeCounts(makeRequest(), response).questions).toBe(1);
  });

  it("CH-44: counts a blocker or major problem without a question as a question", () => {
    expect(summarizeCounts(makeRequest(), makeCompleted()).questions).toBe(2);
  });

  it("W-09: reuses a traceability the caller already built", () => {
    const request = makeRequest();
    const response = makeCompleted();
    const traceability = { ...buildTraceability(request, response), flaggedCount: 7 };
    expect(summarizeCounts(request, response, traceability).criteriaWithoutTest).toBe(7);
  });

  it("W-09: a response with nothing gives zeros, and the story row counts only without criteria", () => {
    const empty = makeCompleted({ findings: [], questions: [], testCases: [], coverageGaps: [] });
    expect(summarizeCounts(makeRequest(), empty)).toEqual({
      problems: 0,
      questions: 0,
      testCases: 0,
      criteriaWithoutTest: 2,
    });
    expect(summarizeCounts(makeRequest({ acceptanceCriteria: [] }), empty).criteriaWithoutTest).toBe(1);
  });
});

describe("W-35: compareRounds", () => {
  const previous = { problems: 7, questions: 5, testCases: 17, criteriaWithoutTest: 2 };

  it("W-35: gives the previous value, the current value and the signed delta per count", () => {
    const current = { problems: 4, questions: 5, testCases: 20, criteriaWithoutTest: 0 };
    expect(compareRounds(previous, current)).toEqual({
      problems: { previous: 7, current: 4, delta: -3 },
      questions: { previous: 5, current: 5, delta: 0 },
      testCases: { previous: 17, current: 20, delta: 3 },
      criteriaWithoutTest: { previous: 2, current: 0, delta: -2 },
      changed: true,
    });
  });

  it("W-35: reports no change when every count is equal", () => {
    expect(compareRounds(previous, { ...previous }).changed).toBe(false);
  });
});

describe("CH-36: collectAskedQuestions", () => {
  it("collects the listed questions and the findings' own, in that order", () => {
    // makeCompleted: Q-001 in the list and F-001 carrying the same text.
    expect(collectAskedQuestions([], makeCompleted())).toEqual(["Is there a minimum order?"]);
    const response = makeCompleted({
      questions: [{ id: "Q-001", text: "Which orders qualify?", sourceRef: { kind: "story" } }],
    });
    expect(collectAskedQuestions([], response)).toEqual(["Which orders qualify?", "Is there a minimum order?"]);
  });

  it("de-duplicates by normalized text but keeps different wordings of one question", () => {
    const response = makeCompleted({
      questions: [{ id: "Q-001", text: "  IS there a   minimum order? ", sourceRef: { kind: "story" } }],
    });
    expect(collectAskedQuestions(["is there a minimum order?"], response)).toEqual(["is there a minimum order?"]);
    const reworded = makeCompleted({
      questions: [{ id: "Q-001", text: "Is a minimum order required?", sourceRef: { kind: "story" } }],
    });
    expect(collectAskedQuestions([], reworded)).toEqual(["Is a minimum order required?", "Is there a minimum order?"]);
  });

  it("keeps the earlier rounds first and the most recent ones when it exceeds the cap", () => {
    const previous = Array.from({ length: MAX_ASKED_QUESTIONS }, (_, index) => `Old question ${index}?`);
    const result = collectAskedQuestions(previous, makeCompleted());
    expect(result).toHaveLength(MAX_ASKED_QUESTIONS);
    expect(result[0]).toBe("Old question 1?");
    expect(result.at(-1)).toBe("Is there a minimum order?");
  });

  it("truncates each question to the limit and never returns an empty one", () => {
    const long = `${"a".repeat(MAX_ASKED_QUESTION_LENGTH + 50)}?`;
    const response = makeCompleted({
      questions: [
        { id: "Q-001", text: long, sourceRef: { kind: "story" } },
        { id: "Q-002", text: " \n ", sourceRef: { kind: "story" } },
      ],
    });
    const result = collectAskedQuestions([], response);
    expect(result[0]).toHaveLength(MAX_ASKED_QUESTION_LENGTH);
    expect(result.every((item) => item.trim().length > 0 && item === item.trim())).toBe(true);
  });
});

describe("CH-36: withRoundContext", () => {
  it("adds the round and the questions, and leaves the rest of the request untouched", () => {
    const request = makeRequest();
    expect(withRoundContext(request, 3, ["Q one?"])).toEqual({ ...request, round: 3, askedQuestions: ["Q one?"] });
  });

  it("omits askedQuestions when there is none", () => {
    expect(withRoundContext(makeRequest(), 2, [])).not.toHaveProperty("askedQuestions");
  });
});

describe("CH-38: the label and the warning of a new round", () => {
  it("names the round the action would start", () => {
    expect(reviewAgainLabel(2)).toBe("Revisar de nuevo (ronda 2)");
    expect(reviewAgainLabel(5)).toBe("Revisar de nuevo (ronda 5)");
  });

  it("warns from the third round and names the rounds that passed from the fourth", () => {
    expect(describeConvergenceWarning(2)).toBeNull();
    expect(describeConvergenceWarning(3)).toEqual({
      advice:
        "Cada ronda nueva puede traer observaciones nuevas. Si ya respondió lo importante, proponga la historia mejorada o cierre la historia.",
      roundsPassed: null,
    });
    expect(describeConvergenceWarning(4)).toMatchObject({ roundsPassed: "Ya van 3 rondas." });
    expect(describeConvergenceWarning(9)).toMatchObject({ roundsPassed: "Ya van 8 rondas." });
  });
});
