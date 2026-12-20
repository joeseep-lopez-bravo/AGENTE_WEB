import {
  type Assumption,
  type CompletedResponse,
  type CoverageGap,
  type CoverageItem,
  type ResponseMeta,
  type ReviewRequest,
  type TestCase,
} from "../contract/index.js";
import { runWithRepair, type Parsed } from "../chain/runner.js";
import { renderKnowledge } from "../knowledge/router.js";
import { dropNulls, extractJson, parseModelOutput } from "../review/output.js";
import { targetedRepairCall, type StageEnv, type StageResult } from "./context.js";
import { normalizeCases } from "./normalize.js";
import { buildDesignMessages, buildTargetedRepair } from "./prompts.js";
import { remainingChecks, repairableChecks, validateCases, type FailedCheck } from "./validators.js";
import type { Stage1Result } from "./stage1.js";

const STAGE2_KEYS = ["assessment", "assumptions", "testCases", "findings", "questions", "coverageGaps"] as const;

type RawCase = Record<string, unknown>;

interface Stage2Draft {
  /** The parsed response of the call, with the cases as the model numbered them. */
  readonly response: CompletedResponse;
  /** The raw reply objects of the cases, so a repair can merge into them. */
  readonly rawCases: RawCase[];
  readonly assessment: unknown;
  readonly modelAssumptions: unknown[];
}

const sameRef = (a: { kind: string; id?: string | undefined }, b: { kind: string; id?: string | undefined }) => a.kind === b.kind && (a.id ?? "") === (b.id ?? "");

/**
 * The criteria that no returned case cites and no gap declares. While the design is still being checked they are
 * listed as "pending" gaps so the general review rules (every criterion has a case or a gap) do not reject a reply that
 * only lacks a case: the validators of K-07 own that check, and its repair asks for exactly the missing cases.
 */
function pendingGaps(request: ReviewRequest, cases: readonly RawCase[], gaps: readonly CoverageGap[]): CoverageGap[] {
  const cited = new Set(
    cases.flatMap((testCase) => (Array.isArray(testCase["sourceRefs"]) ? (testCase["sourceRefs"] as Array<{ kind?: string; id?: string }>) : [])).filter((ref) => ref.kind === "acceptance_criterion").map((ref) => ref.id),
  );
  return request.acceptanceCriteria
    .filter((criterion) => !cited.has(criterion.id) && !gaps.some((gap) => sameRef(gap.sourceRef, { kind: "acceptance_criterion", id: criterion.id })))
    .map((criterion) => ({ sourceRef: { kind: "acceptance_criterion" as const, id: criterion.id }, reason: "Pending: the test cases are still being checked." }));
}

/** Runs the general review rules of the `cases` mode over the cases the model wrote, with the analysis gaps and assumptions. */
function parseDesign(
  request: ReviewRequest,
  stage1: Pick<Stage1Result, "gaps" | "assumptions">,
  assessment: unknown,
  modelAssumptions: readonly unknown[],
  rawCases: readonly RawCase[],
  meta: ResponseMeta,
): Parsed<Stage2Draft> {
  const known = new Set(stage1.assumptions.map((assumption) => assumption.id));
  const assumptions = [
    ...stage1.assumptions,
    ...modelAssumptions.filter((item) => typeof item === "object" && item !== null && !known.has((item as { id?: string }).id ?? "")),
  ];
  const candidate = {
    assessment,
    findings: [],
    questions: [],
    assumptions,
    testCases: rawCases,
    coverageGaps: [...stage1.gaps, ...pendingGaps(request, rawCases, stage1.gaps)],
  };
  const parsed = parseModelOutput(JSON.stringify(candidate), request, meta);
  if (!parsed.ok) return parsed;
  return { ok: true, value: { response: parsed.response, rawCases: [...rawCases], assessment, modelAssumptions: [...modelAssumptions] } };
}

