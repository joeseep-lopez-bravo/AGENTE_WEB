import {
  PlaceholderNameSchema,
  exampleRows,
  type CaseResult,
  type CaseVerdict,
  type RowResult,
  type RunEvent,
  type TestCase,
} from "../contract/index.js";
import { createRedactor } from "./redaction.js";
import { runCase, type RunContext } from "./run-case.js";

/**
 * Runs a Scenario Outline: the case once per row of its Examples table (G-14). The case text already carries
 * `{{name}}` placeholders (derived from the Gherkin), so each row is an ordinary run of the case whose test data are the
 * row's values: the runner puts them in right before the driver acts, the redactor masks them everywhere, and the
 * model only ever reads the names. Every row starts from a clean browser session (`runCase` resets the driver).
 */

type Values = Readonly<Record<string, string>>;

/** The rule for an empty cell. The row is not run: there is nothing to type. */
export function missingDataReason(names: readonly string[]): string {
  return names.length === 1 ? `falta el dato ${names[0]}` : `faltan los datos ${names.join(", ")}`;
}

const toRow = (result: CaseResult, index: number, total: number, columns: readonly string[]): RowResult => ({
  index,
  total,
  columns: [...columns],
  verdict: result.verdict,
  ...(result.reason === undefined ? {} : { reason: result.reason }),
  trace: result.trace,
  reached: result.reached,
  totalSteps: result.totalSteps,
  ...(result.failure === undefined ? {} : { failure: result.failure }),
  durationMs: result.durationMs,
});

/** failed if any row failed; passed only if every row passed; otherwise blocked. */
export function outlineVerdict(rows: readonly Pick<RowResult, "verdict">[]): CaseVerdict {
  if (rows.some((row) => row.verdict === "failed")) return "failed";
  return rows.length > 0 && rows.every((row) => row.verdict === "passed") ? "passed" : "blocked";
}

export async function runOutline(ctx: RunContext, testCase: TestCase, position: number, totalCases: number): Promise<CaseResult> {
  const startedAt = performance.now();
  const table = testCase.gherkin?.examples;
  const columns = table?.columns ?? [];
  const rows = exampleRows(testCase.gherkin);
  const total = rows.length;
  // The case the loop runs: the human text carries the placeholders; the table (with the values) never goes with it.
  const { gherkin: _gherkin, ...plain } = testCase;
  const runnable: TestCase = { ...plain, testData: [] };
  const results: RowResult[] = [];

  ctx.emit({ type: "case_started", caseId: testCase.id, title: testCase.title, position, totalCases });

  for (const [offset, values] of rows.entries()) {
    const row = { index: offset + 1, total };
    ctx.emit({ type: "row_started", caseId: testCase.id, row });
    const finish = (result: CaseResult): void => {
      const rowResult = toRow(result, row.index, total, columns);
      results.push(rowResult);
      ctx.emit({ type: "row_finished", caseId: testCase.id, row, result: rowResult });
    };
    const stop = (reason: string): void =>
      finish({ caseId: testCase.id, title: testCase.title, verdict: "blocked", reason, trace: [], reached: 0, totalSteps: testCase.steps.length, durationMs: 0 });

    const interruption = ctx.interruption();
    if (interruption !== undefined || ctx.signal.aborted) {
      stop(interruption ?? "The run was cancelled before this case finished.");
      continue;
    }
    const budget = ctx.budgetReason();
    if (budget !== undefined) {
      stop(budget);
      continue;
    }
    const empty = columns.filter((name) => (values[name] ?? "").trim() === "");
    if (empty.length > 0) {
      stop(missingDataReason(empty));
      continue;
    }

    const testData: Values = { ...ctx.testData, ...values };
    // The runner (not a model) reads the expected result WITH the row's values: a quoted message in it is looked for in
    // the page literally. The model keeps reading the placeholders.
    const withValues = (text: string | null): string | null => (text === null ? null : text.replace(/\{\{([A-Za-z][A-Za-z0-9_]{0,39})\}\}/g, (whole, name: string) => values[name] ?? whole));
    const rowContext: RunContext = {
      ...ctx,
      testData,
      modelExpected: testCase.expectedResult,
      placeholders: [...new Set([...ctx.placeholders, ...columns.filter((name) => PlaceholderNameSchema.safeParse(name).success)])],
      redactor: createRedactor(testData),
      // The events of the loop belong to the row: the case has its own start and end, emitted once by this function.
      emit: (event: RunEvent) => {
        if (event.type === "case_started") return;
        if (event.type === "case_finished") {
          finish(event.result);
          return;
        }
        if (event.type === "case_progress" || event.type === "step_started" || event.type === "step_finished") {
          ctx.emit({ ...event, row });
          return;
        }
        ctx.emit(event);
      },
    };
    // `runCase` reports the row through `finish` (its own `case_finished`), so its return value is the same result.
    await runCase(rowContext, { ...runnable, expectedResult: withValues(runnable.expectedResult) }, position, totalCases);
  }

  const verdict = outlineVerdict(results);
  // The row that explains the verdict: the first one that failed, else the first one that ran, else the first.
  const shown = results.find((row) => row.verdict === "failed") ?? results.find((row) => row.trace.length > 0) ?? results[0];
  const firstBlocked = results.find((row) => row.verdict === "blocked");
  const reason =
    verdict === "blocked" && firstBlocked !== undefined ? `Ejemplo ${firstBlocked.index} de ${total}: ${firstBlocked.reason ?? "no se pudo ejecutar"}` : undefined;
  const result: CaseResult = {
    caseId: testCase.id,
    title: testCase.title,
    verdict,
    ...(reason === undefined ? {} : { reason }),
    trace: shown?.trace ?? [],
    reached: shown?.reached ?? 0,
    totalSteps: testCase.steps.length,
    ...(shown?.failure === undefined ? {} : { failure: shown.failure }),
    durationMs: Math.round(performance.now() - startedAt),
    rows: results,
  };
  // The rows were already redacted with their own values; the run's data goes over the whole result once more.
  const safe = ctx.redactor.redactDeep(result);
  ctx.emit({ type: "case_finished", caseId: testCase.id, result: safe });
  return safe;
}
