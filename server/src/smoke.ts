import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DEFAULT_HOST, DEFAULT_PORT } from "./appConfig.js";
import { runSmoke } from "./smokeCheck.js";

// The authorization-gate example is classified as authorized data and no model is approved for it, so the gate blocks it
// and this check never reaches ICA.
const EXAMPLE_PATH = resolve(import.meta.dirname, "..", "..", "agent", "examples", "authorization-gate.json");

async function main(): Promise<void> {
  const baseUrl = process.env["SMOKE_URL"]?.trim() || `http://${DEFAULT_HOST}:${process.env["PORT"]?.trim() || DEFAULT_PORT}`;
  const request: unknown = JSON.parse(await readFile(EXAMPLE_PATH, "utf8"));

  const result = await runSmoke({ fetch, baseUrl, request });
  console.log(result.summary);
  process.exitCode = result.ok ? 0 : 1;
}

main().catch((error: unknown) => {
  console.error(`Smoke check could not run: ${error instanceof Error ? error.name : "unknown error"}.`);
  process.exitCode = 1;
});
