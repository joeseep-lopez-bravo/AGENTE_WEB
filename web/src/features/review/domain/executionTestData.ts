import { MAX_TEST_DATA_ROWS, testDataRowProblems } from "./execution";

/**
 * The execution test data as a named list (qa-agent-web-execution X-82 to X-87). Pure. The list is kept in memory for the
 * session, can be written to a cases file when the person asks for it, and is read back from one. Whatever comes from a
 * file is untrusted: it is validated with the same rules as the run dialog, an invalid entry is skipped and only counted,
 * and no message ever repeats what an entry said.
 */

export interface ExecutionTestDataEntry {
  readonly name: string;
  readonly value: string;
}

export const EXECUTION_TEST_DATA_HEADING = "Datos de prueba de la ejecución";
export const EXECUTION_TEST_DATA_CHECKBOX_LABEL = "Incluir los datos de prueba de la ejecución";
/** Visible next to the checkbox of the export dialog (X-84). */
export const EXECUTION_TEST_DATA_EXPORT_WARNING =
  "Los valores se escriben en texto plano dentro del archivo. Comparta ese archivo solo si los datos son sintéticos.";
/** Written in the file itself, in the JSON `executionTestDataNotice` and in the blockquote of the Markdown section (X-85). */
export const EXECUTION_TEST_DATA_FILE_NOTICE =
  "Este archivo contiene valores de datos de prueba escritos en texto plano. Compártalo solo si son datos sintéticos.";
export const EXECUTION_TEST_DATA_CLEARED_MESSAGE = "Datos de prueba borrados de la memoria de esta sesión.";

/** More entries than this in a file cannot be ours: the rest is not looked at, only counted. */
const MAX_SCANNED_ENTRIES = 500;

export type TestDataSkipReason = "shape" | "name" | "value" | "control" | "duplicate" | "too_many";

export interface ExecutionTestDataValidation {
  /** The entries that pass, in order, with their names trimmed. At most 10. */
  readonly valid: readonly ExecutionTestDataEntry[];
  /** How many entries were left out. */
  readonly skipped: number;
  /** Why, by category. Never the content. */
  readonly reasons: Readonly<Record<TestDataSkipReason, number>>;
}

/**
 * Keeps the entries of `list` that are valid. The same rules as the run dialog: a name of lowercase letters, digits and
 * underscore (up to 32), a value that is not empty, has up to 200 characters and no control characters, no duplicated
 * name (the first one stays) and at most 30 entries. `list` may be anything: a JSON field of a file is passed as it is.
 */
export function validateExecutionTestData(list: unknown, max: number = MAX_TEST_DATA_ROWS): ExecutionTestDataValidation {
  const reasons: Record<TestDataSkipReason, number> = { shape: 0, name: 0, value: 0, control: 0, duplicate: 0, too_many: 0 };
  const valid: ExecutionTestDataEntry[] = [];
  if (!Array.isArray(list)) {
    if (list !== undefined && list !== null) {
      reasons.shape = 1;
    }
    return { valid, skipped: reasons.shape, reasons };
  }
  const seen = new Set<string>();
  const scanned = Math.min(list.length, MAX_SCANNED_ENTRIES);
  for (let index = 0; index < scanned; index += 1) {
    const item: unknown = list[index];
    if (typeof item !== "object" || item === null) {
      reasons.shape += 1;
      continue;
    }
    const { name: rawName, value } = item as { name?: unknown; value?: unknown };
    if (typeof rawName !== "string" || typeof value !== "string") {
      reasons.shape += 1;
      continue;
    }
    const name = rawName.trim();
    if (name === "" && value === "") {
      reasons.shape += 1;
      continue;
    }
    const problems = testDataRowProblems(name, value);
    if (problems.name !== undefined) {
      reasons.name += 1;
    } else if (problems.value === "value_control") {
      reasons.control += 1;
    } else if (problems.value !== undefined) {
      reasons.value += 1;
    } else if (seen.has(name)) {
      reasons.duplicate += 1;
    } else if (valid.length >= max) {
      reasons.too_many += 1;
    } else {
      seen.add(name);
      valid.push({ name, value });
    }
  }
  // Entries past the scan limit are only counted.
  reasons.too_many += list.length - scanned;
  const skipped = reasons.shape + reasons.name + reasons.value + reasons.control + reasons.duplicate + reasons.too_many;
  return { valid, skipped, reasons };
}

const REASON_LABEL: Readonly<Record<TestDataSkipReason, readonly [string, string]>> = {
  shape: ["con un formato que no se entiende", "con un formato que no se entiende"],
  name: ["con un nombre no válido", "con un nombre no válido"],
  value: ["con el valor vacío o demasiado largo", "con el valor vacío o demasiado largo"],
  control: ["con caracteres de control en el valor", "con caracteres de control en el valor"],
  duplicate: ["repetido", "repetidos"],
  too_many: ["de más (el máximo son 30)", "de más (el máximo son 30)"],
};

/** «Se omitieron 3 datos de prueba del archivo: 1 con un nombre no válido, 2 repetidos». Counts and categories only. */
export function describeSkippedTestData(validation: Pick<ExecutionTestDataValidation, "skipped" | "reasons">): string {
  const parts = (Object.keys(REASON_LABEL) as TestDataSkipReason[])
    .filter((reason) => validation.reasons[reason] > 0)
    .map((reason) => `${validation.reasons[reason]} ${REASON_LABEL[reason][validation.reasons[reason] === 1 ? 0 : 1]}`);
  const n = validation.skipped;
  return `${n === 1 ? "Se omitió" : "Se omitieron"} ${n} dato${n === 1 ? "" : "s"} de prueba del archivo: ${parts.join(", ")}.`;
}

/** «Datos de prueba cargados: username, password». The names only, never the values (X-86). */
export function describeLoadedTestData(entries: readonly ExecutionTestDataEntry[]): string {
  return `Datos de prueba cargados: ${entries.map((entry) => entry.name).join(", ")}`;
}
