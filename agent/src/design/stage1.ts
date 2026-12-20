import { z } from "zod";
import {
  AssumptionSchema,
  CONTRACT_VERSION,
  CoverageGapSchema,
  CoverageItemSchema,
  ReviewRequestSchema,
  type AnalyzeTestConditionsResponse,
  type Assumption,
  type CoverageGap,
  type CoverageItem,
  type ReviewRequest,
  type SourceRef,
} from "../contract/index.js";
import { failedResponse, invalidInput, modelFor, runWithRepair, type OperationDeps, type Parsed } from "../chain/runner.js";
import { evaluateGate } from "../gate/index.js";
import { renderKnowledge, routeKnowledge, storyText, techniqueSignals, type TechniqueSignal } from "../knowledge/router.js";
import { dropNulls, extractJson } from "../review/output.js";
import { Tally, buildMeta, targetedRepairCall, type StageEnv, type StageResult } from "./context.js";
import { canonicalizeItems, pruneRedundantItems, type PrunedItem } from "./normalize.js";
import { buildAnalysisMessages, buildTargetedRepair } from "./prompts.js";
import { resolveTemperature, withSampling } from "./sampling.js";
import { describeChecks, remainingChecks, repairableChecks, validateCoverageItems, type FailedCheck } from "./validators.js";

const MAX_REPORTED_ERRORS = 8;

const OUTPUT_KEYS = ["coverageItems", "coverageGaps", "assumptions"] as const;

const Stage1OutputSchema = z.strictObject({
  coverageItems: z.array(CoverageItemSchema),
  coverageGaps: z.array(CoverageGapSchema).default([]),
  assumptions: z.array(AssumptionSchema).default([]),
});

export interface Stage1Output {
  readonly coverageItems: CoverageItem[];
  readonly coverageGaps: CoverageGap[];
  readonly assumptions: Assumption[];
}

const describeRef = (ref: SourceRef) => (ref.id === undefined ? ref.kind : `${ref.kind} ${ref.id}`);

function refError(ref: SourceRef, request: ReviewRequest): string | undefined {
  if (ref.kind === "acceptance_criterion" && !request.acceptanceCriteria.some((criterion) => criterion.id === ref.id)) {
    return `cites ${describeRef(ref)}, which does not exist in the story`;
  }
  if (ref.kind === "context" && (request.context === undefined || request.context.trim() === "")) {
    return "cites the context, but the story has none";
  }
  return undefined;
}

/**
 * Reads a stage 1 reply: the JSON, the shape, the sources it cites and the assumption ids. Anything wrong here is
 * repaired by the normal one-attempt repair of the operation; the structural checks of K-07 come after it.
 * `allowNoItems` is for the targeted repair, which may legitimately return only gaps.
 */
