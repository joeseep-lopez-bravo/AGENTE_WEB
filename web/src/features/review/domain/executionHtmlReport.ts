import {
  CASE_STATUS_LABEL,
  DRIFT_BLOCKED_NOTE,
  EXPLORATION_LABEL,
  GIVE_UP_NOTE,
  GIVE_UP_TITLE,
  IMAGES_NOTICE,
  NO_IMAGE_LABEL,
  NO_IMAGE_NOTE,
  REFUSED_STEP_NOTE,
  RUN_NOTICE,
  RUN_SOURCE_LABEL,
  RUN_STATUS_LABEL,
  STEP_STATUS_LABEL,
  describeCaseProgress,
  describeStepImage,
  describeStepKind,
  describeStepLine,
  formatRunDuration,
  formatTokens,
  hasExecuted,
  hasUsefulObservation,
  isDriftReason,
  isGiveUpNote,
  tokenUsageOf,
  totalsOf,
  verificationView,
  type CaseProgress,
  type RunSnapshot,
} from "./execution";
import { EDITED_REPORT_LINE, reportCases, type RunExportInput } from "./executionExport";
import REPORT_STYLE_SHEET from "./executionHtmlReport.styles.txt?raw";

/**
 * The self-contained HTML report of an execution (X-73 to X-81). Pure and deterministic: the same run, fields, date and
 * images give the same string. One file with inline CSS, every step image as a data URI, no script and no external
 * resource, so it opens offline anywhere. Every piece of text is escaped; the optional fields are plain text; the document
 * carries a strict Content-Security-Policy meta so that nothing hostile could run or load even if something slipped by.
 */

export const REPORT_FIELD_MAX_LENGTH = 120;
export const DEFAULT_HTML_REPORT_TITLE = "Informe de ejecución de pruebas";
/** A document bigger than this is refused: the images are never dropped to make it fit (X-77). */
export const MAX_HTML_REPORT_BYTES = 100 * 1024 * 1024;

export interface ReportFields {
  readonly title: string;
  readonly responsible: string;
  readonly reference: string;
}
export type ReportFieldName = keyof ReportFields;
export type ReportFieldErrors = Partial<Record<ReportFieldName, string>>;

export const REPORT_FIELD_LABEL: Readonly<Record<ReportFieldName, string>> = {
  title: "Título del informe (opcional)",
  responsible: "Responsable (opcional)",
  reference: "Referencia: historia, ticket o id (opcional)",
};

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS_GLOBAL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
/** Bidirectional overrides could make a text read in another order than it is written. */
const BIDI_CONTROLS = /[\u202a-\u202e\u2066-\u2069]/g;

/** Spanish messages that name the rule and never repeat what was typed. */
export function validateReportFields(fields: ReportFields): ReportFieldErrors {
  const errors: ReportFieldErrors = {};
  for (const name of ["title", "responsible", "reference"] as const) {
    const value = fields[name].trim();
    if (value.length > REPORT_FIELD_MAX_LENGTH) {
      errors[name] = `Use hasta ${REPORT_FIELD_MAX_LENGTH} caracteres (hay ${value.length}).`;
    } else if (CONTROL_CHARACTERS.test(value)) {
      errors[name] = "Use solo texto: sin saltos de línea ni caracteres de control.";
    }
  }
  return errors;
}

/** An optional field as it goes into the file: plain text without control characters, trimmed and at most 120 characters. */
export function cleanReportField(value: string | undefined): string {
  return (value ?? "").replace(CONTROL_CHARACTERS_GLOBAL, " ").replace(BIDI_CONTROLS, "").replace(/\s+/g, " ").trim().slice(0, REPORT_FIELD_MAX_LENGTH);
}

