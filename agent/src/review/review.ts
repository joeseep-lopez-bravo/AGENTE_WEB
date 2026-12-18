import { ReviewRequestSchema, type ReviewResponse } from "../contract/index.js";
import { invalidInput, modelFor, runWithRepair, type ChatClient, type OperationDeps } from "../chain/runner.js";
import { evaluateGate } from "../gate/index.js";
import { parseModelOutput } from "./output.js";
import { buildMessages } from "./prompt.js";

export type { ChatClient };

/** Everything a review needs to talk to ICA: the same dependencies as the chain operations. */
export type ReviewDeps = OperationDeps;

/**
 * Reviews a story. `full` (the default) also proposes test cases; `analysis` returns findings, questions and gaps
 * only; `cases` writes the cases of a story whose analysis and human answers are in `casesInput`.
 * Never throws: every outcome is a ReviewResponse.
 */
export async function reviewStory(input: unknown, deps: ReviewDeps): Promise<ReviewResponse> {
  const parsedRequest = ReviewRequestSchema.safeParse(input);
  if (!parsedRequest.success) return invalidInput(parsedRequest.error);
  const request = parsedRequest.data;

  const gate = evaluateGate(request, modelFor(request, deps), { authorizedModels: deps.authorizedModels });
  if (!gate.allowed) return gate.response;

  const run = await runWithRepair({
    deps,
    model: gate.model,
    messages: buildMessages(request, deps.runTag),
    label: "review",
    parse: (content, meta) => {
      const parsed = parseModelOutput(content, request, meta);
      return parsed.ok ? { ok: true, value: parsed.response } : parsed;
    },
  });
  return run.ok ? run.value : run.response;
}
