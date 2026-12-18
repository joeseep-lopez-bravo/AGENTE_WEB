import { ReviewRequestSchema } from "../contract/index.js";
import { ConfigError, loadConfig } from "../config.js";
import { evaluateGate } from "../gate/index.js";
import { IcaClient, IcaError } from "../ica/index.js";

// Sends one synthetic prompt through the gate and the ICA client to verify access and the endpoint path.
async function main(): Promise<void> {
  const config = loadConfig();

  const probe = ReviewRequestSchema.parse({
    title: "ICA connectivity check",
    story: "Synthetic check: reply with the single word OK.",
    dataAuthorization: { classification: "synthetic" },
  });

  const gate = evaluateGate(probe, config.model, { authorizedModels: config.authorizedModels });
  if (!gate.allowed) {
    console.error(`Blocked by the gate: ${gate.response.reason}`);
    console.error(gate.response.requiredValidation.join("\n"));
    process.exitCode = 2;
    return;
  }

  const client = new IcaClient({
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    allowCustomHost: config.allowCustomHost,
    timeoutMs: config.timeoutMs,
  });
  const startedAt = Date.now();
  const result = await client.chat({
    model: gate.model,
    messages: [{ role: "user", content: probe.story }],
    maxTokens: 20,
  });

  console.log(`Model:   ${result.model ?? config.model}`);
  console.log(`Reply:   ${result.content.trim()}`);
  console.log(`Latency: ${Date.now() - startedAt} ms`);
  if (result.usage) console.log(`Tokens:  ${result.usage.totalTokens}`);
}

main().catch((error: unknown) => {
  if (error instanceof ConfigError || error instanceof IcaError) {
    console.error(`${error.name}: ${error.message}`);
  } else {
    console.error("Unexpected error.");
  }
  process.exitCode = 1;
});
