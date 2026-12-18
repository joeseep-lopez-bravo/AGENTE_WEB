import { describe, expect, it } from "vitest";
import { makeAnalysis, makeCompleted, makeImproved, makeRequest, makeTestCase, makeVerify } from "../../../test/builders";
import { isClosureConfirmed } from "../domain/closure";
import { requestToDraft } from "../domain/input";
import { getDecision } from "../domain/reviewState";
import type { FailureInfo, ImproveOutcome, ReviewOutcome, VerifyOutcome } from "./executeReview";
import {
  describeProcessing,
  hasUnexportedWork,
  initialSessionState,
  sessionReducer,
  type CompletedState,
  type ProcessingState,
  type SessionAction,
  type SessionState,
} from "./session";

const request = makeRequest();
const failure: FailureInfo = { code: "ica_unavailable", message: "Model unavailable.", retryable: true };

function run(initial: SessionState, ...actions: SessionAction[]): SessionState {
  return actions.reduce(sessionReducer, initial);
}

function expectPhase<T extends SessionState["phase"]>(state: SessionState, phase: T): Extract<SessionState, { phase: T }> {
  if (state.phase !== phase) {
    throw new Error(`expected ${phase}, got ${state.phase}`);
  }
  return state as Extract<SessionState, { phase: T }>;
}

function analysisDone(): CompletedState {
  const processing = expectPhase(run(initialSessionState(requestToDraft(request)), { type: "submit", now: 1000 }), "processing");
  return expectPhase(
    sessionReducer(processing, { type: "outcome_received", runId: processing.runId, outcome: { status: "completed", response: makeAnalysis() } }),
    "completed",
  );
}

const answer = { type: "review", action: { type: "set_answer", id: "Q-001", answer: "No minimum." } } as const;
const confirmAssumption = { type: "review", action: { type: "set_assumption_state", id: "A-001", state: "confirmed" } } as const;
const rejectFinding = (id: string) =>
  ({ type: "review", action: { type: "set_decision", kind: "finding", id, decision: "rejected" } }) as const;

function answered(): CompletedState {
  return expectPhase(run(analysisDone(), answer), "completed");
}

function improving(state: CompletedState = answered()): ProcessingState {
  return expectPhase(sessionReducer(state, { type: "start_improvement", now: 2000 }), "processing");
}

const improveOk: ImproveOutcome = { status: "completed", response: makeImproved() };
const verifyOk: VerifyOutcome = { status: "completed", response: makeVerify() };

function verifying(): ProcessingState {
  const step1 = improving();
  return expectPhase(sessionReducer(step1, { type: "improve_outcome_received", runId: step1.runId, outcome: improveOk }), "processing");
}

function improvedDone(verify: VerifyOutcome = verifyOk, base?: CompletedState): CompletedState {
  const step1 = improving(base);
  const step2 = expectPhase(
    sessionReducer(step1, { type: "improve_outcome_received", runId: step1.runId, outcome: improveOk }),
    "processing",
  );
  return expectPhase(sessionReducer(step2, { type: "verify_outcome_received", runId: step2.runId, outcome: verify }), "completed");
}

/** Ready to close: answered, assumption confirmed, F-002 rejected, F-003 closed through its question marked No aplica (CH-44), F-001 verified resolved. */
function readyToClose(): CompletedState {
  const notApplicable = {
    type: "review",
    action: { type: "set_question_not_applicable", id: "Q-F-003", notApplicable: true },
  } as const;
  const decided = expectPhase(run(answered(), confirmAssumption, rejectFinding("F-002"), notApplicable), "completed");
  return improvedDone(verifyOk, decided);
}

describe("the first review and rounds ask for an analysis (CH-20)", () => {
  it("submit and start_next_round send mode analysis", () => {
    const first = expectPhase(run(initialSessionState(requestToDraft(request)), { type: "submit", now: 1 }), "processing");
    expect(first.request.mode).toBe("analysis");
    expect(first.job).toEqual({ kind: "review" });
    const done = analysisDone();
    const next = expectPhase(sessionReducer(done, { type: "start_next_round", request, now: 5 }), "processing");
    expect(next.request.mode).toBe("analysis");
  });
});

