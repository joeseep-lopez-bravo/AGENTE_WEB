import { SUPPORTED_CONTRACT_VERSIONS, TestCaseSchema, type TestCase } from "@contract";
import { z } from "zod";
import { parseMarkdownCases } from "./savedCasesMarkdown";
import { validateExecutionTestData, type ExecutionTestDataValidation } from "./executionTestData";

/**
 * "Ejecutar casos guardados" (qa-agent-web-execution X-33 to X-35, X-58 to X-61). Pure: reads the file the person
 * exported from this tool (JSON, or the Markdown export), which is untrusted, and extracts the approved test cases.
 * The file is never executed and never rendered as HTML; its content is never echoed in a message.
 */

/** The largest file that is read (X-34). The size is checked before the text is read. */
export const MAX_SAVED_FILE_BYTES = 1_048_576;
/** More cases than this cannot come from one story: the file is not one of ours. */
const MAX_SAVED_CASES = 1000;

export type SavedCasesErrorCode =
  | "too_large"
  | "unreadable"
  | "empty"
  | "not_json"
  | "not_export"
  | "not_markdown"
  | "unsupported_version"
  | "no_cases"
  | "no_approved";

export const SAVED_CASES_MESSAGE = {
  too_large: "El archivo es demasiado grande (máximo 1 MB). Cargue el JSON o el Markdown de casos aprobados que exportó esta herramienta.",
  unreadable: "No se pudo leer el archivo. Elija otro e inténtelo de nuevo.",
  empty: "El archivo está vacío.",
  not_json: "El archivo no es un JSON válido.",
  not_export:
    "El archivo no es una exportación del Agente QA. Use el JSON que genera «Exportar» en la pestaña de casos de prueba, con «Solo casos aprobados».",
  not_markdown:
    "El archivo no sigue el formato de exportación en Markdown del Agente QA. Debe tener un encabezado «### TC-001: título» por caso, con sus líneas «Pasos» y «Resultado esperado». Use el Markdown o el JSON que genera «Exportar».",
  unsupported_version: `El archivo se exportó con una versión que esta pantalla no admite. Versiones admitidas: ${SUPPORTED_CONTRACT_VERSIONS.join(", ")}.`,
  no_cases: "El archivo no tiene casos de prueba.",
  no_approved: (total: number) =>
    `El archivo tiene ${total} ${total === 1 ? "caso" : "casos"}, pero ninguno está aprobado. Apruebe casos en la revisión y exporte «Solo casos aprobados».`,
} as const;

export const SAVED_CASES_ENTRY = {
  heading: "Ejecutar casos guardados",
  hint: "Si ya exportó casos de una revisión anterior (JSON o Markdown), cárguelos aquí y ejecútelos en la web sin volver a revisar la historia. Solo se leen los casos aprobados; en un Markdown, un caso sin línea de estado se carga como aprobado.",
  fileLabel: "Archivo JSON o Markdown de casos exportados por el Agente QA",
  /** What the file field accepts: both formats the tool exports. */
  accept: ".json,.md,.markdown,text/markdown,application/json",
} as const;


/** What the file declares about itself. Only the parts this screen relies on are required; the rest is ignored. */
const SavedExportSchema = z.object({
  header: z.object({
    contractVersion: z.string().max(40),
    scope: z.enum(["full", "approved_test_cases"]),
    aiGenerated: z.literal(true),
    dataClassification: z.literal("synthetic"),
    model: z.string().max(200).optional(),
  }),
  request: z.object({ title: z.string().max(500) }),
  testCases: z
    .array(z.looseObject({ review: z.object({ decision: z.enum(["pending", "approved", "rejected"]) }) }))
    .max(MAX_SAVED_CASES),
});

export interface SavedCasesLoad {
  /** The title of the story the cases come from, as the file states it. Shown as text only. */
  readonly title: string;
  /** The model that produced the cases, when the file says so. */
  readonly sourceModel: string | null;
  /** Which JSON scope the file had; null for a Markdown file, which has no scope. */
  readonly scope: "full" | "approved_test_cases" | null;
  readonly format: "json" | "markdown";
  /** Only the approved cases, as the contract describes them (the review annotation is removed). */
  readonly cases: readonly TestCase[];
  /** Cases in the file that were pending or rejected: they are not loaded. */
  readonly ignored: number;
  /** Cases of a Markdown file that were loaded as approved because the block has no review status (X-59). */
  readonly withoutStatus: number;
  /** Blocks of a Markdown file that could not be read and were skipped (X-60). */
  readonly unreadable: number;
  /**
   * The execution test data the file carried (X-86): the valid entries and how many were skipped and why. It has the
   * values: the caller puts them in the session memory and shows only the names.
   */
  readonly executionTestData: ExecutionTestDataValidation;
}

export type SavedCasesResult =
  | { readonly ok: true; readonly load: SavedCasesLoad }
  | { readonly ok: false; readonly code: SavedCasesErrorCode; readonly message: string };

const failure = (code: SavedCasesErrorCode, total = 0): SavedCasesResult => ({
  ok: false,
  code,
  message: code === "no_approved" ? SAVED_CASES_MESSAGE.no_approved(total) : SAVED_CASES_MESSAGE[code],
});

