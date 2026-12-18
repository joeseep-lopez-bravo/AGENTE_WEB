import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CLARIFICATIONS_HEADINGS, CompletedResponseSchema, type ReviewResponse } from "../src/contract/index.js";
import { ANALYSIS_SYSTEM_PROMPT, CASES_SYSTEM_PROMPT, SYSTEM_PROMPT } from "../src/review/prompt.js";
import { buildMessages, reviewStory } from "../src/review/index.js";
import { deps, fakeClient } from "./chain-fixtures.js";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const story = {
  title: "Password reset",
  story: "As a user, I want to reset my password, so that I can sign in again.",
  acceptanceCriteria: [
    { id: "AC-1", text: "The reset link expires after a short time." },
    { id: "AC-2", text: "The user can request at most 3 resets per day." },
    { id: "AC-3", text: "The reset must be fast." },
    { id: "AC-4", text: "Old sessions are closed when appropriate." },
  ],
  language: "en",
  dataAuthorization: { classification: "synthetic" },
};

const analysis = { ...story, mode: "analysis" };

const finding = (index: number, overrides: Record<string, unknown> = {}) => ({
  id: `F-${String(index).padStart(3, "0")}`,
  severity: "major",
  category: "untestable",
  sourceRef: { kind: "acceptance_criterion", id: "AC-3" },
  quote: "must be fast",
  explanation: "Fast is not measurable.",
  ...overrides,
});

const question = (index: number, text: string) => ({
  id: `Q-${String(index).padStart(3, "0")}`,
  text,
  sourceRef: { kind: "acceptance_criterion", id: "AC-1" },
});

const output = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    assessment: "needs_changes",
    findings: [],
    questions: [],
    assumptions: [],
    testCases: [],
    coverageGaps: [],
    ...overrides,
  });

const topics = [
  "How long is the reset link valid?",
  "Can the reset link be used more than once?",
  "Is the account locked after repeated failures?",
  "Which channel sends the reset link?",
  "Are old sessions closed when the password changes?",
  "Is there a cooldown between two reset requests?",
];

const askedFindings = (count: number, overrides: Record<string, unknown> = {}) =>
  Array.from({ length: count }, (_, index) => finding(index + 1, { question: topics[index], ...overrides }));
const askedQuestions = (count: number) => topics.slice(0, count).map((text, index) => question(index + 1, text));

const completed = (response: ReviewResponse) => {
  if (response.status !== "completed") throw new Error(`expected completed, got ${JSON.stringify(response)}`);
  return response;
};

const run = async (request: unknown, replies: string[]) => {
  const { client, calls } = fakeClient(replies);
  const response = await reviewStory(request, deps(client));
  return { response, calls };
};

const repairText = (calls: Array<{ messages: Array<{ content: string }> }>) => calls[1]!.messages.at(-1)!.content;

