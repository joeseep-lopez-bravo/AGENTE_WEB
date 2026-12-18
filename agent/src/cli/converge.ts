import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { ReviewRequestSchema, type ReviewRequest } from "../contract/index.js";
import { ConfigError, loadConfig } from "../config.js";
import {
  CONVERGE_DEFAULT_MAX_ROUNDS,
  CONVERGE_DEFAULT_STORIES,
  CONVERGENCE_TARGET_ROUNDS,
  convergeStory,
  convergeTableRows,
  summarizeConvergence,
  type ConvergeRound,
  type ConvergeStoryResult,
} from "../evaluation/index.js";
import { IcaClient } from "../ica/index.js";
import { reviewStory } from "../review/index.js";

const USAGE = `Usage: npm run converge -- [--stories <id,id>] [--max-rounds <n>] [--model <id>] [--concurrency <n>] [--examples <dir>]

Measures whether review rounds converge (CH-39). For each story it runs an analysis, answers every open point with a
fixed neutral answer (each question, whether the model put it in the list or inside a finding, and each blocker or
major finding that asks none), runs the next round with "round", "askedQuestions" and the answers in the context,
and repeats until a round leaves nothing open or --max-rounds is reached. It calls the real ICA: ICA_API_KEY is required.

  --stories      Example ids (files of the examples folder, same ids as golden/). Default: ${CONVERGE_DEFAULT_STORIES.join(",")}
  --max-rounds   Rounds per story, 1 to 20. Default: ${CONVERGE_DEFAULT_MAX_ROUNDS}
  --model        Model id. Default: QA_AGENT_MODEL or the agent default
  --concurrency  Stories run in parallel; the rounds of one story are always sequential. Default: 1
  --examples     Folder with the story files. Default: examples

Prints one row per story and round (findings by severity, questions, blocking findings without a question, repeated
questions, nothing open) and a summary, and saves the full output to evaluations/converge-<model>-<time>.json.`;

const MAX_ROUNDS_LIMIT = 20;

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

function positiveInteger(value: string | undefined, fallback: number, max: number): number | undefined {
  const number = Number(value ?? String(fallback));
  return Number.isInteger(number) && number >= 1 && number <= max ? number : undefined;
}

interface Rejection {
  story: string;
  round: number | undefined;
  errors: string[];
  finishReason: string | undefined;
  content: string;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    console.log(USAGE);
    return;
  }

  const maxRounds = positiveInteger(option(args, "--max-rounds"), CONVERGE_DEFAULT_MAX_ROUNDS, MAX_ROUNDS_LIMIT);
  const concurrency = positiveInteger(option(args, "--concurrency"), 1, 100);
  if (maxRounds === undefined || concurrency === undefined) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }

  const dir = option(args, "--examples") ?? "examples";
  const ids =
    option(args, "--stories")
      ?.split(",")
      .map((id) => id.trim())
      .filter((id) => id.length > 0) ?? [...CONVERGE_DEFAULT_STORIES];
  const available = new Set((await readdir(dir)).filter((file) => file.endsWith(".json")).map((file) => file.replace(/\.json$/, "")));
  const unknown = ids.filter((id) => !available.has(id));
  if (ids.length === 0 || unknown.length > 0) {
    console.error(`Unknown story: ${unknown.join(", ") || "(none given)"}. Available in ${dir}: ${[...available].sort().join(", ")}`);
    process.exitCode = 1;
    return;
  }

  const stories: Array<{ id: string; request: ReviewRequest }> = [];
  for (const id of ids) {
    const parsed = ReviewRequestSchema.safeParse(JSON.parse(await readFile(path.join(dir, `${id}.json`), "utf8")));
    if (!parsed.success) {
      console.error(`${id} is not a valid review request: ${parsed.error.issues[0]?.message ?? "invalid"}`);
      process.exitCode = 1;
      return;
    }
    stories.push({ id, request: parsed.data });
  }

  const config = loadConfig();
  const model = option(args, "--model") ?? config.model;
  const client = new IcaClient({
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    allowCustomHost: config.allowCustomHost,
    timeoutMs: config.timeoutMs,
  });

  // Ctrl+C stops the ICA call in flight and starts no further round; what already ran is still reported.
  const controller = new AbortController();
  process.once("SIGINT", () => {
    console.error("\nCancelling: no further round will start.");
    controller.abort();
  });

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const rejections: Rejection[] = [];
  const results: ConvergeStoryResult[] = new Array(stories.length);
  let next = 0;
  let finished = 0;

  const worker = async (): Promise<void> => {
    for (let index = next++; index < stories.length; index = next++) {
      const { id, request } = stories[index]!;
      results[index] = await convergeStory({
        story: id,
        request,
        maxRounds,
        signal: controller.signal,
        // ICA caches identical requests: the tag makes every invocation of the command a set of real calls.
        review: (roundRequest) =>
          reviewStory(roundRequest, {
            client,
            model,
            authorizedModels: config.authorizedModels,
            maxTokens: config.maxTokens,
            signal: controller.signal,
            runTag: `converge-${stamp}`,
            onRejected: ({ errors, finishReason, content }) =>
              rejections.push({ story: id, round: roundRequest.round, errors: [...errors], finishReason, content }),
          }),
        onRound: (round: ConvergeRound) =>
          console.error(
            `[${id}] round ${round.round}: ${round.status}${round.errorCode === undefined ? "" : ` (${round.errorCode})`}, ${round.questions} questions, ${round.withoutQuestion} blocking without a question, ${round.repeatedQuestions} repeated`,
          ),
      });
      finished += 1;
      console.error(`[${finished}/${stories.length}] ${id}: ${results[index]!.stopReason}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, stories.length) }, worker));

  const summary = summarizeConvergence(results, maxRounds);
  console.log(`\nModel: ${model}, stories: ${stories.length}, max rounds: ${maxRounds}\n`);
  console.table(convergeTableRows(results));
  console.log(
    `Reached a round with nothing open within ${CONVERGENCE_TARGET_ROUNDS} rounds: ${summary.withinThreeRounds.length}/${summary.total} (${(summary.withinThreeRoundsRate * 100).toFixed(0)}%) ${summary.withinThreeRounds.join(", ")}`,
  );
  console.log(`Reached a round with nothing open within ${maxRounds} rounds: ${summary.withinMaxRounds.length}/${summary.total} ${summary.withinMaxRounds.join(", ")}`);
  console.log(`Never reached one: ${summary.never.length}/${summary.total} ${summary.never.join(", ")}`);
  const repeated = results.flatMap((result) => result.rounds).reduce((total, round) => total + round.repeatedQuestions, 0);
  console.log(`Repeated questions in all rounds: ${repeated}`);

  await mkdir("evaluations", { recursive: true });
  const outFile = path.join("evaluations", `converge-${model.replace(/[^A-Za-z0-9._-]/g, "_")}-${stamp}.json`);
  await writeFile(outFile, JSON.stringify({ model, maxRounds, summary, results, rejections }, null, 2));
  console.log(`Full output saved to ${outFile}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof ConfigError ? `${error.name}: ${error.message}` : "Unexpected error.");
  process.exitCode = 1;
});
