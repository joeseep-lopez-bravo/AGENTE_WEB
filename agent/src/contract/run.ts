import { z } from "zod";
import { ExecutionStepSchema, MAX_EVIDENCE_CHARS, MAX_INTERPRETATION_CHARS, isExpectStep, type ExecutionStep } from "./execution.js";

/**
 * Shapes the runner produces: the trace of each case, the run result and the progress events (v0.5.0).
 * They never carry test data values (X-27). Every verdict is a proposal for human review (X-23).
 */

export const CASE_VERDICTS = ["passed", "failed", "blocked"] as const;
/** `refused`: the runner did not run the proposal (an ungrounded check, a risky click, a repeat). It is never a pass. */
export const TRACE_STATUSES = ["ok", "failed", "refused"] as const;
/**
 * How an expectation was verified. `literal`: the driver looked for a text, element or address that the case quotes
 * verbatim or that the page shows. `semantic`: the expectation is intent (prose, maybe in another language than the
 * page), so a model judged it and the runner accepted it only with evidence that is a real piece of the page.
 */
export const VERIFIED_BY = ["literal", "semantic"] as const;
export const EXPLORATION_STATUSES = ["ok", "failed", "skipped"] as const;
export const RUN_STATUSES = ["completed", "cancelled", "timed_out"] as const;

export const RUN_REVIEW_NOTICE =
  "Every verdict is pending human review. A failed case is not a confirmed defect: it may be a wrong decision of the agent, a changed page or a test data problem.";

const count = z.number().int().nonnegative();
const position = z.number().int().min(1);

/** One decision of the agent that reached the runner, in order (X-45). A refused give-up is a note with no step (X-69). */
export const TraceEntrySchema = z.strictObject({
  /** Position in the trace, from 1. */
  index: position,
  /** What the step was for (X-49): a case step number, or `obstacle` for something that only blocked the page. */
  advances: z.union([position, z.literal("obstacle")]),
  /** The step's action, or `give_up` for a note: the agent wanted to stop and was told to try another way (X-69). */
  action: z.string().min(1),
  /** `describeStep` of the step: placeholders stay as `{{name}}`. */
  description: z.string().min(1),
  /** The agent's own sentence, in Spanish, said live to the person (X-40, X-46). */
  reason: z.string().min(1),
  status: z.enum(TRACE_STATUSES),
  durationMs: count,
  /** What the driver reported (the strategy that closed a pop-up, for example), or why the runner refused the step. Test data values are redacted. */
  observed: z.string().optional(),
  /** Evidence id of the screenshot taken right AFTER the step ran (X-54). Absent for a refused step or when the image could not be taken. */
  screenshot: z.string().min(1).optional(),
  /** The step as the agent proposed it: the exported spec is written from it. Absent for a `give_up` note. */
  step: ExecutionStepSchema.optional(),
  /** On a check that ran: how it was verified (see `VERIFIED_BY`). Absent on every other entry. */
  verifiedBy: z.enum(VERIFIED_BY).optional(),
  /** A `semantic` check: the exact piece of the page (or its address) that shows the expectation. Empty when it is not met. */
  evidence: z.string().max(MAX_EVIDENCE_CHARS).optional(),
  /** A `semantic` check: why the page meets the expectation, or what it shows instead. Test data values are redacted. */
  interpretation: z.string().max(MAX_INTERPRETATION_CHARS).optional(),
});

/** Why a case failed (X-12). `screenshot` is the evidence id the driver returned. */
export const FailureDetailSchema = z.strictObject({
  stepIndex: position,
  caseStep: position,
  description: z.string().min(1),
  expected: z.string().min(1),
  observed: z.string().min(1),
  screenshot: z.string().min(1).optional(),
});

/** Which row of an outline a result or an event belongs to: "Ejemplo `index` de `total`" (G-14). */
export const RowRefSchema = z.strictObject({ index: position, total: position });

/**
 * One run of an outline, for one row of its Examples table (G-14). It carries the NAMES of the columns and never a cell
 * value (X-27): the values are the person's test data and are redacted like any other.
 */
export const RowResultSchema = z.strictObject({
  index: position,
  total: position,
  /** The column names of the table: the data this row filled in. Names only. */
  columns: z.array(z.string().min(1).max(40)).max(8),
  verdict: z.enum(CASE_VERDICTS),
  /** Why the row is blocked (`falta el dato usuario` for an empty cell), naming what was tried last. */
  reason: z.string().min(1).optional(),
  trace: z.array(TraceEntrySchema),
  reached: count,
  totalSteps: count,
  failure: FailureDetailSchema.optional(),
  durationMs: count,
});

export const CaseResultSchema = z.strictObject({
  caseId: z.string().min(1),
  title: z.string().min(1),
  /** Computed by the runner from the driver's results for the accepted checks, never by the model (X-10, X-41). */
  verdict: z.enum(CASE_VERDICTS),
  /** Why the case is blocked, naming what was tried last. Absent for `passed` and `failed`. */
  reason: z.string().min(1).optional(),
  trace: z.array(TraceEntrySchema),
  /** The highest case step the agent reached (X-50) and how many steps the case has. */
  reached: count,
  totalSteps: count,
  failure: FailureDetailSchema.optional(),
  durationMs: count,
  /**
   * Only for a Scenario Outline: one result per row of the table, in order (G-14). The case verdict is `failed` when a
   * row failed, `passed` only when every row passed, otherwise `blocked`. `trace`, `reached` and `failure` of the case
   * are those of the row that best explains the verdict (the first failed one, else the first that ran).
   */
  rows: z.array(RowResultSchema).max(10).optional(),
});

