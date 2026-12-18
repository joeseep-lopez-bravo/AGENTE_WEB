import { describe, expect, it } from "vitest";
import { makeCompleted, makeRequest } from "../../../test/builders";
import { buildClarifiedRequest } from "../domain/clarifications";
import { CLARIFIED_CONTEXT_LIMIT, INPUT_LIMITS, addCriterion, emptyDraft, requestToDraft, type RequestDraft } from "../domain/input";
import { countQuestions, getQuestionReview } from "../domain/reviewState";
import { summarizeCounts } from "../domain/rounds";
import type { FailureInfo, ReviewOutcome } from "./executeReview";
import {
  hasDecisionsAtRisk,
  hasUnexportedWork,
  initialSessionState,
  sessionReducer,
  type CompletedState,
  type SessionAction,
  type SessionState,
} from "./session";

const request = makeRequest();
const draft: RequestDraft = requestToDraft(request);
const retryable: FailureInfo = { code: "timeout", message: "Slow.", retryable: true };

function run(initial: SessionState, ...actions: SessionAction[]): SessionState {
  return actions.reduce(sessionReducer, initial);
}

function completedRound1(): CompletedState {
  const processing = run(initialSessionState(draft), { type: "submit", now: 1000 });
  const done = sessionReducer(processing, {
    type: "outcome_received",
    runId: processing.runId,
    outcome: { status: "completed", response: makeCompleted() },
  });
  if (done.phase !== "completed") {
    throw new Error("expected completed");
  }
  return done;
}

function answered(state: CompletedState): CompletedState {
  const next = sessionReducer(state, {
    type: "review",
    action: { type: "set_answer", id: "Q-001", answer: "No minimum." },
  });
  if (next.phase !== "completed") {
    throw new Error("expected completed");
  }
  return next;
}

function clarified(state: CompletedState) {
  const result = buildClarifiedRequest(state.request, state.response, state.review);
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result.request;
}

function nextRound(state: CompletedState, now = 5000): SessionState {
  return sessionReducer(state, { type: "start_next_round", request: clarified(state), now });
}

const outcomeOf = (response = makeCompleted()): ReviewOutcome => ({ status: "completed", response });

describe("W-35: round counter", () => {
  it("W-35: the first review is round 1 with no previous counts, in every phase", () => {
    const input = initialSessionState(draft);
    const processing = run(input, { type: "submit", now: 1 });
    const done = completedRound1();
    for (const state of [input, processing, done]) {
      expect(state).toMatchObject({ round: 1, previousCounts: null });
    }
  });

  it("W-33, W-35: start_next_round goes through the same processing state as submit, as round 2", () => {
    const done = answered(completedRound1());
    const state = nextRound(done);
    expect(state.phase).toBe("processing");
    if (state.phase !== "processing") {
      return;
    }
    expect(state.round).toBe(2);
    expect(state.runId).toBe(done.runId + 1);
    expect(state.startedAt).toBe(5000);
    expect(state.request).toEqual({
      ...clarified(done),
      mode: "analysis",
      round: 2,
      askedQuestions: ["Is there a minimum order?"],
    });
    expect(state.draft).toBe(done.draft);
    expect(state.previousCounts).toEqual(summarizeCounts(done.request, done.response));
    expect(state.resumeTo).toBe(done);
  });

  it("W-35: the new response resets the review state and keeps the previous counts", () => {
    const done = answered(completedRound1());
    const processing = nextRound(done);
    const second = sessionReducer(processing, {
      type: "outcome_received",
      runId: processing.runId,
      outcome: outcomeOf(makeCompleted({ findings: [] })),
    });
    expect(second.phase).toBe("completed");
    if (second.phase !== "completed") {
      return;
    }
    expect(second.round).toBe(2);
    expect(second.previousCounts).toEqual({ problems: 3, questions: 2, testCases: 3, criteriaWithoutTest: 1 });
    expect(second.request).toEqual({
      ...clarified(done),
      mode: "analysis",
      round: 2,
      askedQuestions: ["Is there a minimum order?"],
    });
    expect(countQuestions(second.review)).toMatchObject({ pending: 1, answered: 0 });
    expect(getQuestionReview(second.review, "Q-001").answer).toBe("");
    expect(second.revision).toBe(0);
    expect(second).not.toHaveProperty("resumeTo");
  });

  it("W-35: a third round compares against the second", () => {
    const first = answered(completedRound1());
    const processing2 = nextRound(first);
    const second = sessionReducer(processing2, {
      type: "outcome_received",
      runId: processing2.runId,
      outcome: outcomeOf(makeCompleted({ findings: [] })),
    });
    if (second.phase !== "completed") {
      throw new Error("expected completed");
    }
    const processing3 = nextRound(answered(second), 9000);
    expect(processing3).toMatchObject({
      phase: "processing",
      round: 3,
      previousCounts: { problems: 0, questions: 1, testCases: 3, criteriaWithoutTest: 1 },
    });
  });

  it("W-33: ignores start_next_round outside the completed phase", () => {
    const input = initialSessionState(draft);
    const action: SessionAction = { type: "start_next_round", request: makeRequest(), now: 1 };
    expect(sessionReducer(input, action)).toBe(input);
    const processing = run(input, { type: "submit", now: 1 });
    expect(sessionReducer(processing, action)).toBe(processing);
  });

  it("AC-W16: validates the request like a submit and refuses one over the technical context limit", () => {
    const done = answered(completedRound1());
    const tooLong = makeRequest({ context: "x".repeat(CLARIFIED_CONTEXT_LIMIT + 1) });
    expect(sessionReducer(done, { type: "start_next_round", request: tooLong, now: 1 })).toBe(done);
  });

  it("AC-W16: a context longer than the form's own limit, as answers make it, still starts the round", () => {
    const done = answered(completedRound1());
    const withAnswers = makeRequest({ context: "x".repeat(INPUT_LIMITS.context + 2000) });
    expect(sessionReducer(done, { type: "start_next_round", request: withAnswers, now: 1 }).phase).toBe("processing");
  });

  it("W-35: new_review resets the round, the previous counts and any way back", () => {
    const processing = nextRound(answered(completedRound1()));
    const cleared = sessionReducer(processing, { type: "new_review" });
    expect(cleared).toMatchObject({ phase: "input", round: 1, previousCounts: null });
    expect(cleared).not.toHaveProperty("resumeTo");
  });

  it("W-35: a late response of the cleared round is ignored", () => {
    const processing = nextRound(answered(completedRound1()));
    const cleared = sessionReducer(processing, { type: "new_review" });
    expect(
      sessionReducer(cleared, { type: "outcome_received", runId: processing.runId, outcome: outcomeOf() }),
    ).toBe(cleared);
  });

  it("W-35: ignores a response carrying a stale runId while a round is running", () => {
    const done = answered(completedRound1());
    const processing = nextRound(done);
    expect(
      sessionReducer(processing, { type: "outcome_received", runId: done.runId, outcome: outcomeOf() }),
    ).toBe(processing);
  });
});

