import type { IcaChatRequest, IcaChatResult } from "../src/ica/index.js";
import type { ChatClient } from "../src/review/index.js";
import type { KnowledgeModule, KnowledgeModuleId } from "../src/knowledge/index.js";
import { KNOWLEDGE_MODULE_IDS } from "../src/knowledge/index.js";

/** A login story with three criteria: a main flow, a lockout (states) and a session limit (a boundary). */
export const LOGIN_REQUEST = {
  title: "Sign in",
  story: "As a registered user, I want to sign in with my email and password, so that I can reach my account.",
  acceptanceCriteria: [
    { id: "AC-1", text: "A user can sign in with a valid email and password." },
    { id: "AC-2", text: "After 3 failed attempts the account is locked for 15 minutes." },
    { id: "AC-3", text: "The session expires after 30 minutes of inactivity." },
  ],
  language: "en",
  dataAuthorization: { classification: "synthetic" },
  mode: "cases",
  casesInput: { closed: true },
};

export const casesRequest = (patch: Record<string, unknown> = {}, input: Record<string, unknown> = {}) => ({
  ...LOGIN_REQUEST,
  ...patch,
  casesInput: { ...LOGIN_REQUEST.casesInput, ...input },
});

const story = { kind: "story" };
const ac = (n: number) => ({ kind: "acceptance_criterion", id: `AC-${n}` });

export interface ItemSpec {
  id?: string;
  sourceRefs: object[];
  technique: string;
  kind: string;
  description: string;
  risk?: string;
  group?: string;
}

const item = (spec: ItemSpec, position: number) => ({
  id: spec.id ?? `CI-${String(position).padStart(3, "0")}`,
  sourceRefs: spec.sourceRefs,
  technique: spec.technique,
  kind: spec.kind,
  description: spec.description,
  risk: spec.risk ?? "medium",
  ...(spec.group === undefined ? {} : { group: spec.group }),
});

export const MAIN_FLOW: ItemSpec = { sourceRefs: [story, ac(1)], technique: "acceptance_criteria_based", kind: "main_flow", description: "A registered user signs in with a valid email and password", risk: "high" };
export const REJECT_PASSWORD: ItemSpec = { sourceRefs: [ac(1)], technique: "error_guessing", kind: "negative", description: "A wrong password is rejected" };
// The descriptions of items that share a source and a kind are in alphabetical order: that is the canonical order (K-08).
export const LOCK_ON_THIRD: ItemSpec = { sourceRefs: [ac(2)], technique: "state_transition", kind: "transition", description: "Account locked on the third failed attempt", risk: "high" };
export const LOCKED_REFUSES: ItemSpec = { sourceRefs: [ac(2)], technique: "state_transition", kind: "transition", description: "Locked account cannot sign in" };
/** The story states a 30 minute limit, so the analysis needs partitions as well as boundaries (a signal of the router). */
export const SESSION_SHORT_CLASS: ItemSpec = { sourceRefs: [ac(3)], technique: "equivalence_partitioning", kind: "partition", description: "Class 1 (valid): a session idle under the limit stays active" };
export const SESSION_LONG_CLASS: ItemSpec = { sourceRefs: [ac(3)], technique: "equivalence_partitioning", kind: "partition", description: "Class 2 (invalid): a session idle over the limit expires" };
export const SESSION_ACTIVE: ItemSpec = { sourceRefs: [ac(3)], technique: "boundary_value_analysis", kind: "boundary", description: "Below the limit: the session is still active after 29 minutes", group: "inactivity limit 30 minutes" };
export const SESSION_EXPIRED: ItemSpec = { sourceRefs: [ac(3)], technique: "boundary_value_analysis", kind: "boundary", description: "Past the limit: the session is expired after 30 minutes", group: "inactivity limit 30 minutes" };

/**
 * The complete analysis of the login story: eight items in canonical order, every criterion covered, every minimum met and
 * every signal of the story (a limit, a lockout) answered with the items of its technique.
 */
export const FULL_ITEMS: ItemSpec[] = [MAIN_FLOW, REJECT_PASSWORD, LOCK_ON_THIRD, LOCKED_REFUSES, SESSION_SHORT_CLASS, SESSION_LONG_CLASS, SESSION_ACTIVE, SESSION_EXPIRED];

export const analysisReply = (specs: readonly ItemSpec[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ coverageItems: specs.map(item), coverageGaps: [], assumptions: [], ...extra });