describe("analysis prompt (CH-31 to CH-34)", () => {
  it("states the question cap and the priority order", () => {
    expect(ANALYSIS_SYSTEM_PROMPT).toMatch(/at most 5 questions/i);
    expect(ANALYSIS_SYSTEM_PROMPT).toMatch(/ordered by impact/i);
    expect(ANALYSIS_SYSTEM_PROMPT).toMatch(/minor finding never carries a question/i);
  });

  it("treats the clarifications as decisions keyed on both headings (CH-32)", () => {
    expect(ANALYSIS_SYSTEM_PROMPT).toContain("Aclaraciones de la persona responsable de la historia:");
    expect(ANALYSIS_SYSTEM_PROMPT).toContain("Clarifications from the person responsible for the story:");
    expect(ANALYSIS_SYSTEM_PROMPT).toMatch(/never questioned again/i);
    expect(ANALYSIS_SYSTEM_PROMPT).toMatch(/direct contradiction[\s\S]*inconsistency/i);
  });

  it("limits questions from round 3 to blockers and names the input fields (CH-33, CH-34)", () => {
    expect(ANALYSIS_SYSTEM_PROMPT).toMatch(/"round"[\s\S]*3[\s\S]*only blocker findings/i);
    expect(ANALYSIS_SYSTEM_PROMPT).toMatch(/"askedQuestions"/);
    expect(ANALYSIS_SYSTEM_PROMPT).toMatch(/must not repeat or rephrase/i);
    expect(ANALYSIS_SYSTEM_PROMPT).toMatch(/style or minor wording/i);
  });

  it("no longer demands a question for every ambiguity finding", () => {
    expect(ANALYSIS_SYSTEM_PROMPT).not.toContain("An ambiguity finding must carry a question for the responsible person.");
  });

  it("says a topic already asked or answered is not reported again as a finding (CH-43)", () => {
    expect(ANALYSIS_SYSTEM_PROMPT).toMatch(/already (asked|covered)[\s\S]*not report[\s\S]*again as a finding/i);
  });

  it("keeps the full prompt byte for byte (AC-C8)", () => {
    expect(sha256(SYSTEM_PROMPT)).toBe("4f717af06c41829658596de8f8fb18738d072239e428f63a1475a5547f673fa4");
    expect(SYSTEM_PROMPT).toContain("An ambiguity finding must carry a question for the responsible person.");
  });

  it("makes the cases prompt treat the clarification blocks as decisions (CH-46)", () => {
    expect(CASES_SYSTEM_PROMPT).toContain(CLARIFICATIONS_HEADINGS.es);
    expect(CASES_SYSTEM_PROMPT).toContain(CLARIFICATIONS_HEADINGS.en);
    expect(CASES_SYSTEM_PROMPT).toMatch(/decisions of the responsible person/i);
    expect(CASES_SYSTEM_PROMPT).toMatch(/never list .*missing information/i);
  });
});

describe("buildMessages carries round and askedQuestions to the model", () => {
  const data = (request: unknown) => {
    const message = buildMessages(request as Parameters<typeof buildMessages>[0])[1]!.content;
    const json = /<story_input>\n([\s\S]*)\n<\/story_input>/.exec(message)![1]!;
    return JSON.parse(json) as Record<string, unknown>;
  };

  it("sends both fields in analysis mode", () => {
    expect(data({ ...analysis, round: 3, askedQuestions: ["How long is the link valid?"] })).toMatchObject({
      round: 3,
      askedQuestions: ["How long is the link valid?"],
    });
  });

  it("sends nothing extra when the request has neither field", () => {
    const input = data(analysis);
    expect(input).not.toHaveProperty("round");
    expect(input).not.toHaveProperty("askedQuestions");
  });

  it.each(["full", "cases"])("does not send them in %s mode", (mode) => {
    const extra = mode === "cases" ? { casesInput: { closed: false, questions: [], findings: [], assumptions: [], openItems: [] } } : {};
    const input = data({ ...story, mode, ...extra, round: 4, askedQuestions: ["x?"] });
    expect(input).not.toHaveProperty("round");
    expect(input).not.toHaveProperty("askedQuestions");
  });
});