export function parseStage1(content: string, request: ReviewRequest): Parsed<Stage1Output> {
  const raw = extractJson(content);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ["The reply is not a single valid JSON object."] };
  }
  const output = dropNulls(raw) as Record<string, unknown>;
  const unexpected = Object.keys(output).filter((key) => !(OUTPUT_KEYS as readonly string[]).includes(key));
  if (unexpected.length > 0) {
    return { ok: false, errors: [`Unexpected keys: ${unexpected.join(", ")}. Use only the specified keys.`] };
  }
  const parsed = Stage1OutputSchema.safeParse(output);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.slice(0, MAX_REPORTED_ERRORS).map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`),
    };
  }

  const errors: string[] = [];
  for (const item of parsed.data.coverageItems) {
    for (const ref of item.sourceRefs) {
      const problem = refError(ref, request);
      if (problem !== undefined) errors.push(`Coverage item ${item.id} ${problem}.`);
    }
  }
  for (const gap of parsed.data.coverageGaps) {
    const problem = refError(gap.sourceRef, request);
    if (problem !== undefined) errors.push(`A coverage gap ${problem}.`);
  }
  const inherited = new Set(request.casesInput?.assumptions.map((assumption) => assumption.id) ?? []);
  const declared = parsed.data.assumptions.map((assumption) => assumption.id);
  const clashes = declared.filter((id) => inherited.has(id));
  if (clashes.length > 0) {
    errors.push(`Assumption ${clashes.join(", ")} already exists in the input. Declare only new assumptions with new ids.`);
  }
  if (new Set(declared).size !== declared.length) errors.push("Assumption ids must be unique.");
  for (const assumption of parsed.data.assumptions) {
    const problem = refError(assumption.sourceRef, request);
    if (problem !== undefined) errors.push(`Assumption ${assumption.id} ${problem}.`);
  }
  if (errors.length > 0) return { ok: false, errors: errors.slice(0, MAX_REPORTED_ERRORS) };
  return { ok: true, value: parsed.data };
}

const sameGap = (a: CoverageGap, b: CoverageGap) => a.sourceRef.kind === b.sourceRef.kind && (a.sourceRef.id ?? "") === (b.sourceRef.id ?? "");

const NUMBER_IN_TEXT = /\d+(?:[.,]\d+)?/;

/**
 * What a criterion's own text says it can be tested with: the router's technique signals, and, when it has none, a bare
 * number. "Applicants with a credit score of 700 or more are approved" names no unit and no limit word, so the router
 * sees nothing, but a criterion that states a value is testable: a gap on it is a gap on a testable criterion (real v3 run).
 */
function signalsOfCriterion(text: string): TechniqueSignal[] {
  const found = techniqueSignals(text);
  if (found.length > 0) return found;
  const number = NUMBER_IN_TEXT.exec(text)?.[0];
  return number === undefined ? [] : [{ kind: "boundary", evidence: [number] }];
}

/** The union of two gap lists: one entry per source, the first reason wins. */
const mergeGaps = (first: readonly CoverageGap[], second: readonly CoverageGap[]): CoverageGap[] => [
  ...first,
  ...second.filter((gap) => !first.some((existing) => sameGap(existing, gap))),
];

export interface Stage1Result {
  /** In canonical order, with the ids CI-001, CI-002... */
  readonly items: CoverageItem[];
  readonly gaps: CoverageGap[];
  readonly assumptions: Assumption[];
  /** The checks that still fail after the one targeted repair. Empty when the analysis is complete. */
  readonly failed: FailedCheck[];
  /** Reasons a targeted repair could not be used (the call failed or its reply was rejected). */
  readonly repairProblems: string[];
  /** Items the model proposed that the program removed as redundant, with the reason. */
  readonly pruned: PrunedItem[];
}

/** Stage 1 (K-05): the model proposes the coverage items, the validators check them, one targeted repair adds what is missing. */
export async function runStage1(env: StageEnv): Promise<StageResult<Stage1Result>> {
  const { request, deps, model, tally } = env;
  const criteria = request.acceptanceCriteria.map((criterion) => criterion.id);
  const conversation = buildAnalysisMessages(request, renderKnowledge(env.route.modules), deps.runTag);

  let accepted = "";
  const run = await runWithRepair({
    deps: { ...deps, client: env.sampling.client },
    model,
    messages: conversation,
    label: "test analysis",
    parse: (content, meta) => {
      const parsed = parseStage1(content, request);
      if (!parsed.ok) return parsed;
      accepted = content;
      return { ok: true, value: { output: parsed.value, meta } };
    },
  });
  if (!run.ok) return { ok: false, response: run.response };
  tally.add(run.value.meta);

  // What the story's own words call for (K-07): the router's signals, read once; the validators require their items.
  const signals = techniqueSignals(storyText(request));
  const criterionSignals = new Map(request.acceptanceCriteria.map((criterion) => [criterion.id, signalsOfCriterion(criterion.text)] as const));
  const criterionText = new Map(request.acceptanceCriteria.map((criterion) => [criterion.id, criterion.text] as const));
  const keepTransitions = signals.some((signal) => signal.kind === "state");
  /** Canonical order and ids, then the smallest sufficient set: what the code removes is kept in `pruned`, never silently. */
  const pruned: PrunedItem[] = [];
  const settle = (raw: readonly CoverageItem[], currentGaps: readonly CoverageGap[]): CoverageItem[] => {
    // A gap on a criterion that states a concrete value is not trusted to mean "nothing to test": its items stay.
    const gappedCriteria = new Set(
      currentGaps.flatMap((gap) =>
        gap.sourceRef.kind === "acceptance_criterion" && gap.sourceRef.id !== undefined && (criterionSignals.get(gap.sourceRef.id)?.length ?? 0) === 0 ? [gap.sourceRef.id] : [],
      ),
    );
    const result = pruneRedundantItems(canonicalizeItems(raw, criteria), { gappedCriteria, keepTransitions });
    pruned.push(...result.pruned);
    return canonicalizeItems(result.items, criteria);
  };

  let gaps = mergeGaps(run.value.output.coverageGaps, []);
  let items = settle(run.value.output.coverageItems, gaps);
  let assumptions = run.value.output.assumptions;
  const validate = (current: readonly CoverageItem[], currentGaps: readonly CoverageGap[]) =>
    validateCoverageItems(current, { criteria, gaps: currentGaps.map((gap) => gap.sourceRef), signals, criterionSignals, criterionText });

  let checks = validate(items, gaps);
  const repairProblems: string[] = [];
  const toRepair = repairableChecks(checks);
  if (toRepair.length > 0) {
    const outcome = await targetedRepairCall({
      env,
      conversation: [...conversation, { role: "assistant", content: accepted }],
      repair: buildTargetedRepair("analysis", toRepair),
      parse: (content) => parseStage1(content, request),
    });
    if ("cancelled" in outcome) return { ok: false, response: outcome.cancelled };
    if (outcome.ok) {
      // The items that exist stay; the new ones are appended, and the canonical order gives everything its final id.
      const merged = [...items, ...outcome.value.coverageItems];
      const mergedGaps = mergeGaps(gaps, outcome.value.coverageGaps);
      // A gap and an item for the same criterion contradict each other: once the repair gave a criterion an item, the gap is
      // withdrawn by the program, whether or not the model repeated or dropped it.
      const citedByRepair = new Set(outcome.value.coverageItems.flatMap((item) => item.sourceRefs.map((ref) => (ref.kind === "acceptance_criterion" ? ref.id : undefined))));
      gaps = mergedGaps.filter((gap) => !(gap.sourceRef.kind === "acceptance_criterion" && gap.sourceRef.id !== undefined && citedByRepair.has(gap.sourceRef.id)));
      items = settle(merged, gaps);
      // What the repair says is missing goes where the policy puts it: in the assumptions the new items rely on.
      const known = new Set(assumptions.map((assumption) => assumption.id));
      assumptions = [...assumptions, ...outcome.value.assumptions.filter((assumption) => !known.has(assumption.id))];
      checks = validate(items, gaps);
    } else {
      repairProblems.push(outcome.reason);
    }
  }

  return { ok: true, value: { items, gaps, assumptions, failed: remainingChecks(checks), repairProblems, pruned } };
}

/**
 * The operation of stage 1 (K-05): the test analysis of a story whose cases are about to be written. Same pattern as
 * the other operations: gate, model validation, lenient parse with one repair, and the `completed | failed | blocked`
 * envelope. It never throws. The input is a `cases` request.
 */
export async function analyzeTestConditions(input: unknown, deps: OperationDeps): Promise<AnalyzeTestConditionsResponse> {
  const parsedRequest = ReviewRequestSchema.safeParse(input);
  if (!parsedRequest.success) return invalidInput(parsedRequest.error);
  const request = parsedRequest.data;
  if (request.mode !== "cases" || request.casesInput === undefined) {
    return failedResponse("input_invalid", "The test analysis needs a request in cases mode with casesInput.", false);
  }

  const gate = evaluateGate(request, modelFor(request, deps), { authorizedModels: deps.authorizedModels });
  if (!gate.allowed) return gate.response;

  const route = routeKnowledge(request, {
    purpose: "test_analysis",
    ...(deps.knowledgeModules === undefined ? {} : { modules: deps.knowledgeModules }),
    ...(deps.knowledgeBudgetTokens === undefined ? {} : { budgetTokens: deps.knowledgeBudgetTokens }),
  });
  const env: StageEnv = {
    request,
    deps,
    model: gate.model,
    route,
    tally: new Tally(),
    sampling: withSampling(deps.client, resolveTemperature(deps.temperature)),
  };
  const result = await runStage1(env);
  if (!result.ok) return result.response;

  const { items, gaps, assumptions, failed, pruned } = result.value;
  return {
    status: "completed",
    contractVersion: CONTRACT_VERSION,
    reviewStatus: "proposed",
    coverageItems: items,
    coverageGaps: gaps,
    assumptions,
    meta: buildMeta(env, gate.model, {
      coverage: {
        items: items.length,
        covered: 0,
        mainFlowCovered: items.some((item) => item.kind === "main_flow"),
        status: failed.length === 0 ? "complete" : "partial",
        ...(failed.length === 0 ? {} : { failedChecks: describeChecks(failed) }),
        ...(pruned.length === 0 ? {} : { pruned: pruned.map(({ code, item }) => `${code}: ${item.description}`) }),
      },
    }),
  };
}