export const RunTotalsSchema = z.strictObject({ passed: count, failed: count, blocked: count });

export const RunUsageSchema = z.strictObject({
  promptTokens: count,
  completionTokens: count,
  totalTokens: count,
});

export const RunResultSchema = z.strictObject({
  status: z.enum(RUN_STATUSES),
  reviewStatus: z.literal("proposed"),
  reviewNotice: z.literal(RUN_REVIEW_NOTICE),
  model: z.string().min(1),
  durationMs: count,
  exploration: z.enum(EXPLORATION_STATUSES),
  pagesExplored: count,
  /** Every case that started, plus the ones the budget cut (they end `blocked`). Cases never started by a stop are absent. */
  cases: z.array(CaseResultSchema),
  totals: RunTotalsSchema,
  /** Number of decisions asked of the model. */
  modelCalls: count,
  /** Tokens of every model call of the run, summed. Absent when ICA reported none. */
  usage: RunUsageSchema.optional(),
  /** The most the run could spend (X-44). */
  tokenBudget: count,
  /** True when the run stopped because the budget ended. */
  budgetExhausted: z.boolean(),
});

export const RunEventSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("run_started"), totalCases: count }),
  z.strictObject({ type: z.literal("exploration_finished"), exploration: z.enum(EXPLORATION_STATUSES), pages: count }),
  z.strictObject({
    type: z.literal("case_started"),
    caseId: z.string(),
    title: z.string(),
    position,
    totalCases: count,
  }),
  z.strictObject({
    type: z.literal("step_started"),
    caseId: z.string(),
    row: RowRefSchema.optional(),
    index: position,
    advances: z.union([position, z.literal("obstacle")]),
    /** The step's action, or `give_up` for a note (X-69): the live view labels it. */
    action: z.string().optional(),
    description: z.string(),
    reason: z.string(),
  }),
  /** The case reached a new step, or started: `reached` of `total` case steps (X-50). */
  z.strictObject({ type: z.literal("case_progress"), caseId: z.string(), reached: count, total: count, row: RowRefSchema.optional() }),
  z.strictObject({
    type: z.literal("step_finished"),
    caseId: z.string(),
    row: RowRefSchema.optional(),
    index: position,
    status: z.enum(TRACE_STATUSES),
    observed: z.string().optional(),
    screenshot: z.string().optional(),
    verifiedBy: z.enum(VERIFIED_BY).optional(),
    evidence: z.string().optional(),
    interpretation: z.string().optional(),
  }),
  /** A row of an outline starts / ends: the live view labels it "Ejemplo 1 de 3". The case has its own `case_started` and `case_finished`. */
  z.strictObject({ type: z.literal("row_started"), caseId: z.string(), row: RowRefSchema }),
  z.strictObject({ type: z.literal("row_finished"), caseId: z.string(), row: RowRefSchema, result: RowResultSchema }),
  z.strictObject({ type: z.literal("case_finished"), caseId: z.string(), result: CaseResultSchema }),
  z.strictObject({ type: z.literal("run_finished"), status: z.enum(RUN_STATUSES), totals: RunTotalsSchema }),
]);

export type CaseVerdict = (typeof CASE_VERDICTS)[number];
export type TraceStatus = (typeof TRACE_STATUSES)[number];
export type VerifiedBy = (typeof VERIFIED_BY)[number];
export type ExplorationStatus = (typeof EXPLORATION_STATUSES)[number];
export type TraceEntry = z.infer<typeof TraceEntrySchema>;
export type FailureDetail = z.infer<typeof FailureDetailSchema>;
export type CaseResult = z.infer<typeof CaseResultSchema>;
export type RowRef = z.infer<typeof RowRefSchema>;
export type RowResult = z.infer<typeof RowResultSchema>;
export type RunTotals = z.infer<typeof RunTotalsSchema>;
export type RunResult = z.infer<typeof RunResultSchema>;
export type RunEvent = z.infer<typeof RunEventSchema>;

/**
 * The steps a replay needs (X-45): what worked, plus the checks the runner accepted and ran (a check that did not
 * hold stays: replaying it shows the defect). Refused proposals and failed actions are left out, and so is a check
 * verified by interpretation: its text is not on the page (the exported spec replays the evidence instead).
 */
export function replayableSteps(trace: readonly (Pick<TraceEntry, "status" | "step"> & { verifiedBy?: TraceEntry["verifiedBy"] })[]): ExecutionStep[] {
  return trace.flatMap((entry) =>
    entry.step !== undefined && entry.verifiedBy !== "semantic" && (entry.status === "ok" || (entry.status === "failed" && isExpectStep(entry.step))) ? [entry.step] : [],
  );
}
