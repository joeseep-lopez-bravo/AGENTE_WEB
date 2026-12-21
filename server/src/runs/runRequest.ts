import { DataAuthorizationSchema, MAX_CASES_PER_RUN, MAX_EXECUTIONS_PER_RUN, TestCaseSchema, executionsOf, type DataAuthorization, type TestCase } from "@hackaton/qa-agent";
import { z } from "zod";

export const MAX_TEST_DATA_ENTRIES = 30;
export const MAX_TEST_DATA_VALUE_LENGTH = 200;
export const TEST_DATA_NAME_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;

/** The issue shape `describeInvalidRequest` reads. */
export interface RequestIssue {
  readonly path: PropertyKey[];
  readonly message: string;
  readonly code?: string;
  readonly keys?: readonly string[];
}

const TestDataEntrySchema = z.strictObject({
  name: z.string().regex(TEST_DATA_NAME_PATTERN),
  value: z.string().max(MAX_TEST_DATA_VALUE_LENGTH),
});

/**
 * The envelope of POST /api/runs. `cases` and `dataAuthorization` are checked with the agent's own schemas in
 * `parseCreateRun`: the contract stays the single definition of a case and of a data authorization.
 */
const CreateRunEnvelopeSchema = z
  .strictObject({
    baseUrl: z.string().min(1).max(2000),
    cases: z.array(z.unknown()).min(1).max(MAX_CASES_PER_RUN),
    testData: z.array(TestDataEntrySchema).max(MAX_TEST_DATA_ENTRIES).default([]),
    /** ICA model for the run. Absent means the configured model. Must be one the server offers. */
    model: z.string().min(1).max(100).optional(),
    /** The browser is visible by default (X-16). */
    headed: z.boolean().default(true),
    /** Read the app first, only to tell the agent which pages exist (X-07 to X-09). Never required. */
    explore: z.boolean().default(true),
    dataAuthorization: z.unknown(),
  })
  .superRefine((request, ctx) => {
    const names = request.testData.map((entry) => entry.name);
    if (new Set(names).size !== names.length) {
      ctx.addIssue({ code: "custom", path: ["testData"], message: "Los nombres de los datos de prueba deben ser únicos." });
    }
  });

export interface CreateRunInput {
  readonly baseUrl: string;
  readonly cases: readonly TestCase[];
  /** name → value. Used only to fill forms in the browser. Never stored, logged or returned. */
  readonly testData: Readonly<Record<string, string>>;
  readonly model: string | undefined;
  readonly headed: boolean;
  readonly explore: boolean;
  readonly dataAuthorization: DataAuthorization;
}

export type ParsedCreateRun =
  | { readonly ok: true; readonly data: CreateRunInput }
  | { readonly ok: false; readonly issues: readonly RequestIssue[] };

/** Validates the body of POST /api/runs. Issues carry field paths and rule names, never submitted values. */
export function parseCreateRun(body: unknown): ParsedCreateRun {
  const envelope = CreateRunEnvelopeSchema.safeParse(body);
  if (!envelope.success) return { ok: false, issues: envelope.error.issues as RequestIssue[] };

  const issues: RequestIssue[] = [];
  const cases: TestCase[] = [];
  envelope.data.cases.forEach((item, index) => {
    const parsed = TestCaseSchema.safeParse(item);
    if (parsed.success) cases.push(parsed.data);
    else for (const issue of parsed.error.issues) issues.push({ ...(issue as RequestIssue), path: ["cases", index, ...issue.path] });
  });
  const ids = cases.map((testCase) => testCase.id);
  if (issues.length === 0 && new Set(ids).size !== ids.length) {
    issues.push({ path: ["cases"], message: "Los ids de los casos deben ser únicos." });
  }
  const executions = cases.reduce((sum, testCase) => sum + executionsOf(testCase), 0);
  if (issues.length === 0 && executions > MAX_EXECUTIONS_PER_RUN) {
    issues.push({ path: ["cases"], message: `Una ejecución admite como máximo ${MAX_EXECUTIONS_PER_RUN} ejecuciones, contando cada fila de un esquema como una (recibió ${executions}).` });
  }

  const authorization = DataAuthorizationSchema.safeParse(envelope.data.dataAuthorization);
  if (!authorization.success) {
    for (const issue of authorization.error.issues) {
      issues.push({ ...(issue as RequestIssue), path: ["dataAuthorization", ...issue.path] });
    }
  }
  if (issues.length > 0 || !authorization.success) return { ok: false, issues };

  return {
    ok: true,
    data: {
      baseUrl: envelope.data.baseUrl,
      cases,
      testData: Object.fromEntries(envelope.data.testData.map((entry) => [entry.name, entry.value])),
      model: envelope.data.model,
      headed: envelope.data.headed,
      explore: envelope.data.explore,
      dataAuthorization: authorization.data,
    },
  };
}