describe("W-35: cancel and failure during a round keep the previous result", () => {
  it("W-35: cancel returns to the previous result with every answer and decision intact", () => {
    const done = answered(completedRound1());
    const processing = nextRound(done);
    const back = sessionReducer(processing, { type: "cancel" });
    expect(back.phase).toBe("completed");
    if (back.phase !== "completed") {
      return;
    }
    expect(back.review).toBe(done.review);
    expect(back.response).toBe(done.response);
    expect(back).toMatchObject({ round: 1, previousCounts: null, revision: done.revision, exportedRevision: done.exportedRevision });
    expect(back.runId).toBeGreaterThan(processing.runId);
    expect(back.draft).toBe(done.draft);
  });

  it("W-35: a response arriving after the cancel is ignored", () => {
    const processing = nextRound(answered(completedRound1()));
    const back = sessionReducer(processing, { type: "cancel" });
    expect(
      sessionReducer(back, { type: "outcome_received", runId: processing.runId, outcome: outcomeOf() }),
    ).toBe(back);
  });

  it("W-35: a failure keeps the clarified request for a retry and a way back to the previous result", () => {
    const done = answered(completedRound1());
    const processing = nextRound(done);
    const failed = sessionReducer(processing, {
      type: "outcome_received",
      runId: processing.runId,
      outcome: { status: "failed", error: retryable },
    });
    expect(failed).toMatchObject({ phase: "failed", round: 2, request: clarified(done) });
    if (failed.phase !== "failed") {
      return;
    }
    expect(failed.resumeTo).toBe(done);

    const retried = sessionReducer(failed, { type: "retry", now: 7000 });
    expect(retried).toMatchObject({ phase: "processing", round: 2, startedAt: 7000, request: clarified(done) });
    expect(retried.phase === "processing" && retried.resumeTo).toBe(done);
    expect(retried.phase === "processing" && retried.previousCounts).toEqual(summarizeCounts(done.request, done.response));

    const back = sessionReducer(failed, { type: "back_to_input" });
    expect(back.phase).toBe("completed");
    expect(back.phase === "completed" && back.review).toBe(done.review);
    expect(back.runId).toBeGreaterThan(failed.runId);
  });

  it("W-35: a timeout during a round also offers the way back", () => {
    const processing = nextRound(answered(completedRound1()));
    const failed = sessionReducer(processing, { type: "timeout", runId: processing.runId });
    expect(failed).toMatchObject({ phase: "failed", round: 2, error: { code: "timeout" } });
    expect(sessionReducer(failed, { type: "back_to_input" }).phase).toBe("completed");
  });

  it("W-35: a blocked round offers the way back and shows no results", () => {
    const processing = nextRound(answered(completedRound1()));
    const blocked = sessionReducer(processing, {
      type: "outcome_received",
      runId: processing.runId,
      outcome: { status: "blocked", reason: "credentials_detected", requiredValidation: ["Remove it."] },
    });
    expect(blocked).toMatchObject({ phase: "blocked", round: 2 });
    expect(blocked).not.toHaveProperty("response");
    expect(sessionReducer(blocked, { type: "back_to_input" }).phase).toBe("completed");
  });

  it("W-14: a failure of a plain first review still goes back to the input", () => {
    const processing = run(initialSessionState(draft), { type: "submit", now: 1 });
    const failed = sessionReducer(processing, {
      type: "outcome_received",
      runId: processing.runId,
      outcome: { status: "failed", error: retryable },
    });
    expect(failed).toMatchObject({ round: 1, resumeTo: null });
    expect(sessionReducer(failed, { type: "back_to_input" })).toMatchObject({ phase: "input", round: 1 });
  });
});

