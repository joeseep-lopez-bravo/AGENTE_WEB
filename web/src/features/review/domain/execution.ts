import {
  CaseResultSchema,
  DEFAULT_TOKEN_BUDGET,
  MAX_ACTIONS_PER_CASE,
  MAX_CASES_PER_RUN,
  MAX_EXECUTIONS_PER_RUN,
  RUN_TIMEOUT_MS,
  RowResultSchema,
  RunResultSchema,
  STEP_TIMEOUT_MS,
  type DataAuthorization,
  type Target,
  type TestCase,
} from "@contract";
import { z } from "zod";

/**
 * Web execution of test cases (qa-agent-web-execution X-19 to X-23, X-38 to X-48). Pure: the shapes the server
 * answers with, the checks of the "Ejecutar en la web" form, and the Spanish copy. Everything the server sends is
 * untrusted and is validated with these schemas (the run result with the agent's own schema).
 */

export const MAX_TEST_DATA_ROWS = 30;
export const MAX_TEST_DATA_VALUE_LENGTH = 200;
export const TEST_DATA_NAME_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
export const RUN_ID_PATTERN = /^[a-f0-9]{32}$/;
/** The interface polls the server this often while a run is active (X-19). */
export const RUN_POLL_INTERVAL_MS = 1000;
/** Consecutive failed polls before the interface says it lost the connection. */
export const MAX_FAILED_POLLS = 3;

