import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CONVERGE_DEFAULT_STORIES,
  buildClarificationsBlock,
  convergeStory,
  convergeTableRows,
  summarizeConvergence,
  type ConvergeReview,
  type ConvergeStoryResult,
} from "../src/evaluation/index.js";
import {
  CONTRACT_VERSION,
  ReviewRequestSchema,
  type CompletedResponse,
  type ReviewRequest,
  type ReviewResponse,
} from "../src/contract/index.js";

const baseRequest = (overrides: Record<string, unknown> = {}): ReviewRequest =>
  ReviewRequestSchema.parse({
    title: "Password reset",
    story: "As a user, I want to reset my password, so that I can sign in again.",
    acceptanceCriteria: [{ id: "AC-1", text: "The reset link expires after a short time." }],
    context: "Internal portal.",
    language: "en",
    dataAuthorization: { classification: "synthetic" },
    ...overrides,
  });

const ref = { kind: "acceptance_criterion", id: "AC-1" } as const;

const reply = (
  questions: string[],
  severities: Array<"blocker" | "major" | "minor"> = [],
  sourceRef: CompletedResponse["questions"][number]["sourceRef"] = ref,
): ReviewResponse => ({
  status: "completed",
  contractVersion: CONTRACT_VERSION,
  reviewStatus: "proposed",
  mode: "analysis",
  assessment: "needs_changes",
  findings: severities.map((severity, index) => ({
    id: `F-${String(index + 1).padStart(3, "0")}`,
    severity,
    category: "untestable" as const,
    sourceRef: ref,
    quote: "short time",
    explanation: "Not measurable.",
  })),
  questions: questions.map((text, index) => ({ id: `Q-${String(index + 1).padStart(3, "0")}`, text, sourceRef })),
  assumptions: [],
  testCases: [],
  coverageGaps: [],
  meta: { model: "fake", attempts: 1 },
});

/** A fake review that replays one response per round and records every request it receives. */
const fakeReview = (replies: ReviewResponse[]) => {
  const requests: ReviewRequest[] = [];
  const review: ConvergeReview = async (request) => {
    requests.push(structuredClone(request));
    return replies[Math.min(requests.length, replies.length) - 1]!;
  };
  return { review, requests };
};

const run = (review: ConvergeReview, options: { maxRounds?: number; request?: ReviewRequest; signal?: AbortSignal } = {}) =>
  convergeStory({
    story: "password-reset",
    request: options.request ?? baseRequest(),
    maxRounds: options.maxRounds ?? 5,
    review,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });

