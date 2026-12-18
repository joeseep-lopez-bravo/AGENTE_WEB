import {
  DecideNextActionRequestSchema,
  type DecideNextActionRequest,
  type DecideNextActionResponse,
} from "../contract/index.js";
import { evaluateExecutionGate } from "../gate/index.js";
import type { TextField } from "../gate/credentials.js";
import { invalidInput, runWithRepair, type OperationDeps } from "../chain/runner.js";
import { parseDecisionOutput } from "./decide-output.js";
import { buildDecideMessages } from "./decide-prompt.js";

/** Every human-written text of the case, scanned by the gate like a story. */
function humanFields(request: DecideNextActionRequest): TextField[] {
  const { testCase } = request;
  return [
    ["testCase.title", testCase.title],
    ...testCase.preconditions.map((item, index): TextField => [`testCase.preconditions[${index}]`, item]),
    ...testCase.testData.map((item, index): TextField => [`testCase.testData[${index}]`, item]),
    ...testCase.steps.map((item, index): TextField => [`testCase.steps[${index}]`, item]),
    ["testCase.expectedResult", testCase.expectedResult ?? undefined],
  ];
}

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
    { dataAuthorization: request.dataAuthorization, fields: humanFields(request) },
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