describe("analysis rounds: question cap and minor findings (CH-31, AC-C13)", () => {
  it("accepts exactly 5 questions", async () => {
    const { response, calls } = await run(analysis, [
      output({ findings: askedFindings(5), questions: askedQuestions(5) }),
    ]);
    expect(completed(response).questions).toHaveLength(5);
    expect(calls).toHaveLength(1);
  });

  it("trims 6 questions in the list to 5 without asking the model to repair", async () => {
    const { response, calls } = await run(analysis, [output({ questions: askedQuestions(6) })]);
    expect(completed(response).questions.map((item) => item.id)).toEqual(["Q-001", "Q-002", "Q-003", "Q-004", "Q-005"]);
    expect(calls).toHaveLength(1);
  });

  it("keeps the question on the 5 most severe findings and removes it from the rest", async () => {
    const findings = [
      finding(1, { severity: "major", question: topics[0] }),
      finding(2, { severity: "major", question: topics[1] }),
      finding(3, { severity: "major", question: topics[2] }),
      finding(4, { severity: "major", question: topics[3] }),
      finding(5, { severity: "major", question: topics[4] }),
      finding(6, { severity: "blocker", question: topics[5] }),
    ];
    const { response, calls } = await run(analysis, [output({ findings })]);
    const kept = completed(response).findings.map((item) => [item.id, item.question !== undefined]);
    expect(kept).toEqual([["F-001", true], ["F-002", true], ["F-003", true], ["F-004", true], ["F-005", false], ["F-006", true]]);
    expect(calls).toHaveLength(1);
  });

  it("removes the question of a minor finding and keeps the finding", async () => {
    const bad = output({ findings: [finding(1, { severity: "minor", question: topics[0] })], questions: askedQuestions(1) });
    const { response, calls } = await run(analysis, [bad]);
    const done = completed(response);
    expect(done.findings).toHaveLength(1);
    expect(done.findings[0]!.question).toBeUndefined();
    expect(done.questions).toHaveLength(0);
    expect(calls).toHaveLength(1);
  });

  it("does not fail an ambiguity finding of severity minor that has no question", async () => {
    const reply = output({ findings: [finding(1, { severity: "minor", category: "ambiguity" })], assessment: "ready" });
    const { response, calls } = await run(analysis, [reply]);
    expect(completed(response).findings).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("does not fail a major ambiguity that has no question, whatever the round", async () => {
    const reply = output({ findings: [finding(1, { category: "ambiguity" })] });
    const { response, calls } = await run({ ...analysis, round: 2 }, [reply]);
    expect(completed(response).findings).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("does not trap the model: 6 ambiguities with questions on only 4 complete in one call", async () => {
    const findings = [
      ...askedFindings(4, { category: "ambiguity" }),
      finding(5, { category: "ambiguity" }),
      finding(6, { category: "ambiguity" }),
    ];
    const { response, calls } = await run(analysis, [output({ findings, questions: askedQuestions(4) })]);
    expect(completed(response).findings).toHaveLength(6);
    expect(calls).toHaveLength(1);
  });

  it("lets an ambiguity go without a question once the round already has 5", async () => {
    const reply = output({
      findings: [...askedFindings(5), finding(6, { category: "ambiguity" })],
      questions: askedQuestions(5),
    });
    expect(completed((await run(analysis, [reply])).response).findings).toHaveLength(6);
  });

  it("a request with no round behaves as round 1", async () => {
    const reply = output({ findings: askedFindings(2, { severity: "major" }), questions: askedQuestions(2) });
    expect((await run(analysis, [reply])).response.status).toBe("completed");
  });
});

describe("full mode keeps its rules (AC-C8)", () => {
  const fullOutput = (overrides: Record<string, unknown>) =>
    output({
      testCases: [],
      coverageGaps: story.acceptanceCriteria.map((criterion) => ({
        sourceRef: { kind: "acceptance_criterion", id: criterion.id },
        reason: "Not covered.",
      })),
      ...overrides,
    });

  it("still rejects an ambiguity finding without a question", async () => {
    const reply = fullOutput({ findings: [finding(1, { category: "ambiguity", severity: "minor" })] });
    const { response, calls } = await run(story, [reply]);
    expect(response.status).toBe("failed");
    expect(calls).toHaveLength(2);
  });

  it("does not apply the question cap or the minor rule", async () => {
    const reply = fullOutput({
      findings: [finding(1, { severity: "minor", question: topics[0] })],
      questions: askedQuestions(6),
    });
    expect((await run(story, [reply])).response.status).toBe("completed");
  });

  it("ignores round and askedQuestions", async () => {
    const reply = fullOutput({ questions: askedQuestions(1) });
    const request = { ...story, round: 5, askedQuestions: [topics[0]] };
    expect((await run(request, [reply])).response.status).toBe("completed");
  });

  it("the response schema keeps the ambiguity rule outside analysis", () => {
    const base = {
      status: "completed",
      contractVersion: "0.3.0",
      reviewStatus: "proposed",
      assessment: "needs_changes",
      findings: [finding(1, { category: "ambiguity" })],
      questions: [],
      assumptions: [],
      testCases: [],
      coverageGaps: [],
      meta: { model: "m", attempts: 1 },
    };
    expect(CompletedResponseSchema.safeParse(base).success).toBe(false);
    expect(CompletedResponseSchema.safeParse({ ...base, mode: "analysis" }).success).toBe(true);
  });
});

describe("round 3 and later: only blockers carry a question (CH-33, AC-C13)", () => {
  const round3 = { ...analysis, round: 3 };

  it("accepts a blocker with a question", async () => {
    const reply = output({
      findings: [finding(1, { severity: "blocker", question: topics[0] })],
      questions: askedQuestions(1),
    });
    expect((await run(round3, [reply])).response.status).toBe("completed");
  });

  it("removes the question of a major finding without a repair", async () => {
    const reply = output({ findings: [finding(1, { question: topics[0] })], questions: askedQuestions(1) });
    const { response, calls } = await run(round3, [reply]);
    const done = completed(response);
    expect(done.findings[0]!.question).toBeUndefined();
    expect(done.questions).toHaveLength(0);
    expect(calls).toHaveLength(1);
  });

  it("removes it from round 4 on but keeps it in round 2", async () => {
    const reply = output({ findings: [finding(1, { question: topics[0] })], questions: askedQuestions(1) });
    expect(completed((await run({ ...analysis, round: 4 }, [reply])).response).findings[0]!.question).toBeUndefined();
    expect(completed((await run({ ...analysis, round: 2 }, [reply])).response).findings[0]!.question).toBe(topics[0]);
  });

  it("accepts a major finding without a question, even an ambiguity", async () => {
    const reply = output({ findings: [finding(1, { category: "ambiguity" })] });
    expect((await run(round3, [reply])).response.status).toBe("completed");
  });

  it("trims a questions list longer than the blocker findings", async () => {
    const reply = output({
      findings: [finding(1, { severity: "blocker", question: topics[0] }), finding(2)],
      questions: askedQuestions(2),
    });
    const { response, calls } = await run(round3, [reply]);
    expect(completed(response).questions).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("drops every question when there is no blocker at all", async () => {
    const { response } = await run(round3, [output({ findings: [finding(1)], questions: askedQuestions(1) })]);
    expect(completed(response).questions).toHaveLength(0);
  });

  it("an ambiguity blocker without a question is accepted", async () => {
    const reply = output({ findings: [finding(1, { severity: "blocker", category: "ambiguity" })] });
    expect((await run(round3, [reply])).response.status).toBe("completed");
  });
});

describe("asked questions are not asked again (CH-34, AC-C14)", () => {
  const asked = ["How long is the reset link valid?"];
  const request = { ...analysis, round: 2, askedQuestions: asked };

  it("drops a repeated question from the list without a repair", async () => {
    const reply = output({ questions: [question(1, "how long is the reset link valid")] });
    const { response, calls } = await run(request, [reply]);
    expect(completed(response).questions).toHaveLength(0);
    expect(calls).toHaveLength(1);
  });

  it("drops a finding whose question repeats an earlier one: it re-reports a topic already asked", async () => {
    const reply = output({
      findings: [
        finding(1, { question: "For how long is the reset link valid?" }),
        finding(2, { question: "Can the reset link be used more than once?" }),
      ],
    });
    const { response, calls } = await run(request, [reply]);
    const done = completed(response);
    expect(done.findings.map((item) => item.id)).toEqual(["F-002"]);
    expect(done.findings[0]!.question).toBe("Can the reset link be used more than once?");
    expect(calls).toHaveLength(1);
  });

  it("keeps a finding that never carried a question, even in a later round", async () => {
    const reply = output({ findings: [finding(1, { category: "ambiguity" })] });
    expect(completed((await run(request, [reply])).response).findings).toHaveLength(1);
  });

  it("keeps the new question when the same reply also repeats an old one", async () => {
    const reply = output({
      questions: [question(1, "How long is the reset link valid?"), question(2, "Can the reset link be used more than once?")],
    });
    const { response, calls } = await run(request, [reply]);
    expect(completed(response).questions.map((item) => item.id)).toEqual(["Q-002"]);
    expect(calls).toHaveLength(1);
  });

  it("accepts a different question about the same topic", async () => {
    const reply = output({ questions: [question(1, "Is the reset link invalidated when a newer one is requested?")] });
    expect((await run(request, [reply])).response.status).toBe("completed");
  });

  it("does not check repeats outside analysis mode", async () => {
    const reply = output({
      questions: [question(1, "How long is the reset link valid?")],
      coverageGaps: story.acceptanceCriteria.map((criterion) => ({
        sourceRef: { kind: "acceptance_criterion", id: criterion.id },
        reason: "Not covered.",
      })),
    });
    const { response } = await run({ ...story, askedQuestions: asked }, [reply]);
    expect(response.status).toBe("completed");
  });
});
