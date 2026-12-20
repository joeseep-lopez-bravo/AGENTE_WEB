import type { ExecutionStep, TestCase } from "../src/contract/index.js";
import type { OperationDeps } from "../src/chain/index.js";
import type { BrowserDriver, DriverResult, DriverSnapshot, PerformOptions } from "../src/execution/index.js";
import type { IcaChatRequest, IcaChatResult } from "../src/ica/index.js";
import type { ChatClient } from "../src/review/index.js";

export const BASE_URL = "https://app.example.test/";

export function makeCase(id = "TC-001", overrides: Partial<TestCase> = {}): TestCase {
  return {
    id,
    title: `Case ${id}`,
    sourceRefs: [{ kind: "story" }],
    technique: "acceptance_criteria_based",
    techniqueRationale: "Covers the main flow.",
    type: "positive",
    priority: "high",
    preconditions: [],
    testData: [],
    steps: ["Open the login page", "Enter the user name and the password", "Press the login button"],
    expectedResult: "The products page is shown",
    missingInformation: [],
    assumptionIds: [],
    reviewStatus: "proposed",
    ...overrides,
  };
}

export const loginSteps: ExecutionStep[] = [
  { action: "fill", advances: 2, target: { label: "Username" }, value: "{{username}}" },
  { action: "fill", advances: 2, target: { label: "Password" }, value: "{{password}}" },
  { action: "click", advances: 3, target: { role: "button", name: "Login" } },
  { action: "expect_url", advances: 3, url: "/inventory.html" },
  { action: "expect_visible", advances: 3, target: { text: "Products" } },
];

/** What the fake model answers: a decision as the contract describes it. */
export type FakeDecision =
  | { kind: "act"; reason: string; step: ExecutionStep }
  | { kind: "ready_to_check"; reason: string; checks: ExecutionStep[] }
  | { kind: "cannot_continue"; reason: string };

export const act = (step: ExecutionStep, reason = "Avanzo hacia el objetivo."): FakeDecision => ({ kind: "act", reason, step });
export const readyToCheck = (checks: ExecutionStep[], reason = "Ya puedo comprobar el resultado."): FakeDecision => ({
  kind: "ready_to_check",
  reason,
  checks,
});
export const cannotContinue = (reason = "No puedo seguir."): FakeDecision => ({ kind: "cannot_continue", reason });

export const decisionReply = (decision: FakeDecision): string => JSON.stringify(decision);

export type Reply = string | Error;
export type Route = (call: IcaChatRequest, index: number) => Reply;
/** What the fake model answers to the expectation check (`verifyExpectation`); the observation is the page it was given. */
export type SemanticRoute = (observation: string, call: IcaChatRequest) => Reply;

/** Tokens each fake model call reports. */
export const TOKENS_PER_CALL = 10;

export const isVerifyCall = (call: IcaChatRequest): boolean => (call.messages[0]?.content ?? "").startsWith("You are a QA engineer verifying ONE expected result");
export const observationOf = (call: IcaChatRequest): string => /<page_observation>\n([\s\S]*?)\n<\/page_observation>/.exec(userContent(call))?.[1] ?? "";

export const verificationReply = (met: boolean, evidence: string, reason: string): string => JSON.stringify({ met, evidence, reason });
/** The strict default: the expectation is never met. A test that needs a pass says so, with the evidence it wants accepted. */
export const neverMet: SemanticRoute = () => verificationReply(false, "", "La página no muestra el resultado esperado.");

/**
 * A fake ICA client that answers each decision call with `route` (indexed by DECISION, so a verification call in
 * between does not shift a script) and each expectation check with `semantic`. It records every request as plain
 * data, verification included, so a test can scan all of them.
 */