describe("improvement run (CH-11, CH-12)", () => {
  it("does nothing until a question is answered", () => {
    const done = analysisDone();
    expect(sessionReducer(done, { type: "start_improvement", now: 1 })).toBe(done);
  });

  it("runs step 1 from the completed result, with the real step label", () => {
    const state = improving();
    expect(state.job).toMatchObject({ kind: "improve", step: "improving" });
    expect(state.resumeTo).not.toBeNull();
    expect(describeProcessing(state)).toMatchObject({ step: 1, steps: 2, label: "Paso 1 de 2: redactando la historia mejorada" });
    if (state.job.kind === "improve" && state.job.step === "improving") {
      expect(state.job.improveRequest.questions[0]).toMatchObject({ id: "Q-001", state: "answered", answer: "No minimum." });
    }
  });

  it("moves to step 2 with a new run id when step 1 completes", () => {
    const step1 = improving();
    const step2 = verifying();
    expect(step2.runId).toBe(step1.runId + 1);
    expect(describeProcessing(step2)).toMatchObject({ step: 2, label: "Paso 2 de 2: verificando la propuesta" });
    expect(step2.job).toMatchObject({ kind: "improve", step: "verifying" });
    if (step2.job.kind === "improve" && step2.job.step === "verifying") {
      expect(step2.job.verifyRequest.findings.map((item) => item.questionState)).toEqual(["answered", "none", "unanswered"]);
      expect(step2.job.verifyRequest.improved.story).toBe(makeImproved().story);
    }
  });

  it("success: the improved story and its verification join the result, answers intact", () => {
    const before = answered();
    const done = improvedDone(verifyOk, before);
    expect(done.chain.improvement?.verification).toMatchObject({ status: "verified" });
    expect(done.chain.improvement?.improved.story).toBe(makeImproved().story);
    expect(done.review).toBe(before.review);
    expect(done.response).toBe(before.response);
    expect(done.round).toBe(before.round);
    expect(done.revision).toBe(before.revision + 1);
  });

  it("assigns ids to new problems and lets the human decide on them", () => {
    const done = improvedDone({
      status: "completed",
      response: makeVerify({ newProblems: [{ severity: "major", explanation: "x", quote: "y" }] }),
    });
    expect(done.chain.improvement?.verification).toMatchObject({ newProblems: [{ id: "NP-001" }] });
    const decided = expectPhase(
      sessionReducer(done, { type: "set_new_problem_decision", id: "NP-001", decision: "rejected" }),
      "completed",
    );
    expect(decided.chain.newProblemDecisions).toEqual({ "NP-001": "rejected" });
    expect(sessionReducer(done, { type: "set_new_problem_decision", id: "NP-009", decision: "rejected" })).toBe(done);
  });

  it("AC-C5: a failed verification keeps the improved story, flagged as not verified, with the step-2 error", () => {
    for (const outcome of [
      { status: "failed", error: failure },
      { status: "invalid", error: { code: "invalid_response", message: "Bad body.", retryable: false }, issues: [] },
      { status: "blocked", reason: "model_not_permitted", requiredValidation: ["x"] },
    ] as const satisfies readonly VerifyOutcome[]) {
      const done = improvedDone(outcome);
      expect(done.chain.improvement?.improved.story).toBe(makeImproved().story);
      expect(done.chain.improvement?.verification).toMatchObject({ status: "unverified", error: { message: expect.any(String) } });
    }
    expect(improvedDone({ status: "failed", error: failure }).chain.improvement?.verification).toMatchObject({
      error: failure,
    });
  });

  it("a timeout in step 2 also keeps the improved story as not verified; in step 1 it fails the run", () => {
    const step2 = verifying();
    const timedOut = expectPhase(sessionReducer(step2, { type: "timeout", runId: step2.runId }), "completed");
    expect(timedOut.chain.improvement?.verification).toMatchObject({ status: "unverified", error: { code: "timeout" } });
    const step1 = improving();
    expect(sessionReducer(step1, { type: "timeout", runId: step1.runId })).toMatchObject({ phase: "failed", error: { code: "timeout" } });
  });

  it("retry_verification repeats step 2 only, for a failed verification of a current proposal", () => {
    const unverified = improvedDone({ status: "failed", error: failure });
    const retry = expectPhase(sessionReducer(unverified, { type: "retry_verification", now: 9 }), "processing");
    expect(describeProcessing(retry)).toMatchObject({ step: 2 });
    const done = expectPhase(
      sessionReducer(retry, { type: "verify_outcome_received", runId: retry.runId, outcome: verifyOk }),
      "completed",
    );
    expect(done.chain.improvement?.verification.status).toBe("verified");
    const verified = improvedDone();
    expect(sessionReducer(verified, { type: "retry_verification", now: 9 })).toBe(verified);
    const stale = expectPhase(run(unverified, { type: "review", action: { type: "set_answer", id: "Q-001", answer: "Other." } }), "completed");
    expect(sessionReducer(stale, { type: "retry_verification", now: 9 })).toBe(stale);
  });

  it("a failed step 1 shows the failure and returns to the previous result intact", () => {
    const before = answered();
    const step1 = improving(before);
    const failed = expectPhase(
      sessionReducer(step1, { type: "improve_outcome_received", runId: step1.runId, outcome: { status: "failed", error: failure } }),
      "failed",
    );
    expect(failed.error).toBe(failure);
    const back = expectPhase(sessionReducer(failed, { type: "back_to_input" }), "completed");
    expect(back).toEqual({ ...before, runId: failed.runId + 1 });
    const retried = expectPhase(sessionReducer(failed, { type: "retry", now: 7 }), "processing");
    expect(retried.job).toBe(failed.job);
    expect(retried.resumeTo).toBe(failed.resumeTo);
  });

  it("AC-C4: a blocked answer shows the block and keeps the previous result", () => {
    const before = answered();
    const step1 = improving(before);
    const blocked = expectPhase(
      sessionReducer(step1, {
        type: "improve_outcome_received",
        runId: step1.runId,
        outcome: { status: "blocked", reason: "credentials_detected", requiredValidation: ["Remove the credentials."] },
      }),
      "blocked",
    );
    expect(blocked.reason).toBe("credentials_detected");
    expect(expectPhase(sessionReducer(blocked, { type: "back_to_input" }), "completed").review).toBe(before.review);
  });

  it("AC-C6: cancelling in either step returns to the previous result, and late outcomes are ignored", () => {
    const before = answered();
    const step1 = improving(before);
    const cancelled1 = expectPhase(sessionReducer(step1, { type: "cancel" }), "completed");
    expect(cancelled1).toEqual({ ...before, runId: step1.runId + 1 });
    expect(cancelled1.chain.improvement).toBeNull();
    expect(sessionReducer(cancelled1, { type: "improve_outcome_received", runId: step1.runId, outcome: improveOk })).toBe(cancelled1);

    const step2 = expectPhase(
      sessionReducer(step1, { type: "improve_outcome_received", runId: step1.runId, outcome: improveOk }),
      "processing",
    );
    const cancelled2 = expectPhase(sessionReducer(step2, { type: "cancel" }), "completed");
    expect(cancelled2.chain.improvement).toBeNull();
    expect(cancelled2.review).toBe(before.review);
    expect(sessionReducer(cancelled2, { type: "verify_outcome_received", runId: step2.runId, outcome: verifyOk })).toBe(cancelled2);
  });

  it("ignores an outcome that does not belong to the step in progress", () => {
    const step1 = improving();
    expect(sessionReducer(step1, { type: "verify_outcome_received", runId: step1.runId, outcome: verifyOk })).toBe(step1);
    expect(sessionReducer(step1, { type: "outcome_received", runId: step1.runId, outcome: { status: "completed", response: makeAnalysis() } })).toBe(step1);
  });

  it("the work counts as unexported until exported", () => {
    expect(hasUnexportedWork(improving())).toBe(true);
    const done = improvedDone();
    expect(hasUnexportedWork(sessionReducer(done, { type: "mark_exported" }))).toBe(false);
  });
});