describe("convergeStory (CH-39)", () => {
  it("converges at round 2: stops at the first round without questions", async () => {
    const { review, requests } = fakeReview([reply(["How long is the link valid?", "Is SMS supported?"], ["major"]), reply([], ["minor"])]);
    const result = await run(review);

    expect(result.stopReason).toBe("nothing_open");
    expect(result.convergedAtRound).toBe(2);
    expect(requests).toHaveLength(2);
    expect(result.rounds.map((round) => [round.round, round.questions, round.nothingOpen])).toEqual([
      [1, 2, false],
      [2, 0, true],
    ]);
  });

  it("converges at round 1 when the first analysis has no questions", async () => {
    const { review, requests } = fakeReview([reply([])]);
    const result = await run(review);
    expect(result.convergedAtRound).toBe(1);
    expect(requests).toHaveLength(1);
  });

  it("never converges: stops at the maximum number of rounds", async () => {
    const { review, requests } = fakeReview([
      reply(["How long is the link valid?"]),
      reply(["Can the link be reused?"]),
      reply(["Which channel sends the link?"]),
    ]);
    const result = await run(review, { maxRounds: 3 });

    expect(result.stopReason).toBe("max_rounds");
    expect(result.convergedAtRound).toBeUndefined();
    expect(requests).toHaveLength(3);
    expect(result.rounds.every((round) => !round.nothingOpen)).toBe(true);
  });

  it("sends the round and every question asked so far, accumulating across rounds", async () => {
    const { review, requests } = fakeReview([reply(["Question one?"]), reply(["Question two?", "Question three?"]), reply(["Question four?"]), reply([])]);
    await run(review);

    expect(requests.map((request) => request.round)).toEqual([1, 2, 3, 4]);
    expect(requests.map((request) => request.mode)).toEqual(["analysis", "analysis", "analysis", "analysis"]);
    expect(requests[0]).not.toHaveProperty("askedQuestions");
    expect(requests[1]!.askedQuestions).toEqual(["Question one?"]);
    expect(requests[2]!.askedQuestions).toEqual(["Question one?", "Question two?", "Question three?"]);
    expect(requests[3]!.askedQuestions).toEqual(["Question one?", "Question two?", "Question three?", "Question four?"]);
  });

  it("every request it builds is a valid review request", async () => {
    const { review, requests } = fakeReview([reply(["Question one?"]), reply(["Question two?"]), reply([])]);
    await run(review);
    for (const request of requests) expect(ReviewRequestSchema.safeParse(request).success).toBe(true);
  });

  it("answers every question and appends the block to the context, keeping the earlier blocks", async () => {
    const { review, requests } = fakeReview([
      reply(["Question one?", "Question two?"]),
      reply(["Question three?"]),
      reply([]),
    ]);
    await run(review);

    const heading = "Clarifications from the person responsible for the story:";
    const second = requests[1]!.context!;
    expect(second.startsWith("Internal portal.\n\n" + heading)).toBe(true);
    expect(second.match(/Test answer:/g)).toHaveLength(2);
    expect(second).toContain("Question one?");
    expect(second).toContain("Question two?");

    const third = requests[2]!.context!;
    expect(third.startsWith(second)).toBe(true);
    expect(third.split(heading)).toHaveLength(3);
    expect(third.match(/Test answer:/g)).toHaveLength(3);
  });

  it("does not change the story, the criteria or the language between rounds", async () => {
    const { review, requests } = fakeReview([reply(["Question one?"]), reply([])]);
    const original = baseRequest();
    await run(review, { request: original });
    expect(requests[1]).toMatchObject({
      title: original.title,
      story: original.story,
      acceptanceCriteria: original.acceptanceCriteria,
      language: original.language,
    });
  });

  it("starts the context from the block when the story has none", async () => {
    const { review, requests } = fakeReview([reply(["Question one?"]), reply([])]);
    await run(review, { request: baseRequest({ context: undefined }) });
    expect(requests[1]!.context!.startsWith("Clarifications from the person responsible for the story:")).toBe(true);
  });

  it("counts a repeated question using the same similarity as the agent", async () => {
    const { review } = fakeReview([
      reply(["How long is the reset link valid?", "Is SMS supported?"]),
      reply(["For how long is the reset link valid?", "Which roles can request a reset?"]),
      reply(["is sms supported", "Is the link single use?", "which roles can request reset?"]),
      reply([]),
    ]);
    const result = await run(review);
    expect(result.rounds.map((round) => round.repeatedQuestions)).toEqual([0, 1, 2, 0]);
  });

  it("counts findings by severity", async () => {
    const { review } = fakeReview([reply(["Question one?"], ["blocker", "major", "major", "minor"]), reply([])]);
    const result = await run(review);
    expect(result.rounds[0]!.findingsBySeverity).toEqual({ blocker: 1, major: 2, minor: 1 });
    expect(result.rounds[1]!.findingsBySeverity).toEqual({ blocker: 0, major: 0, minor: 0 });
  });

  it("keeps the question texts and the response of every round for the saved output", async () => {
    const { review } = fakeReview([reply(["Question one?"]), reply([])]);
    const result = await run(review);
    expect(result.rounds[0]!.questionTexts).toEqual(["Question one?"]);
    expect(result.rounds[0]!.response.status).toBe("completed");
    expect(result.rounds[0]!.request.round).toBe(1);
    expect(result.rounds[1]!.request.round).toBe(2);
  });

  it("stops and reports a failed round without asking again", async () => {
    const failed: ReviewResponse = {
      status: "failed",
      contractVersion: CONTRACT_VERSION,
      error: { code: "invalid_model_output", message: "bad", retryable: false },
    };
    const { review, requests } = fakeReview([reply(["Question one?"]), failed]);
    const result = await run(review);
    expect(requests).toHaveLength(2);
    expect(result.stopReason).toBe("failed");
    expect(result.convergedAtRound).toBeUndefined();
    expect(result.rounds[1]).toMatchObject({ status: "failed", errorCode: "invalid_model_output", questions: 0, nothingOpen: false });
  });

  it("stops on a blocked round", async () => {
    const blocked: ReviewResponse = {
      status: "blocked",
      contractVersion: CONTRACT_VERSION,
      reason: "credentials_detected",
      requiredValidation: ["Remove it."],
    };
    const { review } = fakeReview([blocked]);
    const result = await run(review);
    expect(result.stopReason).toBe("blocked");
    expect(result.rounds[0]).toMatchObject({ status: "blocked", errorCode: "credentials_detected" });
  });

  it("does not start a round after the signal aborts", async () => {
    const controller = new AbortController();
    const requests: ReviewRequest[] = [];
    const review: ConvergeReview = async (request) => {
      requests.push(request);
      controller.abort();
      return reply(["Question one?"]);
    };
    const result = await run(review, { signal: controller.signal });
    expect(requests).toHaveLength(1);
    expect(result.stopReason).toBe("cancelled");
  });

  it("stops before the context outgrows the limit of the web application", async () => {
    const long = "x".repeat(30_000);
    const { review, requests } = fakeReview([reply([`${long} one?`]), reply([`${long} two?`]), reply([])]);
    const result = await run(review);
    expect(result.stopReason).toBe("context_limit");
    expect(requests.length).toBeLessThan(3);
  });
});