export function routedClient(route: Route, usage = { promptTokens: 7, completionTokens: 3, totalTokens: TOKENS_PER_CALL }, semantic: SemanticRoute = neverMet) {
  const calls: IcaChatRequest[] = [];
  let decisions = 0;
  const client: ChatClient = {
    async chat(call): Promise<IcaChatResult> {
      const { signal: _signal, ...recordable } = call;
      calls.push(structuredClone(recordable));
      const reply = isVerifyCall(call) ? semantic(observationOf(call), call) : route(call, decisions++);
      if (reply instanceof Error) throw reply;
      return { content: reply, model: "claude-sonnet-5-5", finishReason: "stop", usage };
    },
  };
  return { client, calls };
}

/** A fake model that follows a script: one decision per call, the last one repeating. */
export function scriptedClient(decisions: readonly FakeDecision[], semantic: SemanticRoute = neverMet) {
  return routedClient((_call, index) => decisionReply(decisions[Math.min(index, decisions.length - 1)]!), undefined, semantic);
}

export const userContent = (call: IcaChatRequest): string => call.messages.find((message) => message.role === "user")?.content ?? "";
export const caseIdOf = (call: IcaChatRequest): string => /"id":"(TC-\d+)"/.exec(userContent(call))?.[1] ?? "";

export const deps = (client: ChatClient, overrides: Partial<OperationDeps> = {}): OperationDeps => ({
  client,
  model: "claude-sonnet-5-5",
  authorizedModels: [],
  ...overrides,
});

export interface FakePage {
  title?: string;
  text?: string;
  /** The visible plain text the page shows (the optional `pageText` of the snapshot). */
  pageText?: string;
  links?: string[];
}

/** What a `perform` callback may do to the fake browser. */
export interface FakeControl {
  /** Moves the fake browser to another URL, as a click that navigates would. */
  goTo(url: string): void;
  readonly current: string;
}

export interface FakeDriverOptions {
  pages?: Record<string, FakePage>;
  /** Where a URL really lands (a redirect). */
  redirects?: Record<string, string>;
  openResult?: (url: string) => DriverResult | undefined | Promise<DriverResult | undefined>;
  perform?: (step: ExecutionStep, options: PerformOptions, call: number, control: FakeControl) => DriverResult | Promise<DriverResult>;
  snapshotText?: () => string;
  snapshotThrows?: boolean;
}

/** A fake BrowserDriver: no browser, no network. It records what the agent asked of it. */
export function fakeDriver(options: FakeDriverOptions = {}) {
  const log = {
    opened: [] as string[],
    performed: [] as Array<{ step: ExecutionStep; value: string | undefined; timeoutMs: number }>,
    screenshots: [] as string[],
    resets: 0,
    closes: 0,
    snapshots: 0,
  };
  let current = "";
  const control: FakeControl = {
    goTo(url) {
      current = url;
    },
    get current() {
      return current;
    },
  };
  const driver: BrowserDriver = {
    async open(url) {
      log.opened.push(url);
      const result = await options.openResult?.(url);
      if (result !== undefined) return result;
      current = options.redirects?.[url] ?? url;
      return { ok: true };
    },
    async reset() {
      log.resets += 1;
      current = "";
    },
    async snapshot(): Promise<DriverSnapshot> {
      log.snapshots += 1;
      if (options.snapshotThrows === true) throw new Error("snapshot failed");
      const page = options.pages?.[current] ?? {};
      return { url: current, title: page.title ?? "", text: options.snapshotText?.() ?? page.text ?? "", ...(page.pageText === undefined ? {} : { pageText: page.pageText }) };
    },
    async visibleLinks() {
      return options.pages?.[current]?.links ?? [];
    },
    async perform(step, performOptions) {
      log.performed.push({ step, value: performOptions.value, timeoutMs: performOptions.timeoutMs });
      return (await options.perform?.(step, performOptions, log.performed.length, control)) ?? { ok: true };
    },
    async screenshot(label) {
      log.screenshots.push(label);
      return `${label}.png`;
    },
    async close() {
      log.closes += 1;
    },
  };
  return { driver, log };
}
