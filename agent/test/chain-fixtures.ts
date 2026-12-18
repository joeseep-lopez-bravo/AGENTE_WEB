import type { OperationDeps } from "../src/chain/index.js";
import type { IcaChatRequest, IcaChatResult } from "../src/ica/index.js";
import type { ChatClient } from "../src/review/index.js";

export type Reply = string | Error | { content: string; finishReason: string };

/** A fake ICA client. The last reply repeats when the agent asks for more calls than replies. */
export function fakeClient(replies: Reply[]) {
  const calls: IcaChatRequest[] = [];
  const client: ChatClient = {
    async chat(call): Promise<IcaChatResult> {
      // An AbortSignal cannot be structured-cloned: record the call without it.
      const { signal: _signal, ...recordable } = call;
      calls.push(structuredClone(recordable));
      const reply = replies[Math.min(calls.length, replies.length) - 1]!;
      if (reply instanceof Error) throw reply;
      const { content, finishReason } =
        typeof reply === "string" ? { content: reply, finishReason: "stop" } : reply;
      const total = 10 * calls.length;
      return {
        content,
        model: "claude-sonnet-5-5",
        finishReason,
        usage: { promptTokens: total - 1, completionTokens: 1, totalTokens: total },
      };
    },
  };
  return { client, calls };
}

export const deps = (client: ChatClient): OperationDeps => ({
  client,
  model: "claude-sonnet-5-5",
  authorizedModels: [],
});

export const originalRequest = {
  title: "Password reset",
  story: "As a user, I want to reset my password, so that I can sign in again.",
  acceptanceCriteria: [
    { id: "AC-1", text: "The reset link expires after a short time." },
    { id: "AC-2", text: "The user can request at most 3 resets per day." },
  ],
  context: "Internal portal.",
  language: "en",
  dataAuthorization: { classification: "synthetic" },
};

export const findings = [
  {
    id: "F-001",
    severity: "major",
    category: "ambiguity",
    sourceRef: { kind: "acceptance_criterion", id: "AC-1" },
    quote: "after a short time",
    explanation: "The validity of the link is not defined.",
    question: "How long is the reset link valid?",
  },
  {
    id: "F-002",
    severity: "major",
    category: "ambiguity",
    sourceRef: { kind: "acceptance_criterion", id: "AC-2" },
    quote: "at most 3 resets per day",
    explanation: "It is unclear what happens after repeated failures.",
    question: "Is the account locked after repeated failures?",
  },
];

export const questions = [
  { id: "Q-001", text: "How long is the reset link valid?", state: "answered", answer: "30 minutes" },
  { id: "Q-002", text: "Is the account locked after repeated failures?", state: "unanswered" },
  { id: "Q-003", text: "Should SMS be supported?", state: "not_applicable" },
];

export const assumptions = [
  {
    id: "A-001",
    statement: "The reset link is sent by email.",
    sourceRef: { kind: "story" },
    decision: "confirmed",
  },
  {
    id: "A-002",
    statement: "The link can be requested from the mobile app.",
    sourceRef: { kind: "story" },
    decision: "undecided",
  },
  {
    id: "A-003",
    statement: "Reset links never expire.",
    sourceRef: { kind: "acceptance_criterion", id: "AC-1" },
    decision: "incorrect",
  },
];

export const improveInput = {
  original: originalRequest,
  findings,
  questions,
  assumptions,
};

export const improveOutput = {
  title: "Password reset",
  story: "As a user, I want to reset my password by email, so that I can sign in again.",
  acceptanceCriteria: [
    { id: "AC-1", text: "The reset link expires after 30 minutes." },
    { id: "AC-2", text: "The user can request at most 3 resets per day." },
  ],
  changes: [
    {
      kind: "answer",
      targetRef: "AC-1",
      sourceId: "Q-001",
      before: "expires after a short time",
      after: "expires after 30 minutes",
      reason: "Applies the answer to Q-001.",
    },
    {
      kind: "assumption",
      targetRef: "story",
      sourceId: "A-001",
      before: "reset my password",
      after: "reset my password by email",
      reason: "Applies the confirmed assumption A-001.",
    },
  ],
  openItems: [
    { sourceId: "Q-002", text: "Whether the account is locked after repeated failures is not decided." },
    { sourceId: "Q-003", text: "SMS support was marked as not applicable." },
  ],
};

export const improved = {
  title: improveOutput.title,
  story: improveOutput.story,
  acceptanceCriteria: improveOutput.acceptanceCriteria,
};

export const verifyInput = {
  original: originalRequest,
  findings: [
    { finding: findings[0], questionState: "answered" },
    { finding: findings[1], questionState: "unanswered" },
  ],
  improved,
};

export const verifyOutput = {
  verdicts: [
    { findingId: "F-001", status: "resolved", quote: "The reset link expires after 30 minutes." },
    { findingId: "F-002", status: "still_open" },
  ],
  newProblems: [] as Array<Record<string, unknown>>,
};