const withFindings = (
  findings: Array<{ severity: "blocker" | "major" | "minor"; question?: string; explanation?: string }>,
  listed: string[] = [],
): ReviewResponse => {
  const base = reply(listed) as CompletedResponse;
  return {
    ...base,
    findings: findings.map((item, index) => ({
      id: `F-${String(index + 1).padStart(3, "0")}`,
      severity: item.severity,
      category: "missing_rule" as const,
      sourceRef: ref,
      quote: "short time",
      explanation: item.explanation ?? `Explanation ${index + 1}.`,
      ...(item.question === undefined ? {} : { question: item.question }),
    })),
  };
};

describe("what counts as open in a round (a model may ask inside its findings)", () => {
  it("counts the questions carried by findings even when the questions list is empty", async () => {
    const { review } = fakeReview([
      withFindings([{ severity: "major", question: "How long is the link valid?" }]),
      reply([]),
    ]);
    const result = await run(review);
    expect(result.rounds[0]).toMatchObject({ questions: 1, nothingOpen: false });
    expect(result.convergedAtRound).toBe(2);
  });

  it("counts a question once when it is both in the list and on its finding", async () => {
    const { review } = fakeReview([
      withFindings([{ severity: "major", question: "How long is the link valid?" }], ["how long is the link valid"]),
      reply([]),
    ]);
    expect((await run(review)).rounds[0]!.questions).toBe(1);
  });

  it("treats a blocker or major finding without a question as open, answered with its explanation", async () => {
    const { review, requests } = fakeReview([
      withFindings([{ severity: "blocker", explanation: "The expiry rule is missing." }]),
      reply([]),
    ]);
    const result = await run(review);
    expect(result.rounds[0]).toMatchObject({ questions: 0, withoutQuestion: 1, nothingOpen: false });
    expect(result.convergedAtRound).toBe(2);
    expect(requests[1]!.context).toContain("The expiry rule is missing.");
    expect(requests[1]!.context).toContain("Test answer:");
  });

  it("does not count a minor finding without a question as open", async () => {
    const { review } = fakeReview([withFindings([{ severity: "minor" }])]);
    const result = await run(review);
    expect(result.rounds[0]).toMatchObject({ withoutQuestion: 0, nothingOpen: true });
    expect(result.convergedAtRound).toBe(1);
  });

  it("sends only real questions as askedQuestions, never the explanation of a finding without a question", async () => {
    const { review, requests } = fakeReview([
      withFindings([
        { severity: "major", question: "How long is the link valid?" },
        { severity: "major", explanation: "Nothing says what happens after expiry." },
      ]),
      reply([]),
    ]);
    await run(review);
    expect(requests[1]!.askedQuestions).toEqual(["How long is the link valid?"]);
  });

  it("answers every open point in the block: questions of findings, the list and findings without a question", async () => {
    const { review, requests } = fakeReview([
      withFindings(
        [
          { severity: "major", question: "Is SMS supported?" },
          { severity: "major", explanation: "No retry rule." },
        ],
        ["How long is the link valid?"],
      ),
      reply([]),
    ]);
    await run(review);
    const context = requests[1]!.context!;
    expect(context).toContain("Is SMS supported?");
    expect(context).toContain("How long is the link valid?");
    expect(context).toContain("No retry rule.");
    expect(context.match(/Test answer:/g)).toHaveLength(3);
  });

  it("a story that keeps a blocking finding without a question never converges", async () => {
    const { review } = fakeReview([withFindings([{ severity: "major", explanation: "Open." }])]);
    const result = await run(review, { maxRounds: 3 });
    expect(result.stopReason).toBe("max_rounds");
    expect(result.convergedAtRound).toBeUndefined();
  });
});

