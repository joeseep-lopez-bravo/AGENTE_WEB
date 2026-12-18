import { describe, expect, it } from "vitest";
import { MAX_ASKED_QUESTIONS, MAX_ASKED_QUESTION_LENGTH, ReviewRequestSchema, type CompletedResponse } from "@contract";
import { makeAnalysis, makeImproved, makeRequest, makeVerify } from "../../../test/builders";
import { buildClarifiedRequest } from "../domain/clarifications";
import { requestToDraft } from "../domain/input";
import type { FailureInfo } from "./executeReview";
import {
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

/** An analysis whose only question is `text`, listed and carried by F-001 (the agent usually does both). */
function analysisAsking(text: string): CompletedResponse {
  const base = makeAnalysis();
  return makeAnalysis({
    findings: base.findings.map((finding) => (finding.question === undefined ? finding : { ...finding, question: text })),
    questions: [{ id: "Q-001", text, sourceRef: { kind: "acceptance_criterion", id: "AC-1" } }],
  });
}

function complete(processing: ProcessingState, response: CompletedResponse): CompletedState {
  return expectPhase(
    sessionReducer(processing, { type: "outcome_received", runId: processing.runId, outcome: { status: "completed", response } }),
    "completed",
  );
}

const answer = { type: "review", action: { type: "set_answer", id: "Q-001", answer: "No minimum." } } as const;

function firstRound(question = "Is there a minimum order?"): CompletedState {
  const processing = expectPhase(run(initialSessionState(requestToDraft(request)), { type: "submit", now: 1 }), "processing");
  return complete(processing, analysisAsking(question));
}

/** "Aplicar respuestas y revisar de nuevo": answers Q-001 and starts the next round. */
function reviewAgain(state: CompletedState, now = 10): ProcessingState {
  const answered = expectPhase(sessionReducer(state, answer), "completed");
  const built = buildClarifiedRequest(answered.request, answered.response, answered.review);
  if (!built.ok) {
    throw new Error(built.message);
  }
  return expectPhase(sessionReducer(answered, { type: "start_next_round", request: built.request, now }), "processing");
}

function improvedStoryRound(state: CompletedState): ProcessingState {
  const answered = expectPhase(sessionReducer(state, answer), "completed");
  const improving = expectPhase(sessionReducer(answered, { type: "start_improvement", now: 20 }), "processing");
  const verifying = expectPhase(
    sessionReducer(improving, { type: "improve_outcome_received", runId: improving.runId, outcome: { status: "completed", response: makeImproved() } }),
    "processing",
  );
  const withImprovement = expectPhase(
    sessionReducer(verifying, { type: "verify_outcome_received", runId: verifying.runId, outcome: { status: "completed", response: makeVerify() } }),
    "completed",
  );
  return expectPhase(sessionReducer(withImprovement, { type: "review_improved_story", now: 30 }), "processing");
}

describe("CH-36, AC-C16: the rounds after the first carry the round and the questions already asked", () => {
  it("the first review sends no round and no questions", () => {
    const first = expectPhase(run(initialSessionState(requestToDraft(request)), { type: "submit", now: 1 }), "processing");
    expect(first.request).not.toHaveProperty("round");
    expect(first.request).not.toHaveProperty("askedQuestions");
  });

  it("AC-C16: round 2 carries round 2 and the questions of round 1, listed and in findings", () => {
    const round1 = firstRound();
    const round2 = reviewAgain(round1);
    expect(round2.request.round).toBe(2);
    expect(round2.request.askedQuestions).toEqual(["Is there a minimum order?"]);
    expect(ReviewRequestSchema.safeParse(round2.request).success).toBe(true);
  });

  it("AC-C16: round 3 carries round 3 and the questions of rounds 1 and 2", () => {
    const round2 = complete(reviewAgain(firstRound("Question one?")), analysisAsking("Question two?"));
    const round3 = reviewAgain(round2, 50);
    expect(round3.request.round).toBe(3);
    expect(round3.request.askedQuestions).toEqual(["Question one?", "Question two?"]);
    expect(round3.request.mode).toBe("analysis");
  });

  it("a review of the improved story is a round too, with the questions asked so far", () => {
    const round1 = firstRound("Question one?");
    const improvedRound = improvedStoryRound(round1);
    expect(improvedRound.request).toMatchObject({ round: 2, mode: "analysis", askedQuestions: ["Question one?"] });
    expect(improvedRound.request.story).toBe(makeImproved().story);

    const round2 = complete(improvedRound, analysisAsking("Question two?"));
    const round3 = reviewAgain(round2, 60);
    expect(round3.request).toMatchObject({ round: 3, askedQuestions: ["Question one?", "Question two?"] });
  });

  it("a cancelled round adds nothing: the next one carries only what a completed round asked", () => {
    const round1 = firstRound("Question one?");
    const cancelled = expectPhase(sessionReducer(reviewAgain(round1), { type: "cancel" }), "completed");
    expect(cancelled.round).toBe(1);
    const again = reviewAgain(cancelled, 70);
    expect(again.request).toMatchObject({ round: 2, askedQuestions: ["Question one?"] });
  });

  it("a failed round adds nothing either", () => {
    const round1 = firstRound("Question one?");
    const processing = reviewAgain(round1);
    const failed = expectPhase(
      sessionReducer(processing, { type: "outcome_received", runId: processing.runId, outcome: { status: "failed", error: failure } }),
      "failed",
    );
    const back = expectPhase(sessionReducer(failed, { type: "back_to_input" }), "completed");
    expect(reviewAgain(back, 80).request.askedQuestions).toEqual(["Question one?"]);
  });

  it("a retry of a failed round sends the same round and questions", () => {
    const processing = reviewAgain(firstRound("Question one?"));
    const failed = expectPhase(
      sessionReducer(processing, { type: "outcome_received", runId: processing.runId, outcome: { status: "failed", error: failure } }),
      "failed",
    );
    const retried = expectPhase(sessionReducer(failed, { type: "retry", now: 90 }), "processing");
    expect(retried.request).toEqual(processing.request);
  });

  it("keeps the most recent 100 questions, each at most 500 characters", () => {
    let state = firstRound(`${"q".repeat(MAX_ASKED_QUESTION_LENGTH + 20)}?`);
    for (let round = 2; round <= 30; round += 1) {
      const processing = reviewAgain(state, round * 100);
      const questions = Array.from({ length: 5 }, (_, index) => `Round ${round} question ${index}?`);
      state = complete(
        processing,
        makeAnalysis({
          findings: [],
          questions: questions.map((text, index) => ({ id: `Q-00${index + 1}`, text, sourceRef: { kind: "story" as const } })),
        }),
      );
    }
    const last = reviewAgain(state, 99999);
    const asked = last.request.askedQuestions ?? [];
    expect(asked).toHaveLength(MAX_ASKED_QUESTIONS);
    expect(asked.at(-1)).toBe("Round 30 question 4?");
    expect(asked.every((text) => text.length <= MAX_ASKED_QUESTION_LENGTH)).toBe(true);
    expect(ReviewRequestSchema.safeParse(last.request).success).toBe(true);
  });

  it("Nueva revisión resets the round and the questions", () => {
    const round2 = complete(reviewAgain(firstRound("Question one?")), analysisAsking("Question two?"));
    const reset = expectPhase(sessionReducer(round2, { type: "new_review" }), "input");
    const typed = sessionReducer(reset, { type: "draft_changed", draft: requestToDraft(request) });
    const first = expectPhase(sessionReducer(typed, { type: "submit", now: 1 }), "processing");
    expect(first.request).not.toHaveProperty("round");
    expect(first.request).not.toHaveProperty("askedQuestions");
    const done = complete(first, analysisAsking("Fresh question?"));
    expect(reviewAgain(done, 5).request.askedQuestions).toEqual(["Fresh question?"]);
  });

  it("the improvement, verification and cases requests carry neither the round nor the questions", () => {
    const round2 = complete(reviewAgain(firstRound("Question one?")), analysisAsking("Question two?"));
    const answered = expectPhase(sessionReducer(round2, answer), "completed");
    const improving = expectPhase(sessionReducer(answered, { type: "start_improvement", now: 1 }), "processing");
    if (improving.job.kind !== "improve" || improving.job.step !== "improving") {
      throw new Error("expected the improving step");
    }
    expect(improving.job.improveRequest.original).not.toHaveProperty("round");
    expect(improving.job.improveRequest.original).not.toHaveProperty("askedQuestions");
    const cases = expectPhase(sessionReducer(answered, { type: "generate_cases", kind: "provisional", now: 2 }), "processing");
    expect(cases.request).not.toHaveProperty("round");
    expect(cases.request).not.toHaveProperty("askedQuestions");
  });
});