/** The one place where text becomes markup: every `&`, `<`, `>`, quote and backtick, with control and bidi characters removed. */
export function escapeHtml(text: string): string {
  return text
    .replace(CONTROL_CHARACTERS_GLOBAL, "")
    .replace(BIDI_CONTROLS, "")
    .replace(/[&<>"'`]/g, (character) => {
      switch (character) {
        case "&":
          return "&amp;";
        case "<":
          return "&lt;";
        case ">":
          return "&gt;";
        case '"':
          return "&quot;";
        case "'":
          return "&#39;";
        default:
          return "&#96;";
      }
    });
}

const pad = (value: number) => String(value).padStart(2, "0");

export function htmlReportFileName(at: Date): string {
  return `informe-ejecucion-${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}.html`;
}

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const dateLabel = (at: Date): string => `${at.getDate()} de ${MONTHS[at.getMonth()]} de ${at.getFullYear()}, ${pad(at.getHours())}:${pad(at.getMinutes())}`;

/** What the file's text asks for when something is not there. */
export const IMAGE_UNAVAILABLE_LABEL = "Imagen no disponible";
export const IMAGE_UNAVAILABLE_NOTE = "No se pudo leer la imagen de este paso al preparar el informe. El resultado del paso no cambia.";
export const NO_IMAGE_REFUSED_NOTE = "Este paso no se ejecutó, así que no tiene imagen.";
export const NO_IMAGE_RUNNING_NOTE = "Este paso no llegó a terminar, así que no tiene imagen.";

export const HTML_REPORT_TOO_LARGE_MESSAGE =
  "El informe superaría los 100 MB que admite un solo archivo. No se omite ninguna imagen: ejecute menos casos por informe y vuelva a generarlo.";

/** Reading the images (X-77): 4 at a time, each with a time limit, each no bigger than this. */
export const MAX_CONCURRENT_IMAGE_READS = 4;
export const EVIDENCE_IMAGE_TIMEOUT_MS = 15_000;
export const MAX_EVIDENCE_IMAGE_BYTES = 5 * 1024 * 1024;

/** What reading one image answers: its data URI, or that it cannot be read (the report then says «Imagen no disponible»). */
export type EvidenceImageOutcome = { readonly ok: true; readonly dataUri: string } | { readonly ok: false };

export const HTML_REPORT_FAILED_MESSAGE = "No se pudo preparar el informe. Inténtelo de nuevo.";
export const HTML_REPORT_PROGRESS_MESSAGE = (done: number, total: number): string => `Preparando el informe: ${done} de ${total} imágenes`;
export const HTML_REPORT_CANCELLED_MESSAGE = "Se canceló la preparación del informe. No se descargó nada.";
export const htmlReportSuccessMessage = (fileName: string): string => `El informe ${fileName} se generó en su equipo. Queda pendiente de revisión humana.`;

/** What leaves nothing and goes nowhere: said in the dialog before building (X-74, X-78). */
export const HTML_REPORT_DIALOG_NOTES: readonly string[] = [
  "El informe se arma en este navegador con lo que ya muestra la pantalla y las imágenes de cada paso. No usa ningún modelo ni envía nada a otro servicio, y el archivo se abre sin conexión.",
  IMAGES_NOTICE,
  "Queda pendiente de revisión humana: un caso que falla no es un defecto confirmado.",
];

/** The ids of the images the report needs, in the order of the steps and without repeats: the steps that ran and have one. */
export function evidenceIdsOf(input: Pick<RunExportInput, "run" | "editedCaseIds">): string[] {
  const ids: string[] = [];
  for (const item of reportCases(input.run, input.editedCaseIds ?? [])) {
    for (const step of [...item.steps, ...(item.rows ?? []).flatMap((row) => row.steps)]) {
      if (hasExecuted(step) && step.image !== null && !ids.includes(step.image)) {
        ids.push(step.image);
      }
    }
  }
  return ids;
}

export interface ExecutionHtmlInput extends RunExportInput {
  readonly title?: string;
  readonly responsible?: string;
  readonly reference?: string;
}