describe("clarifications block mirrors the web format", () => {
  const question = (text: string, sourceRef: CompletedResponse["questions"][number]["sourceRef"]) => ({ id: "Q-001", text, sourceRef });

  it("writes the English block", () => {
    const block = buildClarificationsBlock("en", [
      question("How long\nis it valid?", ref),
      question("Who owns it?", { kind: "story" }),
      question("Any extra?", { kind: "context" }),
    ]);
    expect(block).toBe(
      [
        "Clarifications from the person responsible for the story:",
        "",
        "Answered questions",
        "- Question (AC-1): How long is it valid?",
        "  Answer: Test answer: the simplest and most conservative interpretation is accepted.",
        "- Question (Story): Who owns it?",
        "  Answer: Test answer: the simplest and most conservative interpretation is accepted.",
        "- Question (Context): Any extra?",
        "  Answer: Test answer: the simplest and most conservative interpretation is accepted.",
      ].join("\n"),
    );
  });

  it("writes the Spanish block", () => {
    const block = buildClarificationsBlock("es", [question("¿Cuánto dura?", { kind: "acceptance_criterion" })]);
    expect(block).toBe(
      [
        "Aclaraciones de la persona responsable de la historia:",
        "",
        "Preguntas respondidas",
        "- Pregunta (Criterio de aceptación): ¿Cuánto dura?",
        "  Respuesta: Respuesta de prueba: se acepta la interpretación más simple y conservadora.",
      ].join("\n"),
    );
  });
});

describe("summarizeConvergence", () => {
  const result = (story: string, convergedAtRound: number | undefined, stopReason: ConvergeStoryResult["stopReason"]): ConvergeStoryResult => ({
    story,
    language: "en",
    rounds: [],
    convergedAtRound,
    stopReason,
  });

  it("splits the stories into within 3 rounds, within the maximum, and never", () => {
    const summary = summarizeConvergence(
      [
        result("a", 1, "nothing_open"),
        result("b", 3, "nothing_open"),
        result("c", 4, "nothing_open"),
        result("d", 5, "nothing_open"),
        result("e", undefined, "max_rounds"),
        result("f", undefined, "failed"),
      ],
      5,
    );
    expect(summary).toEqual({
      total: 6,
      maxRounds: 5,
      withinThreeRounds: ["a", "b"],
      withinMaxRounds: ["a", "b", "c", "d"],
      never: ["e", "f"],
      withinThreeRoundsRate: 2 / 6,
    });
  });

  it("is empty-safe", () => {
    expect(summarizeConvergence([], 5)).toMatchObject({ total: 0, withinThreeRounds: [], never: [], withinThreeRoundsRate: 0 });
  });
});

describe("default story subset", () => {
  it("lists five golden stories that exist as examples with an answer key", () => {
    expect(CONVERGE_DEFAULT_STORIES).toHaveLength(5);
    expect(new Set(CONVERGE_DEFAULT_STORIES).size).toBe(5);
    for (const id of CONVERGE_DEFAULT_STORIES) {
      expect(existsSync(`examples/${id}.json`), id).toBe(true);
      expect(existsSync(`golden/${id}.key.json`), id).toBe(true);
    }
  });
});

describe("convergeTableRows", () => {
  it("makes one row per story and round", async () => {
    const { review } = fakeReview([reply(["Question one?", "Question two?"], ["major", "minor"]), reply([])]);
    const rows = convergeTableRows([await run(review)]);
    expect(rows).toEqual([
      { story: "password-reset", round: 1, status: "completed", blocker: 0, major: 1, minor: 1, questions: 2, noQuestion: 1, repeated: 0, nothingOpen: "no" },
      { story: "password-reset", round: 2, status: "completed", blocker: 0, major: 0, minor: 0, questions: 0, noQuestion: 0, repeated: 0, nothingOpen: "yes" },
    ]);
  });
});
