import { describe, expect, it } from "vitest";
import { makeCompleted } from "../../../test/builders";
import { addCriterion, emptyDraft, type RequestDraft } from "../domain/input";
import { countDecisions } from "../domain/reviewState";
import type { FailureInfo, ReviewOutcome } from "./executeReview";
import {
  hasUnexportedWork,
  initialSessionState,
  sessionReducer,
  type SessionAction,
  type SessionState,
} from "./session";

const draft: RequestDraft = addCriterion({ ...emptyDraft(), title: "T", story: "S" }, "Criterion one");
const retryable: FailureInfo = { code: "timeout", message: "Slow.", retryable: true };
const permanent: FailureInfo = { code: "ica_bad_request", message: "Bad.", retryable: false };

function run(initial: SessionState, ...actions: SessionAction[]): SessionState {
  return actions.reduce(sessionReducer, initial);
}

const processing = () => run(initialSessionState(draft), { type: "submit", now: 1000 });
const completedOutcome = (): ReviewOutcome => ({ status: "completed", response: makeCompleted() });

function completed(): SessionState {
  const state = processing();
  return sessionReducer(state, { type: "outcome_received", runId: state.runId, outcome: completedOutcome() });
}

describe("submit (AC-W1, AC-W2)", () => {
  it("moves a valid draft to processing with the built request and start time", () => {
    const state = processing();
    expect(state.phase).toBe("processing");
    if (state.phase === "processing") {
      expect(state.startedAt).toBe(1000);
      expect(state.request.acceptanceCriteria).toEqual([{ id: "AC-1", text: "Criterion one" }]);
      expect(state.draft).toBe(draft);
    }
  });

  it("stays in input and shows errors when the draft is invalid", () => {
    const state = run(initialSessionState(), { type: "submit", now: 1 });
    expect(state).toMatchObject({ phase: "input", showErrors: true, runId: 0 });
  });

  it("ignores a second submit while processing", () => {
    const first = processing();
    const second = sessionReducer(first, { type: "submit", now: 5000 });
    expect(second).toBe(first);
  });

  it("locks the draft while processing", () => {
    const first = processing();
    expect(sessionReducer(first, { type: "draft_changed", draft: emptyDraft() })).toBe(first);
  });
});

describe("outcomes", () => {
  it("completed: every item starts pending (AC-W7)", () => {
    const state = completed();
    expect(state.phase).toBe("completed");
    if (state.phase === "completed") {
      expect(countDecisions(state.review, "testCase")).toMatchObject({ pending: 3, approved: 0, rejected: 0 });
      expect(state.draft).toBe(draft);
    }
  });

  it("blocked keeps the reason and keeps no results (AC-W3)", () => {
    const state = run(processing(), {
      type: "outcome_received",
      runId: 1,
      outcome: { status: "blocked", reason: "credentials_detected", requiredValidation: ["Remove it."] },
    });
    expect(state).toMatchObject({ phase: "blocked", reason: "credentials_detected" });
    expect(state).not.toHaveProperty("response");
  });

  it("failed and invalid both land in the failed phase (AC-W4, AC-W5)", () => {
    const failed = run(processing(), { type: "outcome_received", runId: 1, outcome: { status: "failed", error: retryable } });
    expect(failed).toMatchObject({ phase: "failed", error: { retryable: true } });

    const invalid = run(processing(), {
      type: "outcome_received",
      runId: 1,
      outcome: { status: "invalid", error: { code: "invalid_response", message: "x", retryable: false }, issues: [] },
    });
    expect(invalid).toMatchObject({ phase: "failed", error: { code: "invalid_response", retryable: false } });
    expect(invalid).not.toHaveProperty("response");
  });

  it("ignores a cancelled outcome", () => {
    const state = processing();
    expect(sessionReducer(state, { type: "outcome_received", runId: 1, outcome: { status: "cancelled" } })).toBe(state);
  });
});

describe("cancel (W-07, AC-W11)", () => {
  it("returns to input with the draft intact", () => {
    const state = run(processing(), { type: "cancel" });
    expect(state.phase).toBe("input");
    expect(state.draft).toBe(draft);
  });

  it("ignores a late response after cancel", () => {
    const running = processing();
    const cancelled = sessionReducer(running, { type: "cancel" });
    const late = sessionReducer(cancelled, {
      type: "outcome_received",
      runId: running.runId,
      outcome: completedOutcome(),
    });
    expect(late).toBe(cancelled);
    expect(late.phase).toBe("input");
  });

  it("ignores a late response from an earlier run after a new submit", () => {
    const first = processing();
    const cancelled = sessionReducer(first, { type: "cancel" });
    const second = sessionReducer(cancelled, { type: "submit", now: 2000 });
    expect(second.runId).toBeGreaterThan(first.runId);
    const late = sessionReducer(second, { type: "outcome_received", runId: first.runId, outcome: completedOutcome() });
    expect(late).toBe(second);
  });

  it("does nothing outside processing", () => {
    const state = initialSessionState(draft);
    expect(sessionReducer(state, { type: "cancel" })).toBe(state);
  });
});

