import {
  CONTRACT_VERSION,
  CompletedResponseSchema,
  type CompletedResponse,
  type CoverageGap,
  type CoverageSummary,
  type ReviewRequest,
  type ReviewResponse,
} from "../contract/index.js";
import { failedResponse, type OperationDeps } from "../chain/runner.js";
import { KNOWLEDGE_VERSION } from "../knowledge/modules/index.js";
import { routeKnowledge } from "../knowledge/router.js";
import { Tally, buildMeta, type StageEnv } from "./context.js";
import { resolveTemperature, withSampling } from "./sampling.js";
import { runStage1 } from "./stage1.js";
import { runStage2 } from "./stage2.js";
import { describeChecks, type FailedCheck } from "./validators.js";

/**
 * The two-stage `cases` pipeline (K-06): test analysis, validators, test design, validators, with one targeted repair per
 * stage. It returns the same `cases` response as the single-call mode, plus the knowledge and the coverage in `meta`.
 * It never throws: a stage that fails after its normal repair returns the usual failure envelope naming the stage, and a
 * validator that still fails after its targeted repair returns a `partial` coverage summary, never silently.
 */
export async function designCases(request: ReviewRequest, deps: OperationDeps, model: string): Promise<ReviewResponse> {
  const tally = new Tally();
  const sampling = withSampling(deps.client, resolveTemperature(deps.temperature));
  const routeBase = {
    ...(deps.knowledgeModules === undefined ? {} : { modules: deps.knowledgeModules }),
    ...(deps.knowledgeBudgetTokens === undefined ? {} : { budgetTokens: deps.knowledgeBudgetTokens }),
  };

  const analysisRoute = routeKnowledge(request, { ...routeBase, purpose: "test_analysis" });
  const analysisEnv: StageEnv = { request, deps, model, route: analysisRoute, tally, sampling };
  const analysis = await runStage1(analysisEnv);
  if (!analysis.ok) return stageFailure(analysis.response, "test analysis (stage 1)");
  const stage1 = analysis.value;

  const designRoute = routeKnowledge(request, { ...routeBase, purpose: "design", techniques: stage1.items.map((item) => item.technique) });
  const designEnv: StageEnv = { ...analysisEnv, route: designRoute };
  const moduleIds = [...new Set([...analysisRoute.modules, ...designRoute.modules].map((module) => module.id))];
  const knowledgeMeta = moduleIds.length === 0 ? {} : { knowledgeVersion: KNOWLEDGE_VERSION, knowledgeModules: moduleIds };

  const inherited = (request.casesInput?.assumptions ?? []).map(({ id, statement, sourceRef }) => ({ id, statement, sourceRef }));
  const problems = [...stage1.repairProblems.map((reason) => `targeted_repair_stage_1: ${reason}`)];
  let failed: FailedCheck[] = [...stage1.failed];

  let response: CompletedResponse;
  if (stage1.items.length === 0) {
    // Nothing to write cases for: the analysis found no testable item. The gaps say why; the main-flow check says it too.
    response = {
      status: "completed",
      contractVersion: CONTRACT_VERSION,
      reviewStatus: "proposed",
      mode: "cases",
      assessment: "not_testable",
      findings: [],
      questions: [],
      assumptions: [...inherited, ...stage1.assumptions],
      testCases: [],
      coverageGaps: stage1.gaps.length > 0 ? stage1.gaps : [{ sourceRef: { kind: "story" }, reason: "The test analysis found nothing in this story that can be tested as written." }],
      meta: buildMeta(designEnv, model),
    };
  } else {
    const design = await runStage2(designEnv, stage1);
    if (!design.ok) return stageFailure(design.response, "test design (stage 2)");
    failed = [...failed, ...design.value.failed];
    problems.push(...design.value.repairProblems.map((reason) => `targeted_repair_stage_2: ${reason}`));
    // A criterion that no case reaches in the end is declared, so the response never claims coverage it does not have.
    const cited = new Set(design.value.cases.flatMap((testCase) => testCase.sourceRefs).map((ref) => (ref.kind === "acceptance_criterion" ? ref.id : undefined)));
    const gapped = (id: string) => stage1.gaps.some((gap) => gap.sourceRef.kind === "acceptance_criterion" && gap.sourceRef.id === id);
    const uncovered: CoverageGap[] = request.acceptanceCriteria
      .filter((criterion) => !cited.has(criterion.id) && !gapped(criterion.id))
      .map((criterion) => ({ sourceRef: { kind: "acceptance_criterion" as const, id: criterion.id }, reason: "No test case could be produced for this criterion (partial result)." }));
    response = { ...design.value.response, mode: "cases", testCases: design.value.cases, coverageGaps: [...stage1.gaps, ...uncovered] };
  }

  const withCase = new Set(response.testCases.map((testCase) => testCase.coverageItemId));
  const mainFlow = stage1.items.find((item) => item.kind === "main_flow");
  const failedChecks = [...describeChecks(failed), ...problems];
  const prunedLines = stage1.pruned.map(({ code, item }) => `${code}: ${item.description}`);
  const coverage: CoverageSummary = {
    items: stage1.items.length,
    covered: stage1.items.filter((item) => withCase.has(item.id)).length,
    mainFlowCovered: mainFlow !== undefined && withCase.has(mainFlow.id),
    status: failedChecks.length === 0 ? "complete" : "partial",
    ...(failedChecks.length === 0 ? {} : { failedChecks }),
    ...(prunedLines.length === 0 ? {} : { pruned: prunedLines }),
  };

  const final: CompletedResponse = {
    ...response,
    meta: buildMeta(designEnv, response.meta.model, { coverageItems: stage1.items, coverage, ...knowledgeMeta, ...(request.gherkin === true ? { gherkin: true } : {}) }),
  };
  const checked = CompletedResponseSchema.safeParse(final);
  if (!checked.success) {
    return failedResponse("internal_error", "The two-stage design produced a response that does not meet the contract.", false);
  }
  return checked.data;
}

/** The errors that come from a model call: the stage that made it is part of the message, so a failure can be placed. */
const CALL_ERRORS: readonly string[] = ["invalid_model_output", "ica_unavailable", "ica_bad_request", "ica_auth_failed", "timeout"];

/**
 * The failure envelope of a stage names the stage. A cancellation (an internal error) keeps its own message; so does the
 * code and the retry flag of every failure: only the text gains the stage, which is how a failed record tells which of the
 * two calls it was.
 */
function stageFailure(response: Extract<ReviewResponse, { status: "failed" }>, stage: string): ReviewResponse {
  if (!CALL_ERRORS.includes(response.error.code)) return response;
  return { ...response, error: { ...response.error, message: `The ${stage} failed. ${response.error.message}` } };
}