/** Evidence id -> data URI, or `null` for an image that could not be read. An id that is absent is treated as unreadable. */
export type InlinedImages = ReadonlyMap<string, string | null>;

/** The CSP of the file (X-79): nothing may load but data images, and no script can run. */
export const REPORT_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'";

/** The style sheet lives in its own file (a text asset, not CSS: the app's theme rules and tooling do not apply to a standalone file) with its own light palette. */
const STYLES = REPORT_STYLE_SHEET.replace(/\/\*[\s\S]*?\*\//g, "").trim();

const e = escapeHtml;

const chipClassOf = (status: CaseProgress["status"] | "ok" | "failed" | "refused" | "running"): string => {
  switch (status) {
    case "passed":
    case "ok":
      return "chip ok";
    case "failed":
      return "chip bad";
    case "blocked":
    case "refused":
      return "chip warn";
    default:
      return "chip";
  }
};

const IMAGE_URI = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;

/** The width and height of a JPEG read from the start of its data URI (the SOF marker), or `undefined` when it cannot be read. */
export function jpegSizeOfDataUri(uri: string): { readonly width: number; readonly height: number } | undefined {
  try {
    const encoded = uri.slice(uri.indexOf(",") + 1, uri.indexOf(",") + 1 + 87_380);
    const binary = atob(encoded.slice(0, encoded.length - (encoded.length % 4)));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        return undefined;
      }
      const marker = bytes[offset + 1] ?? 0;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const height = ((bytes[offset + 5] ?? 0) << 8) | (bytes[offset + 6] ?? 0);
        const width = ((bytes[offset + 7] ?? 0) << 8) | (bytes[offset + 8] ?? 0);
        return width > 0 && height > 0 && width <= 20_000 && height <= 20_000 ? { width, height } : undefined;
      }
      offset += 2 + (((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0));
    }
  } catch {
    return undefined;
  }
  return undefined;
}

type ReportCase = ReturnType<typeof reportCases>[number];
type ReportStep = ReportCase["steps"][number];

/** `scope` makes the anchors of a step unique: the case (`3`), or one row of an outline (`3-ej-2`). */
function stepHtml(scope: string, step: ReportStep, images: InlinedImages): string {
  const stepId = `caso-${scope}-paso-${step.index}`;
  const figureId = `img-${scope}-${step.index}`;
  const giveUp = isGiveUpNote(step);
  const executed = hasExecuted(step);
  const head = `<div class="step-head"><span class="num">${step.index}.</span><span class="chip">${e(describeStepKind(step))}</span><span class="${chipClassOf(step.status)}"><span class="sr">Resultado: </span>${e(STEP_STATUS_LABEL[step.status])}</span></div>`;
  const parts = [head];
  parts.push(`<p><span class="lbl">${giveUp ? "Qué pasó" : "Acción"}:</span> <span class="act">${e(describeStepLine(step))}</span></p>`);
  parts.push(`<p><span class="lbl">Razón del agente:</span> ${e(step.reason)}</p>`);
  if (giveUp) {
    parts.push(`<p>${e(GIVE_UP_NOTE)}</p>`);
  } else if (step.status === "refused") {
    parts.push(`<p>${e(REFUSED_STEP_NOTE)}</p>`);
  }
  if (!giveUp && step.observed !== undefined && (step.status === "failed" || step.status === "refused")) {
    parts.push(`<p><span class="lbl">Observado:</span> <span class="obs">${e(step.observed)}</span></p>`);
  } else if (step.observed !== undefined && hasUsefulObservation(step)) {
    parts.push(`<p><span class="lbl">Cómo se cerró:</span> <span class="obs">${e(step.observed)}</span></p>`);
  }
  const verification = verificationView(step);
  if (verification !== null) {
    parts.push(
      `<p class="verified"><span class="lbl">${e(verification.headline)}</span>${verification.interpretation === undefined ? "" : ` <span class="obs">${e(verification.interpretation)}</span>`}</p>`,
    );
  }
  if (!executed) {
    parts.push(`<p class="noimg">${e(NO_IMAGE_LABEL)}. ${e(step.status === "running" ? NO_IMAGE_RUNNING_NOTE : NO_IMAGE_REFUSED_NOTE)}</p>`);
  } else if (step.image === null) {
    parts.push(`<p class="noimg">${e(NO_IMAGE_LABEL)}. ${e(NO_IMAGE_NOTE)}</p>`);
  } else {
    const uri = images.get(step.image);
    if (typeof uri !== "string" || !IMAGE_URI.test(uri)) {
      parts.push(`<p class="noimg">${e(IMAGE_UNAVAILABLE_LABEL)}. ${e(IMAGE_UNAVAILABLE_NOTE)}</p>`);
    } else {
      const size = jpegSizeOfDataUri(uri);
      const dimensions = size === undefined ? "" : ` width="${size.width}" height="${size.height}"`;
      const alt = describeStepImage({ advances: step.advances, description: step.description, status: step.status });
      const result = step.status === "ok" ? "hecho" : "falló";
      parts.push(
        `<figure class="shot" id="${figureId}"><a class="zoom" href="#${figureId}"><img src="${uri}" alt="${e(alt)}"${dimensions}><span class="sr"> Abrir la imagen en grande</span></a><figcaption>Paso ${step.index}: ${result}</figcaption><a class="close" href="#${stepId}">Cerrar la imagen ampliada</a></figure>`,
      );
    }
  }
  return `<li class="step s-${step.status}" id="${stepId}">${parts.join("")}</li>`;
}