function parseStage2(content: string, request: ReviewRequest, stage1: Stage1Result, meta: ResponseMeta): Parsed<Stage2Draft> {
  const raw = extractJson(content);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ["The reply is not a single valid JSON object."] };
  }
  const output = dropNulls(raw) as Record<string, unknown>;
  const unexpected = Object.keys(output).filter((key) => !(STAGE2_KEYS as readonly string[]).includes(key));
  if (unexpected.length > 0) {
    return { ok: false, errors: [`Unexpected keys: ${unexpected.join(", ")}. Use only the specified keys.`] };
  }
  if (!Array.isArray(output["testCases"])) {
    return { ok: false, errors: ["testCases must be an array with one test case per coverage item."] };
  }
  const cases = output["testCases"].filter((item): item is RawCase => typeof item === "object" && item !== null && !Array.isArray(item));
  if (cases.length !== output["testCases"].length) {
    return { ok: false, errors: ["Every element of testCases must be an object."] };
  }
  // findings, questions and coverageGaps are settled before this stage: what a model returns there is ignored, except
  // that a finding or a question is an error, as in the single-call cases mode.
  const findings = Array.isArray(output["findings"]) ? output["findings"] : [];
  const questions = Array.isArray(output["questions"]) ? output["questions"] : [];
  if (findings.length > 0 || questions.length > 0) {
    return { ok: false, errors: ["In cases mode findings and questions must be empty arrays: the analysis already exists."] };
  }
  const modelAssumptions = Array.isArray(output["assumptions"]) ? output["assumptions"] : [];
  return parseDesign(request, stage1, output["assessment"], modelAssumptions, cases, meta);
}

export interface Stage2Result {
  readonly response: CompletedResponse;
  /** In the order of the items, one per item that has a case, with the ids TC-001... */
  readonly cases: TestCase[];
  readonly failed: FailedCheck[];
  readonly repairProblems: string[];
}

/** The repair reply: a `testCases` array. Its cases are checked when they are merged and parsed with the rest. */
function parseDesignRepair(content: string): Parsed<RawCase[]> {
  const raw = extractJson(content);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ["The reply is not a single valid JSON object."] };
  }
  const cases = (dropNulls(raw) as { testCases?: unknown }).testCases;
  if (!Array.isArray(cases) || cases.some((item) => typeof item !== "object" || item === null || Array.isArray(item))) {
    return { ok: false, errors: ["testCases must be an array of test cases."] };
  }
  return { ok: true, value: cases as RawCase[] };
}

/** Stage 2 (K-06): one case per coverage item, checked by the validators, with one targeted repair for what is missing. */
export async function runStage2(env: StageEnv, stage1: Stage1Result): Promise<StageResult<Stage2Result>> {
  const { request, deps, model, tally } = env;
  const items: readonly CoverageItem[] = stage1.items;
  const conversation = buildDesignMessages(
    request,
    { items, gaps: stage1.gaps, assumptions: stage1.assumptions as Assumption[] },
    renderKnowledge(env.route.modules),
    deps.runTag,
  );

  let accepted = "";
  const run = await runWithRepair({
    deps: { ...deps, client: env.sampling.client },
    model,
    messages: conversation,
    label: "test design",
    parse: (content, meta) => {
      const parsed = parseStage2(content, request, stage1, meta);
      if (!parsed.ok) return parsed;
      accepted = content;
      return { ok: true, value: parsed.value };
    },
  });
  if (!run.ok) return { ok: false, response: run.response };
  tally.add(run.value.response.meta);

  let draft = run.value;
  const tidy = (current: Stage2Draft) => normalizeCases(current.response.testCases, items);
  let cases = tidy(draft);
  let checks = validateCases(cases, items);
  const repairProblems: string[] = [];

  const toRepair = repairableChecks(checks);
  if (toRepair.length > 0) {
    const outcome = await targetedRepairCall({
      env,
      conversation: [...conversation, { role: "assistant", content: accepted }],
      repair: buildTargetedRepair("design", toRepair),
      parse: parseDesignRepair,
    });
    if ("cancelled" in outcome) return { ok: false, response: outcome.cancelled };
    if (outcome.ok) {
      // The repaired items replace what the model wrote for them; the other cases stay as they are.
      const replaced = new Set(outcome.value.map((testCase) => testCase["coverageItemId"]).filter((id): id is string => typeof id === "string"));
      const kept = draft.rawCases.filter((testCase) => !(typeof testCase["coverageItemId"] === "string" && replaced.has(testCase["coverageItemId"])));
      const merged = parseDesign(request, stage1, draft.assessment, draft.modelAssumptions, [...kept, ...outcome.value], draft.response.meta);
      if (merged.ok) {
        draft = merged.value;
        cases = tidy(draft);
        checks = validateCases(cases, items);
      } else {
        repairProblems.push(`the repaired cases were rejected: ${merged.errors.slice(0, 3).join(" | ")}`);
      }
    } else {
      repairProblems.push(outcome.reason);
    }
  }

  return { ok: true, value: { response: draft.response, cases, failed: remainingChecks(checks), repairProblems } };
}