/** The size check the screen runs before it reads the file. */
export function checkSavedFileSize(bytes: number): SavedCasesResult | null {
  return bytes > MAX_SAVED_FILE_BYTES ? failure("too_large") : null;
}

const isSupportedVersion = (version: string): boolean => (SUPPORTED_CONTRACT_VERSIONS as readonly string[]).includes(version);

export type SavedFormat = "json" | "markdown";

/**
 * Decides how to read the text (X-58): a file that starts with `{` or `[` is JSON; otherwise the extension decides;
 * with no clear extension, a file with a `### TC-` heading is Markdown and anything else is read as JSON.
 */
export function detectSavedFormat(text: string, fileName?: string): SavedFormat {
  const first = text.trimStart().charAt(0);
  if (first === "{" || first === "[") {
    return "json";
  }
  const name = (fileName ?? "").toLowerCase();
  if (name.endsWith(".md") || name.endsWith(".markdown")) {
    return "markdown";
  }
  if (name.endsWith(".json")) {
    return "json";
  }
  return text.startsWith("### TC-") || text.includes("\n### TC-") ? "markdown" : "json";
}

/** Turns the text of an exported file into the approved cases it carries, or says what is wrong with it. */
export function parseSavedCases(text: string, fileName?: string): SavedCasesResult {
  if (text.trim() === "") {
    return failure("empty");
  }
  return detectSavedFormat(text, fileName) === "markdown" ? parseSavedMarkdown(text) : parseSavedJson(text);
}

const DEFAULT_MARKDOWN_TITLE = "Casos de prueba de un archivo Markdown";

function parseSavedMarkdown(text: string): SavedCasesResult {
  const parsed = parseMarkdownCases(text);
  if (parsed.blocks === 0) {
    return failure("not_markdown");
  }
  if (parsed.entries.length === 0) {
    // Only blocks marked pending or rejected: say so. Nothing readable at all: the file is not in our format.
    return parsed.ignored > 0 ? failure("no_approved", parsed.ignored + parsed.unreadable) : failure("not_markdown");
  }
  return {
    ok: true,
    load: {
      title: parsed.title ?? DEFAULT_MARKDOWN_TITLE,
      sourceModel: parsed.model,
      scope: null,
      format: "markdown",
      cases: parsed.entries.map((entry) => entry.testCase),
      ignored: parsed.ignored,
      withoutStatus: parsed.entries.filter((entry) => entry.decision === "none").length,
      unreadable: parsed.unreadable,
      executionTestData: withOverflow(validateExecutionTestData(parsed.testData), parsed.testDataOverflow),
    },
  };
}

/** Lines of the Markdown section past its limit count as skipped entries ("de más"). */
function withOverflow(validation: ExecutionTestDataValidation, overflow: number): ExecutionTestDataValidation {
  return overflow === 0
    ? validation
    : { ...validation, skipped: validation.skipped + overflow, reasons: { ...validation.reasons, too_many: validation.reasons.too_many + overflow } };
}

function parseSavedJson(text: string): SavedCasesResult {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return failure("not_json");
  }
  const parsed = SavedExportSchema.safeParse(json);
  if (!parsed.success) {
    return failure("not_export");
  }
  const { header, request, testCases } = parsed.data;
  if (!isSupportedVersion(header.contractVersion)) {
    return failure("unsupported_version");
  }
  if (testCases.length === 0) {
    return failure("no_cases");
  }
  const approved = testCases.filter((item) => item.review.decision === "approved");
  if (approved.length === 0) {
    return failure("no_approved", testCases.length);
  }

  const cases: TestCase[] = [];
  for (const item of approved) {
    const { review: _review, ...fields } = item;
    const testCase = TestCaseSchema.safeParse(fields);
    if (!testCase.success) {
      return failure("not_export");
    }
    cases.push(testCase.data);
  }
  if (new Set(cases.map((item) => item.id)).size !== cases.length) {
    return failure("not_export");
  }
  return {
    ok: true,
    load: {
      title: request.title,
      sourceModel: header.model ?? null,
      scope: header.scope,
      format: "json",
      cases,
      ignored: testCases.length - approved.length,
      withoutStatus: 0,
      unreadable: 0,
      // Additive field (X-87): a file without it, or one made by a version that does not know it, loads as before.
      executionTestData: validateExecutionTestData((json as { executionTestData?: unknown }).executionTestData),
    },
  };
}

/** The line of the summary: how many were loaded and how many left out. */
export function describeSavedCounts(load: Pick<SavedCasesLoad, "cases" | "ignored">): string {
  const loaded = load.cases.length;
  return `${loaded} ${loaded === 1 ? "aprobado cargado" : "aprobados cargados"}, ${load.ignored} ${load.ignored === 1 ? "ignorado" : "ignorados"} (pendientes o rechazados)`;
}

/** Said only when a Markdown file had cases without a review status (X-59). */
export function describeWithoutStatus(count: number): string {
  return `${count} ${count === 1 ? "caso cargado por no tener estado" : "casos cargados por no tener estado"} de revisión (se tratan como aprobados porque usted eligió subir el archivo)`;
}

/** Said only when a Markdown file had blocks that could not be read (X-60). Never says what they contained. */
export function describeUnreadable(count: number): string {
  return `${count} ${count === 1 ? "bloque no se pudo leer y se omitió" : "bloques no se pudieron leer y se omitieron"}`;
}