describe("W-23, W-31: unexported work covers the answers", () => {
  it("W-23: an answer, a not applicable mark or an assumption mark is work that was not exported", () => {
    const actions: SessionAction[] = [
      { type: "review", action: { type: "set_answer", id: "Q-001", answer: "No minimum." } },
      { type: "review", action: { type: "set_question_not_applicable", id: "Q-001", notApplicable: true } },
      { type: "review", action: { type: "set_assumption_state", id: "A-001", state: "confirmed" } },
      { type: "review", action: { type: "set_assumption_correction", id: "A-001", correction: "Round up." } },
    ];
    let state: SessionState = sessionReducer(completedRound1(), { type: "mark_exported" });
    expect(hasUnexportedWork(state)).toBe(false);
    for (const action of actions) {
      const before = state;
      state = sessionReducer(state, action);
      expect(state.phase === "completed" && before.phase === "completed" && state.revision).toBe(
        before.phase === "completed" ? before.revision + 1 : -1,
      );
      expect(hasUnexportedWork(state)).toBe(true);
      state = sessionReducer(state, { type: "mark_exported" });
      expect(hasUnexportedWork(state)).toBe(false);
    }
  });

  it("W-23: a no-op answer does not create unexported work", () => {
    const exported = sessionReducer(completedRound1(), { type: "mark_exported" });
    const same = sessionReducer(exported, {
      type: "review",
      action: { type: "set_answer", id: "Q-001", answer: "" },
    });
    expect(same).toBe(exported);
  });

  it("W-34: while a round runs, the previous result still counts as unexported work until it is exported", () => {
    const done = answered(completedRound1());
    expect(hasUnexportedWork(nextRound(done))).toBe(true);

    const exported = sessionReducer(done, { type: "mark_exported" });
    if (exported.phase !== "completed") {
      throw new Error("expected completed");
    }
    const processing = nextRound(exported);
    expect(hasUnexportedWork(processing)).toBe(false);
    const failed = sessionReducer(processing, { type: "timeout", runId: processing.runId });
    expect(hasUnexportedWork(failed)).toBe(false);
  });

  it("W-35: draft edits stay impossible during a round", () => {
    const processing = nextRound(answered(completedRound1()));
    expect(sessionReducer(processing, { type: "draft_changed", draft: addCriterion(emptyDraft(), "x") })).toBe(processing);
  });
});

describe("W-34, AC-W16: review again warns before losing decisions", () => {
  const approve: SessionAction = {
    type: "review",
    action: { type: "set_decision", kind: "finding", id: "F-001", decision: "approved" },
  };

  it("W-34: answers alone put nothing at risk; an unexported decision does", () => {
    const done = answered(completedRound1());
    expect(hasDecisionsAtRisk(done)).toBe(false);
    expect(hasDecisionsAtRisk(sessionReducer(done, approve))).toBe(true);
  });

  it("W-34: exporting the decisions removes the risk, and a new change brings it back", () => {
    let state = sessionReducer(answered(completedRound1()), approve);
    state = sessionReducer(state, { type: "mark_exported" });
    expect(hasDecisionsAtRisk(state)).toBe(false);
    state = sessionReducer(state, {
      type: "review",
      action: { type: "set_comment", kind: "finding", id: "F-001", comment: "Changed my mind." },
    });
    expect(hasDecisionsAtRisk(state)).toBe(true);
  });

  it("W-34: outside the completed phase there is nothing at risk", () => {
    expect(hasDecisionsAtRisk(initialSessionState(draft))).toBe(false);
  });
});