type ReportFailure = NonNullable<ReportCase["failure"]>;

function failureHtml(failure: ReportFailure, scope: string): string {
  return `<div class="failure" role="note"><h4>Falló en el paso ${failure.stepIndex} (paso ${failure.caseStep} del caso)</h4><p>${e(failure.description)}</p><div class="diff"><div><h5>Esperado</h5><p>${e(failure.expected)}</p></div><div><h5>Observado</h5><p>${e(failure.observed)}</p></div></div><p><a href="#caso-${scope}-paso-${failure.stepIndex}">Ver el paso y su imagen</a></p></div>`;
}

/** The lines of the Gherkin of a case, with their keywords (G-14): text only, parameters as `<nombre>`, never a table value. */
function gherkinHtml(gherkin: NonNullable<ReportCase["gherkin"]>): string {
  return `<div class="gherkin" role="group" aria-label="Gherkin del caso"><p class="gk-head"><span class="gk">${e(gherkin.scenarioKeyword)}:</span></p>${gherkin.lines.map((line) => `<p class="gk-line"><span class="gk">${e(line.keyword)}</span> ${e(line.text)}</p>`).join("")}</div>`;
}

function stepsHtml(steps: readonly ReportStep[], scope: string, label: string, images: InlinedImages): string {
  return steps.length === 0
    ? `<p class="hint">Este caso no llegó a ejecutar ningún paso.</p>`
    : `<ol class="steps" aria-label="${e(label)}">${steps.map((step) => stepHtml(scope, step, images)).join("")}</ol>`;
}

/** One row of a Scenario Outline: «Ejemplo 2 de 3», its verdict, why it did not run or failed, and its steps (G-14). */
function rowHtml(item: ReportCase, caseNumber: number, row: NonNullable<ReportCase["rows"]>[number], images: InlinedImages): string {
  const scope = `${caseNumber}-ej-${row.index}`;
  const progress = describeCaseProgress({ status: row.verdict, reached: row.reachedSteps, totalSteps: row.totalSteps });
  const parts = [
    `<div class="row-head"><h4>${e(row.label)}</h4><span class="${chipClassOf(row.verdict)}"><span class="sr">Veredicto: </span>${e(row.verdictLabel)}</span></div>`,
    ...(progress === null ? [] : [`<p class="hint">${e(progress)}</p>`]),
    ...(row.reason === undefined ? [] : [`<div class="stopped" role="note"><p><span class="lbl">${row.verdict === "blocked" ? "Por qué no se ejecutó" : "Motivo (detalle técnico)"}:</span> ${e(row.reason)}</p></div>`]),
    ...(row.failure === undefined ? [] : [failureHtml(row.failure, scope)]),
    stepsHtml(row.steps, scope, `Pasos del caso ${item.caseId}, ${row.label.toLowerCase()}`, images),
  ];
  return `<section class="example" id="caso-${scope}" aria-label="${e(row.label)} del caso ${e(item.caseId)}">${parts.join("")}</section>`;
}

