import { readFile } from "node:fs/promises";
import { ConfigError, loadConfig } from "../config.js";
import { IcaClient } from "../ica/index.js";
import { renderMarkdown, reviewStory } from "../review/index.js";

const USAGE = "Usage: npm run review -- <request.json> [--md]";

// Exit codes: 0 completed, 1 failed or CLI error, 2 blocked by the authorization gate.
async function main(): Promise<void> {
  const [file, ...flags] = process.argv.slice(2);
  if (file === undefined) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }

  let input: unknown;
  try {
    input = JSON.parse(await readFile(file, "utf8"));
  } catch {
    console.error(`Could not read ${file} as JSON.`);
    process.exitCode = 1;
    return;
  }

  const config = loadConfig();
  const client = new IcaClient({
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    allowCustomHost: config.allowCustomHost,
    timeoutMs: config.timeoutMs,
  });

  const response = await reviewStory(input, {
    client,
    model: config.model,
    authorizedModels: config.authorizedModels,
    maxTokens: config.maxTokens,
  });

  console.log(flags.includes("--md") ? renderMarkdown(response) : JSON.stringify(response, null, 2));
  process.exitCode = response.status === "completed" ? 0 : response.status === "blocked" ? 2 : 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof ConfigError ? `${error.name}: ${error.message}` : "Unexpected error.");
  process.exitCode = 1;
});