describe("timeout (W-08)", () => {
  it("fails with a retryable timeout error and keeps no results", () => {
    const state = run(processing(), { type: "timeout", runId: 1 });
    expect(state).toMatchObject({ phase: "failed", error: { code: "timeout", retryable: true } });
  });

  it("ignores a timeout of a stale run", () => {
    const state = run(processing(), { type: "cancel" });
    expect(sessionReducer(state, { type: "timeout", runId: 1 })).toBe(state);
  });

  it("ignores a response arriving after the timeout", () => {
    const failed = run(processing(), { type: "timeout", runId: 1 });
    expect(sessionReducer(failed, { type: "outcome_received", runId: 1, outcome: completedOutcome() })).toBe(failed);
  });
});

describe("retry (AC-W4)", () => {
  it("resubmits the same request after a retryable failure", () => {
    const running = processing();
    const failed = sessionReducer(running, { type: "outcome_received", runId: 1, outcome: { status: "failed", error: retryable } });
    const again = sessionReducer(failed, { type: "retry", now: 9000 });
    expect(again.phase).toBe("processing");
    if (again.phase === "processing" && running.phase === "processing") {
      expect(again.request).toEqual(running.request);
      expect(again.runId).toBe(2);
      expect(again.startedAt).toBe(9000);
    }
  });

  it("refuses to retry a non-retryable failure", () => {
    const failed = run(processing(), { type: "outcome_received", runId: 1, outcome: { status: "failed", error: permanent } });
    expect(sessionReducer(failed, { type: "retry", now: 1 })).toBe(failed);
  });

  it("can go back to input from failed or blocked with the draft intact", () => {
    const failed = run(processing(), { type: "outcome_received", runId: 1, outcome: { status: "failed", error: permanent } });
    const back = sessionReducer(failed, { type: "back_to_input" });
    expect(back).toMatchObject({ phase: "input" });
    expect(back.draft).toBe(draft);
  });
});

describe("review actions and export tracking (W-16, W-23)", () => {
  it("applies review actions only in the completed phase", () => {
    const action: SessionAction = {
      type: "review",
      action: { type: "set_decision", kind: "testCase", id: "TC-001", decision: "approved" },
    };
    const input = initialSessionState(draft);
    expect(sessionReducer(input, action)).toBe(input);

    const state = sessionReducer(completed(), action);
    expect(state.phase === "completed" && countDecisions(state.review, "testCase").approved).toBe(1);
  });

  it("reports unexported work until the review is exported, and again after a change", () => {
    const approve: SessionAction = {
      type: "review",
      action: { type: "set_decision", kind: "finding", id: "F-001", decision: "approved" },
    };
    expect(hasUnexportedWork(initialSessionState(draft))).toBe(false);
    expect(hasUnexportedWork(processing())).toBe(false);

    let state = completed();
    expect(hasUnexportedWork(state)).toBe(true);
    state = sessionReducer(state, approve);
    state = sessionReducer(state, { type: "mark_exported" });
    expect(hasUnexportedWork(state)).toBe(false);
    state = sessionReducer(state, {
      type: "review",
      action: { type: "set_comment", kind: "finding", id: "F-001", comment: "Changed my mind." },
    });
    expect(hasUnexportedWork(state)).toBe(true);
  });
});

describe("new review (W-24)", () => {
  it("clears the draft and the results from any phase", () => {
    const state = sessionReducer(completed(), { type: "new_review" });
    expect(state).toMatchObject({ phase: "input", showErrors: false });
    expect(state.draft).toEqual(emptyDraft());
    expect(state).not.toHaveProperty("response");
  });

  it("invalidates a run in flight", () => {
    const running = processing();
    const cleared = sessionReducer(running, { type: "new_review" });
    const late = sessionReducer(cleared, { type: "outcome_received", runId: running.runId, outcome: completedOutcome() });
    expect(late).toBe(cleared);
  });
});

describe("draft editing", () => {
  it("accepts draft changes in the input phase", () => {
    const next = { ...draft, title: "Changed" };
    expect(sessionReducer(initialSessionState(draft), { type: "draft_changed", draft: next }).draft).toBe(next);
  });
});