function caseHtml(item: ReportCase, caseNumber: number, images: InlinedImages): string {
  const parts: string[] = [];
  parts.push(
    `<div class="case-head"><h3>${e(item.caseId)} · ${e(item.title)}</h3><span class="${chipClassOf(item.verdict)}"><span class="sr">Veredicto: </span>${e(item.verdictLabel)}</span></div>`,
  );
  const progress = item.rows === undefined ? describeCaseProgress({ status: item.verdict, reached: item.reachedSteps, totalSteps: item.totalSteps }) : null;
  if (progress !== null) {
    parts.push(`<p class="hint">${e(progress)}</p>`);
  }
  if (item.edited) {
    parts.push(`<p class="hint">${e(EDITED_REPORT_LINE)}</p>`);
  }
  if (item.gherkin !== undefined) {
    parts.push(gherkinHtml(item.gherkin));
  }
  if (item.verdict === "failed" && item.failure !== undefined) {
    parts.push(failureHtml(item.failure, String(caseNumber)));
  }
  if (item.reason !== undefined && item.verdict !== "failed") {
    const drift = isDriftReason(item.reason);
    parts.push(
      `<div class="stopped" role="note">${drift ? `<p>${e(DRIFT_BLOCKED_NOTE)}</p>` : ""}<p><span class="lbl">${item.verdict === "blocked" && !drift ? "Por qué se detuvo" : "Motivo (detalle técnico)"}:</span> ${e(item.reason)}</p></div>`,
    );
  } else if (item.reason !== undefined) {
    parts.push(`<p class="hint"><span class="lbl">Motivo (detalle técnico):</span> ${e(item.reason)}</p>`);
  }
  if (item.rows === undefined) {
    parts.push(stepsHtml(item.steps, String(caseNumber), `Pasos del caso ${item.caseId}`, images));
  } else {
    parts.push(...item.rows.map((row) => rowHtml(item, caseNumber, row, images)));
  }
  return `<section class="case" id="caso-${caseNumber}" aria-label="Caso ${e(item.caseId)}">${parts.join("")}</section>`;
}

function summaryCards(run: RunSnapshot, input: RunExportInput, caseCount: number): string {
  const totals = totalsOf(run);
  const usage = run.result?.usage;
  const budget = tokenUsageOf(run);
  const cards: Array<readonly [string, string]> = [
    ["Estado de la ejecución", RUN_STATUS_LABEL[run.status]],
    ["Resultado", `${totals.passed} pasaron, ${totals.failed} fallaron, ${totals.blocked} bloqueados`],
    ["Casos", String(caseCount)],
    ["Duración", formatRunDuration(run.durationMs)],
    ["Modelo", run.model],
    ...(usage === undefined ? [] : [["Tokens", `${formatTokens(usage.totalTokens)} (${formatTokens(usage.promptTokens)} de entrada, ${formatTokens(usage.completionTokens)} de salida)${run.result === undefined ? "" : ` en ${run.result.modelCalls} decisiones del agente`}`] as const]),
    ...(budget === null ? [] : [["Presupuesto de tokens", `${formatTokens(budget.used)} de ${formatTokens(budget.budget)} (${budget.percent} %)${budget.exhausted ? ", agotado" : ""}`] as const]),
    ["Exploración de la aplicación", `${EXPLORATION_LABEL[run.progress.exploration]}${run.progress.exploration === "ok" ? ` (${run.progress.pagesExplored} páginas leídas)` : ""}`],
    ["Navegador visible", run.headed ? "sí" : "no"],
    ["Origen de los casos", RUN_SOURCE_LABEL[input.source ?? "review"]],
  ];
  return `<ul class="cards">${cards.map(([key, value]) => `<li class="card"><span class="k">${e(key)}</span><span class="v">${e(value)}</span></li>`).join("")}</ul>`;
}

