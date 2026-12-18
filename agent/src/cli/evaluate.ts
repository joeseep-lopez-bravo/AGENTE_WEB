import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { ConfigError, loadConfig } from "../config.js";
import { summarizeByExample, summarizeRun, type RunSummary } from "../evaluation/index.js";
import { IcaClient } from "../ica/index.js";
import { reviewStory } from "../review/index.js";

const USAGE =
  "Usage: npm run evaluate -- [--model <id>] [--runs <n>] [--concurrency <n>] [--only <name,name>] [--examples <dir>] [--verbose]";

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    console.log(USAGE);
    return;
  }

  const config = loadConfig();
  const model = option(args, "--model") ?? config.model;
  const runs = Number(option(args, "--runs") ?? "1");
  if (!Number.isInteger(runs) || runs < 1) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  const dir = option(args, "--examples") ?? "examples";
  const only = option(args, "--only")?.split(",").map((name) => name.trim());

  const files = (await readdir(dir))
    .filter((file) => file.endsWith(".json"))
    .filter((file) => only === undefined || only.includes(file.replace(/\.json$/, "")))
    .sort();
  if (files.length === 0) {
    console.error(`No example files found in ${dir}.`);
    process.exitCode = 1;
    return;
  }

  const client = new IcaClient({
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    allowCustomHost: config.allowCustomHost,
    timeoutMs: config.timeoutMs,
  });

  const jobs: Array<{ example: string; input: unknown; run: number }> = [];
  for (const file of files) {
    const input: unknown = JSON.parse(await readFile(path.join(dir, file), "utf8"));
    for (let run = 1; run <= runs; run += 1) jobs.push({ example: file.replace(/\.json$/, ""), input, run });
  }

  const concurrency = Number(option(args, "--concurrency") ?? "1");
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }

  const results: Array<{ summary: RunSummary; record: unknown }> = new Array(jobs.length);
  let next = 0;
  let finished = 0;
  const worker = async (): Promise<void> => {
    for (let index = next++; index < jobs.length; index = next++) {
      const { example, input, run } = jobs[index]!;
      const startedAt = Date.now();
      const rejections: Array<{ errors: string[]; finishReason: string | undefined; content: string }> = [];
      const response = await reviewStory(input, {
        client,
        model,
        authorizedModels: config.authorizedModels,
        maxTokens: config.maxTokens,
        runTag: String(run),
        onRejected: ({ errors, finishReason, content }) =>
          rejections.push({ errors: [...errors], finishReason, content }),
      });
      const summary = summarizeRun(example, response, Date.now() - startedAt);
      finished += 1;
      console.error(`[${finished}/${jobs.length}] ${example} run ${run}: ${summary.status} in ${summary.latencyMs} ms`);
      for (const rejection of rejections) {
        console.error(
          `    reply rejected (finish_reason: ${rejection.finishReason ?? "unknown"}, ${rejection.content.length} chars): ${rejection.errors.join(" | ")}`,
        );
      }
      results[index] = { summary, record: { summary, rejections, response } };
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));

  const summaries = results.map((result) => result.summary);
  const records = results.map((result) => result.record);

  console.log(`\nModel: ${model}, runs per example: ${runs}\n`);
  if (args.includes("--verbose")) {
    console.table(
      summaries.map((run) =>
        run.status === "completed"
          ? { ...run, techniques: Object.entries(run.techniques).map(([name, count]) => `${name}:${count}`).join(" ") }
          : run,
      ),
    );
  }
  console.table(summarizeByExample(summaries));

  await mkdir("evaluations", { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outFile = path.join("evaluations", `${model.replace(/[^A-Za-z0-9._-]/g, "_")}-${stamp}.json`);
  await writeFile(outFile, JSON.stringify({ model, runs, summaries, records }, null, 2));
  console.log(`Full responses saved to ${outFile}`);
  console.log(`Score them against the answer key: npm run score -- ${outFile}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof ConfigError ? `${error.name}: ${error.message}` : "Unexpected error.");
  process.exitCode = 1;
});
