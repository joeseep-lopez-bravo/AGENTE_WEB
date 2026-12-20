import {
  DecideNextActionRequestSchema,
  type DecideNextActionResponse,
} from "../contract/index.js";
import { evaluateExecutionGate } from "../gate/index.js";
import { invalidInput, runWithRepair, type OperationDeps } from "../chain/runner.js";
import { parseDecisionOutput } from "./decide-output.js";
import { buildDecideMessages } from "./decide-prompt.js";

/**
 * Decides the ONE next action of a test case from what the page shows now (X-38 to X-40): an action from the closed
 * step set, `ready_to_check` with the checks to run, or `cannot_continue`. The result is a proposal: validated and
 * never executed here, and never a verdict. Never throws: every outcome is a DecideNextActionResponse, with the same
 * gate, model validation and one repair attempt as the other operations.
 */
export async function decideNextAction(input: unknown, deps: OperationDeps): Promise<DecideNextActionResponse> {
  const parsedRequest = DecideNextActionRequestSchema.safeParse(input);
  if (!parsedRequest.success) return invalidInput(parsedRequest.error);
  const request = parsedRequest.data;

  const gate = evaluateExecutionGate(
    { dataAuthorization: request.dataAuthorization },
    request.model ?? deps.model,
    { authorizedModels: deps.authorizedModels },
  );
  if (!gate.allowed) return gate.response;

  const run = await runWithRepair({
    deps,
    model: gate.model,
    messages: buildDecideMessages(request, deps.runTag),
    label: "next action",
    parse: (content, meta) => parseDecisionOutput(content, request, meta),
  });
  return run.ok ? run.value : run.response;
}
