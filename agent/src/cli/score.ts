import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { ReviewResponseSchema } from "../contract/index.js";
import {
  GoldenKeySchema,
  ThresholdsSchema,
  aggregateMeasures,
  checkThresholds,
  scoreCasesRun,
  scoreRun,
  repairsOf,
  type GoldenKey,
  type RunScore,
  type RunSummary,
  type ScoredRun,
} from "../evaluation/index.js";

const USAGE = "Usage: npm run score -- <evaluations/file.json> [--keys <dir>] [--thresholds <file>]";

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

const percent = (value: number) => `${(value * 100).toFixed(0)}%`;
const fraction = (values: ReadonlyArray<boolean | undefined>) => {
  const applicable = values.filter((value): value is boolean => value !== undefined);
  return applicable.length === 0 ? "n/a" : `${applicable.filter(Boolean).length}/${applicable.length}`;
};

async function loadKeys(dir: string): Promise<Map<string, GoldenKey>> {
  const keys = new Map<string, GoldenKey>();
  for (const file of (await readdir(dir)).filter((name) => name.endsWith(".key.json"))) {
    const key = GoldenKeySchema.parse(JSON.parse(await readFile(path.join(dir, file), "utf8")));
    keys.set(key.example, key);
  }
  return keys;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const file = args[0];
  if (file === undefined || file.startsWith("--")) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }

  const keys = await loadKeys(option(args, "--keys") ?? "golden");
  const thresholds = ThresholdsSchema.parse(
    JSON.parse(await readFile(option(args, "--thresholds") ?? "golden/thresholds.json", "utf8")),
  );
  const data = JSON.parse(await readFile(file, "utf8")) as {
    model: string;
    mode?: string;
    records: Array<{ summary: RunSummary; response: unknown; analysis?: unknown }>;
  };

  const scored: ScoredRun[] = [];
  const unkeyed = new Set<string>();
  let derivedRepairs = 0;
  for (const { summary: recorded, response, analysis } of data.records) {
    const key = keys.get(recorded.example);
    if (key === undefined) {
      unkeyed.add(recorded.example);
      continue;
    }
    const parsedResponse = ReviewResponseSchema.parse(response);
    // A record made before `repairs` existed gets it derived, so a two-stage run does not count its second stage as a repair.
    let summary = recorded;
    if (recorded.status === "completed" && recorded.repairs === undefined) {
      const { repairs, derived } = repairsOf(recorded, parsedResponse);
      if (derived) derivedRepairs += 1;
      summary = { ...recorded, repairs };
    }
    // A record of `evaluate --mode cases` carries the analysis next to the cases response.
    const score =
      analysis === undefined
        ? scoreRun(key, parsedResponse)
        : scoreCasesRun(key, ReviewResponseSchema.parse(analysis), parsedResponse);
    scored.push({ summary, score });
  }

  const byExample = new Map<string, RunScore[]>();
  for (const { score } of scored) byExample.set(score.example, [...(byExample.get(score.example) ?? []), score]);

  console.log(`\nModel: ${data.model}${data.mode === "cases" ? " (mode cases: analysis, then closed cases)" : ""}. Runs scored: ${scored.length}.\n`);
  console.table(
    [...byExample].map(([example, scores]) => {
      const missed = new Map<string, number>();
      for (const score of scores) for (const id of score.missed) missed.set(id, (missed.get(id) ?? 0) + 1);
      return {
        example,
        runs: scores.length,
        status: fraction(scores.map((score) => score.statusOk)),
        recall: percent(scores.reduce((sum, score) => sum + score.recall, 0) / scores.length),
        missedDefects: [...missed].map(([id, count]) => `${id}(${count}/${scores.length})`).join(" ") || "-",
        unmatchedFindings: (scores.reduce((sum, score) => sum + score.unmatchedFindings, 0) / scores.length).toFixed(1),
        assessment: fraction(scores.map((score) => score.assessmentOk)),
        techniques: fraction(scores.map((score) => score.techniquesOk)),
        coverage: fraction(scores.map((score) => score.coverageOk)),
        gaps: fraction(scores.map((score) => score.gapsOk)),
        blockers: fraction(scores.map((score) => score.blockersOk)),
        caseLimit: fraction(scores.map((score) => score.caseLimitOk)),
      };
    }),
  );

  const results = checkThresholds(aggregateMeasures(scored), thresholds);
  console.table(
    results.map((result) => ({
      measure: result.measure,
      value:
        result.value === undefined
          ? "not measured"
          : result.measure.endsWith("Ms")
            ? `${Math.round(result.value)} ms`
            : percent(result.value),
      requirement: [
        result.min === undefined ? "" : `>= ${result.measure.endsWith("Ms") ? result.min : percent(result.min)}`,
        result.max === undefined ? "" : `<= ${result.measure.endsWith("Ms") ? result.max : percent(result.max)}`,
      ]
        .filter(Boolean)
        .join(" and "),
      result: result.pass ? "PASS" : "FAIL",
    })),
  );

  if (unkeyed.size > 0) console.log(`No answer key for: ${[...unkeyed].join(", ")} (skipped).`);
  if (derivedRepairs > 0) {
    console.log(
      `repairRate: ${derivedRepairs} record(s) of the two-stage design predate the "repairs" field, so their repairs are derived as attempts - 2 ` +
        "(each stage is one call, not a repair). New runs record it exactly.",
    );
  }
  console.log(
    "Thresholds are provisional. Not measured here, needs a QA professional: precision of the findings, " +
      "correctness of the expected results, and usefulness of the cases. Unmatched findings are candidates " +
      "to review, not errors.",
  );
  if (results.some((result) => !result.pass)) process.exitCode = 3;
}

main().catch((error: unknown) => {
  console.error("Could not score the evaluation file.", error instanceof Error ? error.message : "");
  process.exitCode = 1;
});
