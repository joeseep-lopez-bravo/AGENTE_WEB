import { VerifyRequestSchema, type VerifyResponse } from "../contract/index.js";
import { evaluateGate } from "../gate/index.js";
import { parseVerifyOutput } from "./verify-output.js";
import { buildVerifyMessages } from "./verify-prompt.js";
import { invalidInput, modelFor, runWithRepair, type OperationDeps } from "./runner.js";

/**
 * Checks an improved story against the findings of the original review (CH-05, CH-06, CH-07, CH-09).
 * Quotes must be verbatim, every finding gets exactly one verdict, and a finding whose question was left
 * unanswered is never `resolved`. Never throws: every outcome is a VerifyResponse.
 */
export async function verifyImprovement(input: unknown, deps: OperationDeps): Promise<VerifyResponse> {
  const parsedRequest = VerifyRequestSchema.safeParse(input);
  if (!parsedRequest.success) return invalidInput(parsedRequest.error);
  const request = parsedRequest.data;

  const gate = evaluateGate(request.original, modelFor(request.original, deps), { authorizedModels: deps.authorizedModels });
  if (!gate.allowed) return gate.response;

  const run = await runWithRepair({
    deps,
    model: gate.model,
    messages: buildVerifyMessages(request, deps.runTag),
    label: "verification",
    parse: (content, meta) => parseVerifyOutput(content, request, meta),
  });
  return run.ok ? run.value : run.response;
}