/**
 * The whole document. `images` maps an evidence id to its data URI (or `null` when it could not be read); only a JPEG data
 * URI of the expected shape is ever written into `src`, so a value that is not one is shown as an unavailable image.
 */
export function buildRunReportHtml(input: ExecutionHtmlInput, images: InlinedImages): string {
  const { run } = input;
  const title = cleanReportField(input.title) || DEFAULT_HTML_REPORT_TITLE;
  const reference = cleanReportField(input.reference);
  const responsible = cleanReportField(input.responsible);
  const cases = reportCases(run, input.editedCaseIds ?? [], input.gherkin);

  const meta = [
    ...(reference === "" ? [] : [["Referencia", reference] as const]),
    ...(responsible === "" ? [] : [["Responsable", responsible] as const]),
    ["Fecha y hora", dateLabel(input.exportedAt)] as const,
  ];

  const index = cases
    .map((item, position) => {
      const progress = item.rows === undefined ? describeCaseProgress({ status: item.verdict, reached: item.reachedSteps, totalSteps: item.totalSteps }) : null;
      return `<li><span class="what"><a href="#caso-${position + 1}">${e(item.caseId)} · ${e(item.title)}</a></span><span class="${chipClassOf(item.verdict)}"><span class="sr">Veredicto: </span>${e(item.verdictLabel)}</span>${progress === null ? "" : `<span class="hint">${e(progress)}</span>`}</li>`;
    })
    .join("");

  return [
    "<!DOCTYPE html>",
    '<html lang="es">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="${REPORT_CSP}">`,
    '<meta name="referrer" content="no-referrer">',
    `<title>${e(title)}</title>`,
    `<style>${STYLES}</style>`,
    "</head>",
    "<body>",
    '<a class="skip" href="#contenido">Saltar al contenido</a>',
    '<div class="wrap">',
    `<header class="top"><h1>${e(title)}</h1><dl class="meta">${meta.map(([key, value]) => `<div><dt>${e(key)}</dt><dd>${e(value)}</dd></div>`).join("")}</dl></header>`,
    '<main id="contenido">',
    `<section aria-label="Avisos"><p class="notice" role="note">${e(RUN_NOTICE)}</p><p class="notice warn" role="note">${e(IMAGES_NOTICE)}</p></section>`,
    `<section aria-labelledby="resumen"><h2 id="resumen">Resumen</h2>${summaryCards(run, input, cases.length)}${run.error === undefined ? "" : `<p class="notice warn" role="note">Error: ${e(run.error)}</p>`}</section>`,
    `<nav aria-labelledby="indice"><h2 id="indice">Índice de casos</h2>${cases.length === 0 ? '<p class="hint">La ejecución no tiene casos.</p>' : `<ol class="index">${index}</ol>`}</nav>`,
    `<section aria-labelledby="detalle"><h2 id="detalle">Detalle de los casos</h2>${cases.map((item, position) => caseHtml(item, position + 1, images)).join("")}</section>`,
    "</main>",
    `<footer class="foot"><p>Informe generado en el navegador a partir de lo que registró la ejecución, sin modelo ni servicios externos. Todo veredicto es una propuesta pendiente de revisión humana.</p></footer>`,
    "</div>",
    "</body>",
    "</html>",
    "",
  ].join("\n");
}
