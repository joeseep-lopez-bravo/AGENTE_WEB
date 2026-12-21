import { ReviewRequestSchema, linkTestData, type ReviewResponse } from "../contract/index.js";
import { invalidInput, modelFor, runWithRepair, type ChatClient, type OperationDeps } from "../chain/runner.js";
import { designCases } from "../design/pipeline.js";
import { gherkinCorpus } from "../design/gherkin.js";
import { evaluateGate } from "../gate/index.js";
import { renderKnowledge, routeKnowledge } from "../knowledge/router.js";
import { parseModelOutput } from "./output.js";
import { buildMessages } from "./prompt.js";

export type { ChatClient };

/** Everything a review needs to talk to ICA: the same dependencies as the chain operations. */
export type ReviewDeps = OperationDeps;

/**
 * Reviews a story. `full` (the default) also proposes test cases, in one call, exactly as before; `analysis` returns
 * findings, questions and gaps only, with the review knowledge in its prompt (K-09); `cases` writes the cases of a story
 * whose analysis and human answers are in `casesInput`, in two stages by default (K-06) or in the original single call
 * when `deps.casesPipeline` is "single". Never throws: every outcome is a ReviewResponse.
 */
export async function reviewStory(input: unknown, deps: ReviewDeps): Promise<ReviewResponse> {
  const parsedRequest = ReviewRequestSchema.safeParse(input);
  if (!parsedRequest.success) return invalidInput(parsedRequest.error);
  const request = parsedRequest.data;

  const gate = evaluateGate(request, modelFor(request, deps), { authorizedModels: deps.authorizedModels });
  if (!gate.allowed) return gate.response;

  if (request.mode === "cases" && deps.casesPipeline !== "single") {
    return designCases(request, deps, gate.model);
  }

  const knowledge =
    request.mode === "analysis"
      ? renderKnowledge(
          routeKnowledge(request, {
            purpose: "analysis",
            ...(deps.knowledgeModules === undefined ? {} : { modules: deps.knowledgeModules }),
            ...(deps.knowledgeBudgetTokens === undefined ? {} : { budgetTokens: deps.knowledgeBudgetTokens }),
          }).modules,
        )
      : "";

  const run = await runWithRepair({
    deps,
    model: gate.model,
    messages: buildMessages(request, deps.runTag, knowledge),
    label: "review",
    parse: (content, meta) => {
      const parsed = parseModelOutput(content, request, meta);
      return parsed.ok ? { ok: true, value: parsed.response } : parsed;
    },
  });
  if (!run.ok) return run.response;
  // The single-call cases pipeline writes the same convention: every value typed is a name in the steps (`linkTestData`).
  if (request.mode === "cases" && run.value.status === "completed") {
    const linked = linkTestData(run.value.testCases, { language: request.language, corpus: gherkinCorpus(request) });
    return linked.changedIds.length === 0 ? run.value : { ...run.value, testCases: linked.cases };
  }
  return run.value;
}