describe("review the improved story (CH-17)", () => {
  it("starts a new analysis round with the improved story and returns to the previous result on cancel", () => {
    const done = improvedDone();
    const next = expectPhase(sessionReducer(done, { type: "review_improved_story", now: 3 }), "processing");
    expect(next).toMatchObject({ round: done.round + 1, job: { kind: "review" } });
    expect(next.request).toMatchObject({ mode: "analysis", story: makeImproved().story });
    expect(next.resumeTo).toBe(done);
    expect(expectPhase(sessionReducer(next, { type: "cancel" }), "completed").chain.improvement).toBe(done.chain.improvement);
  });

  it("the new round starts with a fresh chain", () => {
    const done = improvedDone();
    const next = expectPhase(sessionReducer(done, { type: "review_improved_story", now: 3 }), "processing");
    const result = expectPhase(
      sessionReducer(next, { type: "outcome_received", runId: next.runId, outcome: { status: "completed", response: makeAnalysis() } }),
      "completed",
    );
    expect(result.chain).toMatchObject({ improvement: null, cases: null, confirmedClosure: null });
  });

  it("is ignored without an improvement", () => {
    const done = analysisDone();
    expect(sessionReducer(done, { type: "review_improved_story", now: 3 })).toBe(done);
  });
});

describe("closing the story is a human act (CH-23, AC-C12)", () => {
  it("a story that is ready to close generates nothing and stays closed-pending until the human confirms", () => {
    const ready = readyToClose();
    expect(ready.phase).toBe("completed");
    expect(isClosureConfirmed(ready.response, ready.review, ready.chain)).toBe(false);
    expect(ready.chain.cases).toBeNull();
  });

  it("confirm_closure is ignored while something is missing", () => {
    const done = improvedDone();
    expect(sessionReducer(done, { type: "confirm_closure" })).toBe(done);
  });

  it("confirms when ready, lapses when an answer changes, and can be revoked", () => {
    const ready = readyToClose();
    const confirmed = expectPhase(sessionReducer(ready, { type: "confirm_closure" }), "completed");
    expect(isClosureConfirmed(confirmed.response, confirmed.review, confirmed.chain)).toBe(true);
    expect(sessionReducer(confirmed, { type: "confirm_closure" })).toBe(confirmed);

    const changed = expectPhase(
      sessionReducer(confirmed, { type: "review", action: { type: "set_answer", id: "Q-001", answer: "Minimum 10." } }),
      "completed",
    );
    expect(isClosureConfirmed(changed.response, changed.review, changed.chain)).toBe(false);

    const revoked = expectPhase(sessionReducer(confirmed, { type: "revoke_closure" }), "completed");
    expect(revoked.chain.confirmedClosure).toBeNull();
  });
});