export const RUN_STATUSES = ["running", "completed", "cancelled", "timed_out", "failed"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

const count = z.number().int().nonnegative();
const position = z.number().int().min(1);

const StepProgressSchema = z.strictObject({
  index: position,
  description: z.string().min(1).max(1000),
  /** The agent's own sentence in Spanish: why it does this (X-46). */
  reason: z.string().min(1).max(500),
  /** The action's name (`click`, `dismiss_overlay`, `scroll`...), or `give_up` for a note: the agent wanted to stop and was asked to try another way (X-69). */
  action: z.string().min(1).max(60).optional(),
  /** The case step this action works on, or `obstacle` when it only clears something that blocks the page (X-49). */
  advances: z.union([position, z.literal("obstacle")]),
  /** `running` from the moment the agent decides; then `ok`, `failed` or `refused` (the runner did not run it). */
  status: z.enum(["running", "ok", "failed", "refused"]),
  durationMs: count.optional(),
  observed: z.string().max(2000).optional(),
  /** Evidence id of the image taken right after the step ran (X-54). Absent for a step still running, a refused one, or when none could be taken. */
  screenshot: z.string().min(1).max(200).optional(),
  /** On a check that ran: `literal` (words quoted in the case or shown by the page) or `semantic` (judged by meaning, with evidence). */
  verifiedBy: z.enum(["literal", "semantic"]).optional(),
  /** A `semantic` check: the exact piece of the page that shows the expected result. Empty when it was not met. */
  evidence: z.string().max(300).optional(),
  /** A `semantic` check: why the page meets the expectation, or what it shows instead. */
  interpretation: z.string().max(600).optional(),
});

/** One run of a Scenario Outline, for one row of its table (G-14): its own steps, live, and its own result. */
const RowProgressSchema = z.strictObject({
  index: position,
  total: position,
  status: z.enum(["pending", "running", "passed", "failed", "blocked"]),
  reached: count,
  totalSteps: count,
  steps: z.array(StepProgressSchema).max(300),
  result: RowResultSchema.optional(),
});

const CaseProgressSchema = z.strictObject({
  caseId: z.string().min(1).max(100),
  title: z.string().max(1000),
  status: z.enum(["pending", "running", "passed", "failed", "blocked"]),
  /** The highest case step an action reached so far (0 = none) and how many steps the case has (X-50). */
  reached: count,
  totalSteps: count,
  /** Appended as the agent decides them: a case has no list of steps before it runs. */
  steps: z.array(StepProgressSchema).max(300),
  /** Only a Scenario Outline: one entry per row of its table, listed from the start and updated as each row runs (G-14). */
  rows: z.array(RowProgressSchema).max(10).optional(),
  result: CaseResultSchema.optional(),
});

const RunProgressSchema = z.strictObject({
  totalCases: count,
  exploration: z.enum(["pending", "ok", "failed", "skipped"]),
  pagesExplored: count,
  cases: z.array(CaseProgressSchema).max(MAX_CASES_PER_RUN),
});

/** GET /api/runs/:id. The server never includes test data values in it. */
export const RunSnapshotSchema = z.strictObject({
  runId: z.string().regex(RUN_ID_PATTERN),
  status: z.enum(RUN_STATUSES),
  startedAt: z.string().max(100),
  finishedAt: z.string().max(100).optional(),
  durationMs: count,
  model: z.string().max(200),
  headed: z.boolean(),
  progress: RunProgressSchema,
  result: RunResultSchema.optional(),
  error: z.string().max(2000).optional(),
});

/** GET /api/runs/config. `openMode` is absent in answers of an older server. */
export const RunConfigSchema = z.strictObject({
  allowedHosts: z.array(z.string().min(1).max(300)).max(50),
  openMode: z.boolean().optional(),
  defaultHeaded: z.boolean(),
  limits: z.strictObject({
    maxCases: z.number().int().min(1).max(1000),
    /** Runs of a case in one run, counting each row of an outline as one (G-14). An older server does not send it. */
    maxExecutions: z.number().int().min(1).max(1000).optional(),
    /** Decisions the agent may take per case (X-44). */
    maxActionsPerCase: count,
    stepTimeoutMs: count,
    runTimeoutMs: count,
    maxTestData: z.number().int().min(0).max(1000),
    /** Most tokens the model calls of one run may add up to (X-44). */
    tokenBudget: count,
  }),
});

/** POST /api/runs answered 202. */
export const StartRunAcceptedSchema = z.strictObject({
  runId: z.string().regex(RUN_ID_PATTERN),
  status: z.literal("running"),
});

export type StepProgress = z.infer<typeof StepProgressSchema>;
export type RowProgress = z.infer<typeof RowProgressSchema>;
export type CaseProgress = z.infer<typeof CaseProgressSchema>;
export type RunProgress = z.infer<typeof RunProgressSchema>;
export type RunSnapshot = z.infer<typeof RunSnapshotSchema>;
export type RunConfig = z.infer<typeof RunConfigSchema>;

export function isTerminalStatus(status: RunStatus): boolean {
  return status !== "running";
}

/** What the person typed for the test data, and what travels in the single start request. */
export interface TestDataEntry {
  readonly name: string;
  readonly value: string;
}

export interface StartRunRequest {
  readonly baseUrl: string;
  readonly cases: readonly TestCase[];
  readonly testData: readonly TestDataEntry[];
  readonly headed: boolean;
  /** The classification the review already declared (always synthetic in this interface). */
  readonly dataAuthorization: DataAuthorization;
  readonly model?: string;
}

/** A start the server did not accept. `message` is the server's own Spanish text when it sent a contract failure. */
export type StartRunOutcome =
  | { readonly ok: true; readonly runId: string }
  | { readonly ok: false; readonly kind: "rejected"; readonly status: number; readonly message: string }
  | { readonly ok: false; readonly kind: "unreachable" }
  | { readonly ok: false; readonly kind: "invalid_response" };

export type GetRunOutcome =
  | { readonly ok: true; readonly run: RunSnapshot }
  | { readonly ok: false; readonly kind: "not_found" | "unreachable" | "invalid_response" };

/** The default limits, used until the server's own arrive and when they cannot be loaded. */
export const DEFAULT_RUN_LIMITS: RunConfig["limits"] = {
  maxCases: MAX_CASES_PER_RUN,
  maxExecutions: MAX_EXECUTIONS_PER_RUN,
  maxActionsPerCase: MAX_ACTIONS_PER_CASE,
  stepTimeoutMs: STEP_TIMEOUT_MS,
  runTimeoutMs: RUN_TIMEOUT_MS,
  maxTestData: MAX_TEST_DATA_ROWS,
  tokenBudget: DEFAULT_TOKEN_BUDGET,
};

// ---------------------------------------------------------------------------------------------------------------
// The form

export interface TestDataRow {
  /** Stable key for the row in the form. Not sent. */
  readonly key: string;
  readonly name: string;
  readonly value: string;
}

export interface RunFormValues {
  readonly url: string;
  readonly selectedCaseIds: readonly string[];
  /** Runs of the selected cases counting each row of an outline as one. Absent: one per case. */
  readonly selectedExecutions?: number;
  readonly rows: readonly TestDataRow[];
  readonly headed: boolean;
}

export interface RowErrors {
  readonly name?: string;
  readonly value?: string;
}

export interface RunFormErrors {
  readonly url?: string;
  readonly cases?: string;
  readonly rows: Readonly<Record<string, RowErrors>>;
}

export type RunFormResult =
  | { readonly ok: true; readonly baseUrl: string; readonly testData: readonly TestDataEntry[] }
  | { readonly ok: false; readonly errors: RunFormErrors };

export const RUN_FORM_MESSAGE = {
  urlRequired: "Escriba la dirección de la aplicación que se va a probar.",
  urlInvalid: "Escriba una dirección completa que empiece por https:// (o http:// para localhost).",
  httpsRequired: "La dirección debe empezar por https://. Solo se admite http:// para un servidor local que el operador haya permitido.",
  credentialsInUrl: "La dirección no puede incluir usuario ni contraseña.",
  noCases: "Seleccione al menos un caso de prueba.",
  nameRequired: "Escriba el nombre del dato.",
  namePattern: "El nombre usa minúsculas, números y guion bajo, empieza con una letra y tiene hasta 32 caracteres.",
  nameDuplicated: "Ya hay otro dato con este nombre.",
  valueRequired: "Falta el valor. Un dato sin valor bloquea los casos que lo usan.",
  valueTooLong: `El valor puede tener hasta ${MAX_TEST_DATA_VALUE_LENGTH} caracteres.`,
  valueControl: "El valor no puede tener saltos de línea ni otros caracteres de control.",
} as const;

/** What is wrong with one test-data row. The code says it without carrying the content (X-86). */
export type TestDataProblem = "name_required" | "name_pattern" | "value_required" | "value_too_long" | "value_control";

export const TEST_DATA_PROBLEM_MESSAGE: Readonly<Record<TestDataProblem, string>> = {
  name_required: RUN_FORM_MESSAGE.nameRequired,
  name_pattern: RUN_FORM_MESSAGE.namePattern,
  value_required: RUN_FORM_MESSAGE.valueRequired,
  value_too_long: RUN_FORM_MESSAGE.valueTooLong,
  value_control: RUN_FORM_MESSAGE.valueControl,
};

// eslint-disable-next-line no-control-regex
const VALUE_CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * The one rule set for a test datum, shared by the run form, the editor and the readers of a cases file: a name that
 * matches the pattern (already trimmed by the caller), and a value that is not empty, not too long and has no control
 * characters. Duplicates and the limit of rows are decided by the callers, who see the whole list.
 */
export function testDataRowProblems(name: string, value: string): { readonly name?: TestDataProblem; readonly value?: TestDataProblem } {
  return {
    ...(name === "" ? { name: "name_required" as const } : !TEST_DATA_NAME_PATTERN.test(name) ? { name: "name_pattern" as const } : {}),
    ...(value === ""
      ? { value: "value_required" as const }
      : value.length > MAX_TEST_DATA_VALUE_LENGTH
        ? { value: "value_too_long" as const }
        : VALUE_CONTROL_CHARACTERS.test(value)
          ? { value: "value_control" as const }
          : {}),
  };
}

export const casesLimitMessage = (selected: number, max: number): string =>
  `Se pueden ejecutar como máximo ${max} casos por vez. Hay ${selected} seleccionados: quite ${selected - max}.`;

/** More runs than the server allows once every row of an outline counts as one (G-14). */
export const executionsLimitMessage = (executions: number, max: number): string =>
  `Se pueden ejecutar como máximo ${max} ejecuciones por vez, y cada fila de una tabla de ejemplos cuenta como una. Hay ${executions}: quite casos o filas.`;

/** «Ejemplo 2 de 3»: the label of one row of an outline in every view of a run (G-14). */
export const describeRow = (row: { readonly index: number; readonly total: number }): string => `Ejemplo ${row.index} de ${row.total}`;

export const hostNotAllowedMessage = (allowedHosts: readonly string[]): string =>
  `Ese sitio no está en la lista de permitidos. Sitios permitidos: ${allowedHosts.join(", ")}.`;

/**
 * What the server said about which sites a run may visit. In open mode (the default) any public https site is
 * accepted and `allowedHosts` holds only explicit extras (for example a local server). In list mode only those hosts.
 */
export interface HostRule {
  readonly openMode: boolean;
  readonly allowedHosts: readonly string[];
}

/** An older server does not send `openMode`: a config with hosts and no flag is a list. */
export function hostRuleOf(config: RunConfig): HostRule {
  return { openMode: config.openMode ?? config.allowedHosts.length === 0, allowedHosts: config.allowedHosts };
}

const LOCAL_HOSTNAMES: ReadonlySet<string> = new Set(["localhost", "127.0.0.1"]);

/**
 * Only what the browser can tell without the network: a complete address, https (http for a local server the
 * operator listed), no credentials, and, in list mode, a listed host. The server decides everything about addresses
 * (private, internal, ports, DNS): that logic is not repeated here.
 */
function checkUrl(raw: string, rule: HostRule | null): string | null {
  const text = raw.trim();
  if (text === "") {
    return RUN_FORM_MESSAGE.urlRequired;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return RUN_FORM_MESSAGE.urlInvalid;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return RUN_FORM_MESSAGE.urlInvalid;
  }
  if (url.username !== "" || url.password !== "") {
    return RUN_FORM_MESSAGE.credentialsInUrl;
  }
  if (rule === null) {
    return null;
  }
  const listed = rule.allowedHosts.includes(url.host.toLowerCase()) || rule.allowedHosts.includes(url.hostname.toLowerCase());
  if (rule.openMode) {
    const localAndListed = listed && LOCAL_HOSTNAMES.has(url.hostname.toLowerCase());
    return url.protocol === "http:" && !localAndListed ? RUN_FORM_MESSAGE.httpsRequired : null;
  }
  return listed ? null : hostNotAllowedMessage(rule.allowedHosts);
}

/** A row with nothing typed in it is not a datum: it is dropped, not an error. */
const isBlankRow = (row: TestDataRow) => row.name.trim() === "" && row.value === "";

/**
 * Checks the "Ejecutar en la web" form on the client. The server checks again; this only saves a round trip and says
 * what is wrong in the person's words. `hostRule` is `null` while the server's config is unknown (the server decides).
 */
/** The rows of a test-data editor, checked with the rules of the run form: what is wrong with each row, and the entries when all is well. */
export function validateTestDataRows(allRows: readonly TestDataRow[]): {
  readonly rowErrors: Readonly<Record<string, RowErrors>>;
  readonly entries: readonly TestDataEntry[];
  /** Rows with something typed in them (blank rows are dropped, not errors). */
  readonly count: number;
} {
  const rowErrors: Record<string, RowErrors> = {};
  const rows = allRows.filter((row) => !isBlankRow(row));
  const seen = new Set<string>();
  const entries: TestDataEntry[] = [];

  for (const row of rows) {
    const name = row.name.trim();
    const errors: { name?: string; value?: string } = {};
    const problems = testDataRowProblems(name, row.value);
    if (problems.name !== undefined) {
      errors.name = TEST_DATA_PROBLEM_MESSAGE[problems.name];
    } else if (seen.has(name)) {
      errors.name = RUN_FORM_MESSAGE.nameDuplicated;
    }
    seen.add(name);
    if (problems.value !== undefined) {
      errors.value = TEST_DATA_PROBLEM_MESSAGE[problems.value];
    }
    if (errors.name !== undefined || errors.value !== undefined) {
      rowErrors[row.key] = errors;
    }
    entries.push({ name, value: row.value });
  }
  return { rowErrors, entries, count: rows.length };
}

export function validateRunForm(
  values: RunFormValues,
  limits: RunConfig["limits"],
  hostRule: HostRule | null,
): RunFormResult {
  const { rowErrors, entries: testData, count } = validateTestDataRows(values.rows);
  const rows = { length: count };

  const urlError = checkUrl(values.url, hostRule);
  const selected = values.selectedCaseIds.length;
  const executions = values.selectedExecutions ?? selected;
  const maxExecutions = limits.maxExecutions ?? MAX_EXECUTIONS_PER_RUN;
  const casesError =
    selected === 0
      ? RUN_FORM_MESSAGE.noCases
      : selected > limits.maxCases
        ? casesLimitMessage(selected, limits.maxCases)
        : executions > maxExecutions
          ? executionsLimitMessage(executions, maxExecutions)
          : null;
  const rowsTooMany = rows.length > limits.maxTestData;

  if (urlError !== null || casesError !== null || Object.keys(rowErrors).length > 0 || rowsTooMany) {
    return {
      ok: false,
      errors: {
        ...(urlError === null ? {} : { url: urlError }),
        ...(casesError === null ? {} : { cases: casesError }),
        rows: rowErrors,
      },
    };
  }
  return { ok: true, baseUrl: values.url.trim(), testData };
}

// ---------------------------------------------------------------------------------------------------------------
// Copy

export const EXECUTION_TAB_LABEL = "Ejecución";

/** Where the cases of a run come from (X-36): the review in this session, or a file the person loaded. */
export type RunSource = "review" | "file";

export const RUN_SOURCE_LABEL: Readonly<Record<RunSource, string>> = {
  review: "Casos de la revisión",
  file: "Casos cargados desde archivo",
};

/** Only approved cases can be run (X-31). Shown in the dialog, and as the reason when none is approved. */
export const APPROVED_ONLY_NOTE = "Solo se pueden ejecutar casos aprobados: los pendientes y los rechazados no aparecen en la lista.";
export const NO_APPROVED_CASES_REASON = "Apruebe al menos un caso de prueba para poder ejecutarlo en la web.";

/** AC-X12: said in every view and every export of a run. */
export const RUN_NOTICE =
  "Cada veredicto queda pendiente de revisión humana. Un caso que falla no es un defecto confirmado: puede deberse a una decisión equivocada del agente, a un cambio en la página o a los datos de prueba.";

/** One line in the dialog that says how a run works now (X-39). */
export const AGENT_DECIDES_NOTE = "El agente decide cómo llegar (menú, buscador, enlaces) a partir de lo que ve en la página.";

export const RUN_STATUS_LABEL: Readonly<Record<RunStatus, string>> = {
  running: "En curso",
  completed: "Terminada",
  cancelled: "Cancelada",
  timed_out: "Detenida por superar el tiempo máximo (30 minutos)",
  failed: "No se pudo ejecutar",
};

export const CASE_STATUS_LABEL: Readonly<Record<CaseProgress["status"], string>> = {
  pending: "Pendiente",
  running: "En curso",
  passed: "Pasó",
  failed: "Falló",
  blocked: "Bloqueado",
};

export const STEP_STATUS_LABEL: Readonly<Record<StepProgress["status"], string>> = {
  running: "En curso",
  ok: "Hecho",
  failed: "Falló",
  refused: "Rechazado",
};

/** What «Rechazado» means, said once under a step that shows it. */
export const REFUSED_STEP_NOTE = "El ejecutor no hizo esta propuesta del agente (por ejemplo una comprobación que no sale del caso o un paso fuera de orden) y no cuenta para el veredicto.";

/** A note in the trace: the agent wanted to give up and the runner asked it to try another way (X-69). It was never an action. */
export const GIVE_UP_ACTION = "give_up";
export const GIVE_UP_TITLE = "El agente quiso rendirse";
export const GIVE_UP_NOTE = "Intento rechazado: el agente quiso rendirse y se le pidió probar otra vía. No cuenta como una acción fallida.";
export const isGiveUpNote = (step: { readonly action?: string | undefined }): boolean => step.action === GIVE_UP_ACTION;

/** The label next to a step: which step of the case it serves, or that it only clears something in the way (X-49). */
export const OBSTACLE_LABEL = "Quitando un aviso";
export const DISMISS_OVERLAY_LABEL = "Cerrando ventana emergente";
export const SCROLL_LABEL = "Desplazando la página";
export const GIVE_UP_LABEL = "Intento rechazado";
export const describeAdvances = (advances: StepProgress["advances"]): string =>
  advances === "obstacle" ? OBSTACLE_LABEL : `Paso ${advances} del caso`;

/** The same label, but the two new actions and the give-up note say what they are (X-67, X-69, X-71). */
export function describeStepKind(step: { readonly advances: StepProgress["advances"]; readonly action?: string | undefined }): string {
  if (isGiveUpNote(step)) return GIVE_UP_LABEL;
  if (step.action === "dismiss_overlay") return DISMISS_OVERLAY_LABEL;
  if (step.action === "scroll") return step.advances === "obstacle" ? SCROLL_LABEL : `${SCROLL_LABEL} · ${describeAdvances(step.advances)}`;
  return describeAdvances(step.advances);
}

/** The line of a step: the agent's own English description, except for the note, which has none worth reading. */
export const describeStepLine = (step: { readonly description: string; readonly action?: string | undefined }): string =>
  isGiveUpNote(step) ? GIVE_UP_TITLE : step.description;

/** What the driver said when it closed a pop-up (the strategy used): worth showing even though the step worked (X-67). */
export const hasUsefulObservation = (step: { readonly status: StepProgress["status"]; readonly action?: string | undefined; readonly observed?: string | undefined }): boolean =>
  step.observed !== undefined && step.status === "ok" && step.action === "dismiss_overlay";

/** How a check was verified, said so the person can audit it (the "catálogo de productos" fix). */
export const VERIFIED_LITERAL_LABEL = "Verificada por texto exacto";
export const VERIFIED_SEMANTIC_LABEL = "Verificada por interpretación";

export interface VerificationView {
  readonly mode: "literal" | "semantic";
  /** One line: the way, and for an interpretation that held, the exact piece of the page that shows it. */
  readonly headline: string;
  /** For an interpretation: why the page meets the expected result, or what it shows instead. */
  readonly interpretation?: string;
}

/** The verification line of a check that ran, or `null` for any other step (and for a report from before it existed). */
export function verificationView(step: {
  readonly status: StepProgress["status"];
  readonly verifiedBy?: "literal" | "semantic" | undefined;
  readonly evidence?: string | undefined;
  readonly interpretation?: string | undefined;
}): VerificationView | null {
  if (step.verifiedBy === "literal") return { mode: "literal", headline: VERIFIED_LITERAL_LABEL };
  if (step.verifiedBy !== "semantic") return null;
  const evidence = step.evidence?.trim() ?? "";
  const headline = step.status === "ok" && evidence !== "" ? `${VERIFIED_SEMANTIC_LABEL}: ${evidence}` : `${VERIFIED_SEMANTIC_LABEL}: no se cumple`;
  return { mode: "semantic", headline, ...(step.interpretation === undefined || step.interpretation === "" ? {} : { interpretation: step.interpretation }) };
}

/** The image under an executed step (X-54, X-57). Said when it is missing and in the reports. */
export const NO_IMAGE_LABEL = "Sin imagen";
export const NO_IMAGE_NOTE = "No se pudo tomar la imagen de este paso. El resultado del paso no cambia.";
export const IMAGES_NOTICE =
  "Las imágenes pueden mostrar los valores de datos de prueba que se escribieron en la página (por ejemplo un usuario). No las comparta si contienen datos que no deban salir de aquí.";

const STEP_RESULT_WORD: Readonly<Partial<Record<StepProgress["status"], string>>> = { ok: "hecho", failed: "falló" };

/** A step that ran (it worked or failed) has an image after it; one still running or one that was refused never does. */
export const hasExecuted = (step: Pick<StepProgress, "status">): boolean => step.status === "ok" || step.status === "failed";

/** The text alternative of a step's image: the case step it served, what it did and how it ended (X-57). */
export function describeStepImage(step: Pick<StepProgress, "advances" | "description" | "status">): string {
  return `${describeAdvances(step.advances)}: ${step.description}, resultado ${STEP_RESULT_WORD[step.status] ?? "sin resultado"}`;
}

/**
 * «Avance: 2 de 4 pasos». While the case runs, or when it is blocked, it is the highest step an action reached. A case
 * that ran its checks (passed or failed) covered every step before it asked to check, so it shows them all.
 */
export function describeCaseProgress(item: Pick<CaseProgress, "status" | "reached" | "totalSteps">): string | null {
  if (item.totalSteps === 0 || item.status === "pending") {
    return null;
  }
  const done = item.status === "passed" || item.status === "failed" ? item.totalSteps : Math.min(item.reached, item.totalSteps);
  return `Avance: ${done} de ${item.totalSteps} ${item.totalSteps === 1 ? "paso" : "pasos"}`;
}

/** The runner's reason for a case it stopped because it kept acting without getting to a new case step (X-51). */
export const DRIFT_REASON_PREFIX = "El agente no avanza hacia el caso";
export const isDriftReason = (reason: string | undefined): boolean => reason?.startsWith(DRIFT_REASON_PREFIX) === true;
export const DRIFT_BLOCKED_NOTE =
  "El agente no avanza hacia el caso: hizo 8 acciones seguidas sin llegar a un paso nuevo, así que el ejecutor lo detuvo. Revise los pasos de abajo y cómo está redactado el caso.";

export const EXPLORATION_LABEL: Readonly<Record<RunProgress["exploration"], string>> = {
  pending: "Leyendo la aplicación",
  ok: "Correcta",
  failed: "Falló: el agente trabajó sin la lista de páginas",
  skipped: "No se hizo",
};

export function describeTarget(target: Target): string {
  if ("role" in target) {
    return `${target.role} «${target.name}»`;
  }
  return "label" in target ? `campo «${target.label}»` : `texto «${target.text}»`;
}

export const CONNECTION_LOST_MESSAGE =
  "Perdí la conexión con el servidor. La ejecución puede seguir en marcha en el servidor: puede reintentar para volver a consultarla.";

export const RUN_FORGOTTEN_MESSAGE =
  "El servidor ya no tiene esta ejecución (se reinició o se descartó). Los resultados que ya se vieron en pantalla siguen aquí.";

export const START_UNREACHABLE_MESSAGE = "No se pudo contactar con el servidor. Compruebe que sigue en marcha e inténtelo de nuevo.";

export const START_INVALID_MESSAGE = "El servidor respondió algo que la aplicación no entiende. Inténtelo de nuevo.";

export const BROWSER_LOCATION_NOTICE =
  "El navegador se abre en la computadora donde corre el servidor de esta aplicación, no en la que usted está mirando (si es la misma, lo verá abrirse).";

export const OPEN_MODE_HINT = "Puede escribir cualquier sitio público con https. Solo se navega dentro del sitio que escriba.";

export const OPEN_MODE_EXTRAS_HINT = (extras: readonly string[]): string => `También están permitidos: ${extras.join(", ")}.`;

export const RESPONSIBLE_USE_NOTICE =
  "Ejecute solo en sitios que le pertenecen o que tiene permiso de probar. Algunos sitios bloquean la automatización.";

export const SYNTHETIC_RUN_NOTICE =
  "Solo datos sintéticos. No escriba datos de personas: los valores que ponga aquí no van al modelo ni a los informes de la ejecución; se envían una sola vez al servidor al empezar y se recuerdan solo en la memoria de esta sesión.";

/** One line per case for the screen reader when a case finishes. */
export function describeCaseFinished(caseResult: Pick<CaseProgress, "caseId" | "status">): string {
  return `Caso ${caseResult.caseId}: ${CASE_STATUS_LABEL[caseResult.status].toLowerCase()}.`;
}

export interface RunTotalsView {
  readonly passed: number;
  readonly failed: number;
  readonly blocked: number;
}

/** Counts from the progress while the run goes on, and from the result when there is one. */
export function totalsOf(run: RunSnapshot): RunTotalsView {
  if (run.result !== undefined) {
    return run.result.totals;
  }
  const cases = run.progress.cases;
  return {
    passed: cases.filter((item) => item.status === "passed").length,
    failed: cases.filter((item) => item.status === "failed").length,
    blocked: cases.filter((item) => item.status === "blocked").length,
  };
}

/** The tokens the model calls used and the budget they count against (X-44). Absent until the run has a result. */
export interface TokenUsageView {
  readonly used: number;
  readonly budget: number;
  /** Whole percent of the budget used, capped at 100 for display. */
  readonly percent: number;
  readonly exhausted: boolean;
}

export function tokenUsageOf(run: RunSnapshot): TokenUsageView | null {
  const result = run.result;
  if (result === undefined || result.tokenBudget <= 0) {
    return null;
  }
  const used = result.usage?.totalTokens ?? 0;
  return {
    used,
    budget: result.tokenBudget,
    percent: Math.min(100, Math.round((used / result.tokenBudget) * 100)),
    exhausted: result.budgetExhausted,
  };
}

/** Thousands with a dot, always (the Spanish locale of the platform skips it for four digits, and the numbers must read alike). */
export const formatTokens = (value: number): string => String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");

export function formatRunDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes === 0 ? `${seconds} s` : `${minutes} min ${String(seconds % 60).padStart(2, "0")} s`;
}

export function describeRunFinished(run: RunSnapshot): string {
  const totals = totalsOf(run);
  const summary = `${totals.passed} pasaron, ${totals.failed} fallaron, ${totals.blocked} bloqueados.`;
  switch (run.status) {
    case "completed":
      return run.result?.budgetExhausted === true
        ? `Ejecución detenida: se agotó el presupuesto de tokens. ${summary} Se conservaron los resultados obtenidos. Pendiente de revisión humana.`
        : `Ejecución terminada: ${summary} Pendiente de revisión humana.`;
    case "cancelled":
      return `Ejecución cancelada: ${summary} Se conservaron los resultados obtenidos.`;
    case "timed_out":
      return `Ejecución detenida por superar el tiempo máximo: ${summary}`;
    case "failed":
      return "La ejecución no se pudo llevar a cabo.";
    case "running":
      return "Ejecución en curso.";
  }
}
