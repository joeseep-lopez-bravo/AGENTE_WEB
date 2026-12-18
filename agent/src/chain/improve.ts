import {
  ImproveRequestSchema,
  type ImproveRequest,
  type ImproveResponse,
} from "../contract/index.js";
import { evaluateGate } from "../gate/index.js";
import type { TextField } from "../gate/credentials.js";
import { buildImproveMessages } from "./improve-prompt.js";
import { parseImproveOutput } from "./improve-output.js";
import { invalidInput, modelFor, runWithRepair, type OperationDeps } from "./runner.js";

/** Every human-written text of the request, scanned by the gate like the story itself. */
function humanFields(request: ImproveRequest): TextField[] {
  return [
    ...request.questions.flatMap((question): TextField[] => [
      [`questions[${question.id}].text`, question.text],
      [`questions[${question.id}].answer`, question.answer],
      [`questions[${question.id}].comment`, question.comment],
    ]),
    ...request.assumptions.flatMap((assumption): TextField[] => [
      [`assumptions[${assumption.id}].statement`, assumption.statement],
      [`assumptions[${assumption.id}].comment`, assumption.comment],
    ]),
    ...request.findings.flatMap((finding): TextField[] => [
      [`findings[${finding.id}].quote`, finding.quote],
      [`findings[${finding.id}].explanation`, finding.explanation],
      [`findings[${finding.id}].question`, finding.question],
    ]),
  ];
}

/**
 * Proposes an improved story from the human decisions (CH-01 to CH-04, CH-07, CH-09). The result is a proposal:
 * unanswered questions stay open items and no value the human did not provide may appear in the text.
 * Never throws: every outcome is an ImproveResponse.
 */
export async function improveStory(input: unknown, deps: OperationDeps): Promise<ImproveResponse> {
  const parsedRequest = ImproveRequestSchema.safeParse(input);
  if (!parsedRequest.success) return invalidInput(parsedRequest.error);
  const request = parsedRequest.data;

  const gate = evaluateGate(request.original, modelFor(request.original, deps), { authorizedModels: deps.authorizedModels }, humanFields(request));
  if (!gate.allowed) return gate.response;

  const run = await runWithRepair({
    deps,
    model: gate.model,
    messages: buildImproveMessages(request, deps.runTag),
    label: "improvement",
    parse: (content, meta) => parseImproveOutput(content, request, meta),
  });
  return run.ok ? run.value : run.response;
}