describe("cases (CH-21, CH-27, CH-29)", () => {
  function confirmed(): CompletedState {
    return expectPhase(sessionReducer(readyToClose(), { type: "confirm_closure" }), "completed");
  }

  const casesResponse = (provisional: boolean) =>
    makeCompleted({
      mode: "cases",
      findings: [],
      questions: [],
      testCases: [
        provisional
          ? makeTestCase("TC-001", { provisional: true, dependsOn: ["A-001"], assumptionIds: ["A-001"] })
          : makeTestCase("TC-001"),
        makeTestCase("TC-002"),
      ],
    });

  it("refuses closed cases until the human confirmed the closure", () => {
    const ready = readyToClose();
    expect(sessionReducer(ready, { type: "generate_cases", kind: "closed", now: 1 })).toBe(ready);
    expect(sessionReducer(answered(), { type: "generate_cases", kind: "closed", now: 1 })).toMatchObject({ phase: "completed" });
  });

  it("closed cases: closed true, the improved story, a cases step label", () => {
    const state = expectPhase(sessionReducer(confirmed(), { type: "generate_cases", kind: "closed", now: 1 }), "processing");
    expect(state.job).toEqual({ kind: "cases", casesKind: "closed", closedBy: "manual" });
    expect(state.request).toMatchObject({ mode: "cases", story: makeImproved().story });
    expect(state.request.casesInput?.closed).toBe(true);
    expect(describeProcessing(state).label).toContain("historia cerrada");
  });

  it("provisional cases are always available and are never sent as closed", () => {
    for (const base of [answered(), improvedDone(), confirmed()]) {
      const state = expectPhase(sessionReducer(base, { type: "generate_cases", kind: "provisional", now: 1 }), "processing");
      expect(state.request.casesInput?.closed).toBe(false);
    }
    const original = expectPhase(sessionReducer(answered(), { type: "generate_cases", kind: "provisional", now: 1 }), "processing");
    expect(original.request.story).toBe(request.story);
    expect(original.request.casesInput?.openItems).toMatchObject([{ sourceId: "Q-002" }]);
  });

  it("merges the cases into the result: pending reviews, kept decisions and the closure record", () => {
    const closedStory = confirmed();
    const state = expectPhase(sessionReducer(closedStory, { type: "generate_cases", kind: "closed", now: 1 }), "processing");
    const done = expectPhase(
      sessionReducer(state, { type: "outcome_received", runId: state.runId, outcome: { status: "completed", response: casesResponse(false) } }),
      "completed",
    );
    expect(done.response.testCases.map((testCase) => testCase.id)).toEqual(["TC-001", "TC-002"]);
    expect(done.response.findings).toHaveLength(3);
    expect(done.chain.cases).toMatchObject({ closed: true });
    expect(done.chain.improvement).toBe(closedStory.chain.improvement);
    expect(getDecision(done.review, "finding", "F-002")).toBe("rejected");
    expect(getDecision(done.review, "testCase", "TC-001")).toBe("pending");
    expect(isClosureConfirmed(done.response, done.review, done.chain)).toBe(true);

    // The existing human review states work on the generated cases.
    const approved = expectPhase(
      sessionReducer(done, { type: "review", action: { type: "set_decision", kind: "testCase", id: "TC-001", decision: "approved" } }),
      "completed",
    );
    expect(getDecision(approved.review, "testCase", "TC-001")).toBe("approved");
  });

  it("provisional cases keep their provisional label and dependencies", () => {
    const state = expectPhase(sessionReducer(answered(), { type: "generate_cases", kind: "provisional", now: 1 }), "processing");
    const done = expectPhase(
      sessionReducer(state, { type: "outcome_received", runId: state.runId, outcome: { status: "completed", response: casesResponse(true) } }),
      "completed",
    );
    expect(done.chain.cases?.closed).toBe(false);
    expect(done.response.testCases[0]).toMatchObject({ provisional: true, dependsOn: ["A-001"] });
  });

  it("cancel, failure and block leave the previous result intact", () => {
    const before = confirmed();
    const state = expectPhase(sessionReducer(before, { type: "generate_cases", kind: "closed", now: 1 }), "processing");
    expect(expectPhase(sessionReducer(state, { type: "cancel" }), "completed")).toEqual({ ...before, runId: state.runId + 1 });

    const failed = expectPhase(
      sessionReducer(state, { type: "outcome_received", runId: state.runId, outcome: { status: "failed", error: failure } satisfies ReviewOutcome }),
      "failed",
    );
    expect(failed.job).toEqual({ kind: "cases", casesKind: "closed", closedBy: "manual" });
    expect(expectPhase(sessionReducer(failed, { type: "back_to_input" }), "completed").chain.cases).toBeNull();
    expect(sessionReducer(failed, { type: "retry", now: 5 })).toMatchObject({ phase: "processing", job: { kind: "cases" } });
  });
});