/** A test case for a coverage item, with the fields the single-call mode also asks for. */
export const caseFor = (id: string, spec: ItemSpec, overrides: Record<string, unknown> = {}) => ({
  id: `TC-${id.slice(3)}`,
  title: spec.description,
  sourceRefs: spec.sourceRefs,
  technique: spec.technique,
  techniqueRationale: `Fits the item: ${spec.kind}`,
  type: spec.kind === "boundary" ? "boundary" : spec.kind === "negative" ? "negative" : "positive",
  priority: "medium",
  preconditions: [],
  testData: [],
  steps: ["Do the thing"],
  expectedResult: "The expected thing happens",
  missingInformation: [],
  assumptionIds: [],
  coverageItemId: id,
  ...overrides,
});

export const designReply = (specs: readonly ItemSpec[], overrides: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    assessment: "ready",
    assumptions: [],
    testCases: specs.map((spec, index) => caseFor(`CI-${String(index + 1).padStart(3, "0")}`, spec, overrides)),
    ...extra,
  });

/** The design reply for FULL_ITEMS (whose canonical ids are CI-001..CI-006 in order) without the cases of some items. */
export const designReplyWithout = (omit: readonly ItemSpec[], overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    assessment: "ready",
    assumptions: [],
    testCases: FULL_ITEMS.flatMap((spec, index) => (omit.includes(spec) ? [] : [caseFor(`CI-${String(index + 1).padStart(3, "0")}`, spec, overrides)])),
  });

interface PromptItem {
  id: string;
  sourceRefs: object[];
  technique: string;
  kind: string;
  description: string;
}

/** The coverage items the design stage was given, read back from its prompt: what a real model would read. */
export function itemsInPrompt(call: IcaChatRequest): PromptItem[] {
  const text = call.messages[1]!.content;
  const json = text.slice(text.indexOf("<story_input>") + "<story_input>".length, text.indexOf("</story_input>"));
  return (JSON.parse(json) as { coverageItems: PromptItem[] }).coverageItems;
}

/** A well-behaved design reply: one case for every item the prompt lists, except those `skip` says to leave out. */
export function designFromPrompt(call: IcaChatRequest, skip: (item: PromptItem) => boolean = () => false, overrides: Record<string, unknown> = {}): string {
  const cases = itemsInPrompt(call).filter((entry) => !skip(entry)).map((entry) => caseFor(entry.id, entry as unknown as ItemSpec, overrides));
  return JSON.stringify({ assessment: "ready", assumptions: [], testCases: cases });
}

export type CallKind = "analysis" | "design" | "targeted" | "rejected";

export function kindOf(call: IcaChatRequest): CallKind {
  const last = call.messages[call.messages.length - 1]!.content;
  if (last.startsWith("Your previous reply is accepted except")) return "targeted";
  if (last.startsWith("Your previous reply was rejected")) return "rejected";
  return call.messages[0]!.content.includes("TEST ANALYSIS") ? "analysis" : "design";
}

/** What a stage the targeted repair belongs to: it is the call after the accepted reply of that stage. */
export function stageOfTargeted(call: IcaChatRequest): "analysis" | "design" {
  return call.messages[0]!.content.includes("TEST ANALYSIS") ? "analysis" : "design";
}

export type Handler = (call: IcaChatRequest, index: number) => string | Error;

/** A fake ICA client: a handler answers each call; every call is recorded with its messages and temperature. */
export function scriptedClient(handler: Handler) {
  const calls: IcaChatRequest[] = [];
  const client: ChatClient = {
    async chat(call): Promise<IcaChatResult> {
      const { signal: _signal, ...recordable } = call;
      calls.push(structuredClone(recordable));
      const reply = handler(call, calls.length - 1);
      if (reply instanceof Error) throw reply;
      return { content: reply, model: "fake-model", finishReason: "stop", usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 } };
    },
  };
  return { client, calls };
}

/** The happy path: the analysis, then the design. Any other call is a test error. */
export const happyHandler = (specs: readonly ItemSpec[] = FULL_ITEMS): Handler => (call) => {
  const kind = kindOf(call);
  if (kind === "analysis") return analysisReply(specs);
  if (kind === "design") return designFromPrompt(call);
  return new Error(`Unexpected ${kind} call`);
};

export const baseDeps = (client: ChatClient, extra: Record<string, unknown> = {}) => ({
  client,
  model: "fake-model",
  authorizedModels: [] as string[],
  ...extra,
});

/** Small test modules with a recognizable content, for the prompts of the stages. */
export const testModule = (id: KnowledgeModuleId, tokensEstimate = 50): KnowledgeModule => ({
  id,
  title: `Module ${id}`,
  appliesWhen: "test",
  tokensEstimate,
  content: `CONTENT-OF-${id}`,
  sources: ["0.0.0"],
});
export const TEST_MODULES = KNOWLEDGE_MODULE_IDS.map((id) => testModule(id));

/** A small deterministic random generator, so a "model that varies" varies the same way in every run. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
