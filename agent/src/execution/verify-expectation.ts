import { VerifyExpectationRequestSchema, type VerifyExpectationResponse } from "../contract/index.js";
import { evaluateExecutionGate } from "../gate/index.js";
import { invalidInput, runWithRepair, type OperationDeps } from "../chain/runner.js";
import { parseVerificationOutput } from "./verify-output.js";
import { buildVerifyMessages } from "./verify-prompt.js";

/**
 * Verifies the expected result of a case against the page it ended on, by meaning (language-agnostic). It is used
 * only when the expectation is intent that no literal text can prove. The answer is a proposal: `met: true` carries
 * evidence that the runner checks against the observation before it counts. Never throws: every outcome is a
 * VerifyExpectationResponse, with the same gate, model validation and one repair attempt as the other operations.
 */
export async function verifyExpectation(input: unknown, deps: OperationDeps): Promise<VerifyExpectationResponse> {
  const parsedRequest = VerifyExpectationRequestSchema.safeParse(input);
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
    messages: buildVerifyMessages(request, deps.runTag),
    label: "expectation check",
    parse: (content, meta) => parseVerificationOutput(content, meta),
  });
  return run.ok ? run.value : run.response;
}
