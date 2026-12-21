import { describe, expect, it } from "vitest";
import type { CaseResult, ExecutionStep, TraceEntry } from "@contract";
import { GIVE_UP_NOTE, IMAGES_NOTICE, RUN_NOTICE, type RunSnapshot } from "./execution";
import {
  DEFAULT_HTML_REPORT_TITLE,
  IMAGE_UNAVAILABLE_LABEL,
  REPORT_CSP,
  buildRunReportHtml,
  cleanReportField,
  escapeHtml,
  evidenceIdsOf,
  htmlReportFileName,
  jpegSizeOfDataUri,
  validateReportFields,
  type ExecutionHtmlInput,
  type InlinedImages,
} from "./executionHtmlReport";
import { EDITED_REPORT_LINE } from "./executionExport";
import STYLE_SHEET from "./executionHtmlReport.styles.txt?raw";
import { makeCaseProgress, makeFinishedSnapshot, makeRunSnapshot, makeTraceEntry } from "../../../test/runService";

const AT = new Date(2026, 11, 19, 21, 29, 0);
const SENTINEL = "Zq7-SENTINEL-value";

/** A JPEG that is only a header: enough for its size to be read. The tag makes each one different. */
function jpegUri(width = 1280, height = 800, tag = "x"): string {
  const bytes = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...[...tag].map((c) => c.charCodeAt(0)), 0xff, 0xd9];
  return `data:image/jpeg;base64,${btoa(String.fromCharCode(...bytes))}`;
}

const click = (advances: number, name: string): ExecutionStep => ({ action: "click", advances, target: { role: "button", name } });
const check: ExecutionStep = { action: "expect_visible", advances: 3, target: { text: "Inicio" } };

function caseResult(overrides: Partial<CaseResult> & { caseId: string; trace: TraceEntry[]; verdict: CaseResult["verdict"] }): CaseResult {
  return { title: `Caso ${overrides.caseId}`, reached: 2, totalSteps: 3, durationMs: 40, ...overrides };
}

/** Three cases: one that passed (an obstacle, a refused give-up note, a refused check), one that failed and one blocked by drift. */
function richRun(): RunSnapshot {
  const passedTrace = [
    makeTraceEntry(1, { action: "dismiss_overlay", advances: "obstacle" }, { description: "Dismiss the dialog or overlay", observed: "Strategy used: clicked a close control, and the dialog closed.", screenshot: "TC-001-1.jpg" }),
    makeTraceEntry(2, click(1, "Entrar"), { description: 'Click button "Entrar"', screenshot: "TC-001-2.jpg" }),
    makeTraceEntry(3, { action: "dismiss_overlay", advances: "obstacle" }, { action: "give_up", description: "The agent wanted to give up", status: "refused", observed: "Refused (1 of 2): do not give up yet." }),
    makeTraceEntry(4, check, { description: 'Expect text "Inicio" to be visible', screenshot: "TC-001-4.jpg" }),
    makeTraceEntry(5, { action: "expect_visible", advances: 3, target: { text: "Envío gratis" } }, { description: 'Expect text "Envío gratis" to be visible', status: "refused", observed: "The check was refused." }),
  ];
  const failedTrace = [
    makeTraceEntry(1, click(1, "Buscar"), { description: 'Click button "Buscar"', screenshot: "TC-002-1.jpg" }),
    makeTraceEntry(2, check, { description: 'Expect text "Auriculares" to be visible', status: "failed", observed: 'Observed text: "No encontramos productos"', screenshot: "TC-002-2.jpg" }),
    makeTraceEntry(3, click(2, "Comprar"), { description: 'Click button "Comprar"' }),
  ];
  const blockedTrace = [makeTraceEntry(1, click(1, "Menú"), { description: 'Click button "Menú"', screenshot: "TC-003-1.jpg" })];
  const results = [
    caseResult({ caseId: "TC-001", title: "Entrar a la tienda", verdict: "passed", trace: passedTrace, reached: 2 }),
    caseResult({
      caseId: "TC-002",
      title: "El producto no existe",
      verdict: "failed",
      trace: failedTrace,
      failure: { stepIndex: 2, caseStep: 2, description: 'Expect text "Auriculares" to be visible', expected: 'Expect text "Auriculares" to be visible', observed: 'Observed text: "No encontramos productos"', screenshot: "TC-002-2.jpg" },
    }),
    caseResult({ caseId: "TC-003", title: "Vaga por la tienda", verdict: "blocked", trace: blockedTrace, reached: 1, reason: "El agente no avanza hacia el caso: 8 acciones sin llegar a un paso nuevo." }),
  ];
  const base = makeFinishedSnapshot();
  return {
    ...base,
    progress: { ...base.progress, totalCases: 3, cases: [makeCaseProgress("TC-001", "passed", { title: "Entrar a la tienda", reached: 2 }), makeCaseProgress("TC-002", "failed", { title: "El producto no existe" }), makeCaseProgress("TC-003", "blocked", { title: "Vaga por la tienda", reached: 1 })] },
    result: { ...base.result!, cases: results, totals: { passed: 1, failed: 1, blocked: 1 } },
  };
}

const imagesFor = (run: RunSnapshot, skip: readonly string[] = []): InlinedImages =>
  new Map(evidenceIdsOf({ run }).map((id) => [id, skip.includes(id) ? null : jpegUri(1280, 800, id)]));

const input = (run = richRun(), extra: Partial<ExecutionHtmlInput> = {}): ExecutionHtmlInput => ({ run, baseUrl: "https://www.saucedemo.com/", exportedAt: AT, ...extra });

const stepBlocks = (html: string): string[] => html.split('<li class="step ').slice(1).map((block) => block.slice(0, block.indexOf("</li>")));
const textOf = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/, "").replace(/<img[^>]*>/g, "<img>");

describe("the HTML report: document and notices (X-75, X-76, X-79, X-80)", () => {
  const run = richRun();
  const html = buildRunReportHtml(input(run, { title: "Informe de la HU-7", responsible: "Ana", reference: "HU-7" }), imagesFor(run));

  it("is a complete HTML5 document in Spanish with its charset, viewport, strict CSP, title and skip link", () => {
    expect(html.startsWith('<!DOCTYPE html>\n<html lang="es">')).toBe(true);
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">`);
    expect(REPORT_CSP).toBe("default-src 'none'; img-src data:; style-src 'unsafe-inline'");
    expect(html).toContain("<title>Informe de la HU-7</title>");
    expect(html).toContain('<a class="skip" href="#contenido">Saltar al contenido</a>');
    expect(html).toContain('<main id="contenido">');
    expect(html.trimEnd().endsWith("</html>")).toBe(true);
  });

  it("has the header with title, reference, responsible and the date and time, and the two notices", () => {
    expect(html).toContain("<h1>Informe de la HU-7</h1>");
    expect(html).toContain("<dt>Referencia</dt><dd>HU-7</dd>");
    expect(html).toContain("<dt>Responsable</dt><dd>Ana</dd>");
    expect(html).toContain("<dt>Fecha y hora</dt><dd>19 de diciembre de 2026, 21:29</dd>");
    expect(html).toContain(escapeHtml(RUN_NOTICE));
    expect(html).toContain(escapeHtml(IMAGES_NOTICE));
    expect(html).toContain("pendiente de revisión humana");
  });

  it("uses the default title, and leaves out the fields that were not given", () => {
    const plain = buildRunReportHtml(input(run), imagesFor(run));
    expect(plain).toContain(`<h1>${DEFAULT_HTML_REPORT_TITLE}</h1>`);
    expect(plain).not.toContain("<dt>Referencia</dt>");
    expect(plain).not.toContain("<dt>Responsable</dt>");
  });

  it("has summary cards with the same facts as the text report", () => {
    for (const part of ["Terminada", "1 pasaron, 1 fallaron, 1 bloqueados", "5 s", "fixture-model", "Exploración de la aplicación", "Correcta (2 páginas leídas)", "Navegador visible", "Origen de los casos", "Casos de la revisión"]) {
      expect(html).toContain(part);
    }
    // The token cards are not part of the report (they stay out of the document).
    expect(html).not.toContain("decisiones del agente");
    expect(html).not.toContain("Presupuesto de tokens");
  });

  it("has an index with a link and a verdict chip with words for each case, and every link points at an id that exists", () => {
    for (const [position, caseId] of [[1, "TC-001"], [2, "TC-002"], [3, "TC-003"]] as const) {
      expect(html).toContain(`<a href="#caso-${position}">${caseId} · `);
    }
    expect(html).toMatch(/<span class="chip ok"><span class="sr">Veredicto: <\/span>Pasó<\/span>/);
    expect(html).toMatch(/<span class="chip bad"><span class="sr">Veredicto: <\/span>Falló<\/span>/);
    expect(html).toMatch(/<span class="chip warn"><span class="sr">Veredicto: <\/span>Bloqueado<\/span>/);
    const ids = new Set([...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]));
    for (const match of html.matchAll(/href="#([^"]+)"/g)) {
      expect(ids.has(match[1]!), `#${match[1]} has no target`).toBe(true);
    }
  });

  it("marks an edited case, and says where cases from a file come from", () => {
    const edited = buildRunReportHtml(input(run, { editedCaseIds: ["TC-002"], source: "file" }), imagesFor(run));
    expect(edited.split(EDITED_REPORT_LINE).length - 1).toBe(1);
    expect(edited).toContain("Casos cargados desde archivo");
  });
});

describe("the HTML report: the steps and their images (X-76, X-77, AC-X49)", () => {
  const run = richRun();
  const html = buildRunReportHtml(input(run), imagesFor(run));

  it("puts every executed step's figure inside its own step, after its text, in order", () => {
    const blocks = stepBlocks(html);
    expect(blocks).toHaveLength(9);
    for (const block of blocks) {
      const figure = block.indexOf("<figure");
      if (figure === -1) continue;
      expect(block.indexOf("Razón del agente")).toBeGreaterThan(-1);
      expect(figure).toBeGreaterThan(block.indexOf("Razón del agente"));
      expect(block.split("<figure").length - 1).toBe(1);
      // Nothing comes after the figure: it is the last thing of its step.
      expect(block.slice(block.indexOf("</figure>") + "</figure>".length)).toBe("");
    }
    // 9 steps: 2 refused, 1 executed without an image id; the other 6 have their figure.
    expect(html.split("<figure").length - 1).toBe(6);
    const numbers = [...html.matchAll(/<li class="step [^"]+" id="caso-(\d)-paso-(\d)"/g)].map((m) => `${m[1]}.${m[2]}`);
    expect(numbers).toEqual(["1.1", "1.2", "1.3", "1.4", "1.5", "2.1", "2.2", "2.3", "3.1"]);
  });

  it("gives each figure a caption «Paso N: resultado» and an alt text with the step, what it did and how it ended", () => {
    expect(html).toContain("<figcaption>Paso 1: hecho</figcaption>");
    expect(html).toContain("<figcaption>Paso 2: falló</figcaption>");
    expect(html).toContain('alt="Paso 1 del caso: Click button &quot;Entrar&quot;, resultado hecho"');
    expect(html).toContain('alt="Quitando un aviso: Dismiss the dialog or overlay, resultado hecho"');
    expect(html).toContain('alt="Paso 3 del caso: Expect text &quot;Auriculares&quot; to be visible, resultado falló"');
    for (const match of html.matchAll(/<img [^>]*>/g)) {
      expect(match[0]).toMatch(/^<img src="data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}" alt="[^"]+"/);
    }
  });

  it("reads the size of each image so the browser can reserve its space", () => {
    expect(html).toMatch(/<img src="data:image\/jpeg;base64,[^"]+" alt="[^"]*" width="1280" height="800">/);
    const odd = buildRunReportHtml(input(run), new Map([["TC-001-1.jpg", "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ=="]]));
    expect(odd).toMatch(/<img src="data:image\/jpeg;base64,\/9j\/4AAQSkZJRgABAQ==" alt="[^"]*">/);
  });

  it("shows the step's number, what it serves, the action as recorded, its result chip with words, the reason and the observed text", () => {
    expect(html).toContain('<span class="num">2.</span><span class="chip">Paso 1 del caso</span><span class="chip ok"><span class="sr">Resultado: </span>Hecho</span>');
    expect(html).toContain('<span class="chip">Cerrando ventana emergente</span>');
    expect(html).toContain('<span class="act">Click button &quot;Entrar&quot;</span>');
    expect(html).toContain("Razón del agente:</span> Razón del paso 2.");
    expect(html).toContain('Cómo se cerró:</span> <span class="obs">Strategy used: clicked a close control, and the dialog closed.</span>');
    expect(html).toContain('Observado:</span> <span class="obs">Observed text: &quot;No encontramos productos&quot;</span>');
    expect(html).toContain('<span class="chip bad"><span class="sr">Resultado: </span>Falló</span>');
    expect(html).toContain('<span class="chip warn"><span class="sr">Resultado: </span>Rechazado</span>');
  });

  it("says «Sin imagen» for a refused step and for an executed one with no image id, and «Imagen no disponible» for an unreadable one", () => {
    expect(html.split("Sin imagen. Este paso no se ejecutó, así que no tiene imagen.").length - 1).toBe(2);
    expect(html).toContain("Sin imagen. No se pudo tomar la imagen de este paso. El resultado del paso no cambia.");
    const unreadable = buildRunReportHtml(input(run), imagesFor(run, ["TC-001-2.jpg", "TC-003-1.jpg"]));
    expect(unreadable.split(`${IMAGE_UNAVAILABLE_LABEL}. No se pudo leer la imagen`).length - 1).toBe(2);
    expect(unreadable.split("<figure").length - 1).toBe(4);
    // The step keeps all its text.
    expect(unreadable).toContain('<span class="act">Click button &quot;Entrar&quot;</span>');
    const missing = buildRunReportHtml(input(run), new Map());
    expect(missing.split(IMAGE_UNAVAILABLE_LABEL).length - 1).toBe(6);
  });

  it("shows the note of a refused give-up with its own label and no English text, and the refused-step note", () => {
    const block = stepBlocks(html)[2]!;
    expect(block).toContain('<span class="chip">Intento rechazado</span>');
    expect(block).toContain("El agente quiso rendirse");
    expect(block).toContain(escapeHtml(GIVE_UP_NOTE));
    expect(block).not.toContain("The agent wanted to give up");
    expect(stepBlocks(html)[4]).toContain("El ejecutor no hizo esta propuesta del agente");
  });

  it("highlights expected against observed and links to the failing step for a failed case", () => {
    expect(html).toContain('<div class="failure" role="note"><h4>Falló en el paso 2 (paso 2 del caso)</h4>');
    expect(html).toContain("<h5>Esperado</h5><p>Expect text &quot;Auriculares&quot; to be visible</p>");
    expect(html).toContain("<h5>Observado</h5><p>Observed text: &quot;No encontramos productos&quot;</p>");
    expect(html).toContain('<a href="#caso-2-paso-2">Ver el paso y su imagen</a>');
  });

  it("says why a blocked case stopped, with the drift note when it is one", () => {
    expect(html).toContain('<div class="stopped" role="note"><p>El agente no avanza hacia el caso');
    const base = richRun();
    const other: RunSnapshot = { ...base, result: { ...base.result!, cases: base.result!.cases.map((item) => (item.verdict === "blocked" ? { ...item, reason: "No encuentro el menú." } : item)) } };
    const out = buildRunReportHtml(input(other), imagesFor(other));
    expect(out).toContain("Por qué se detuvo:</span> No encuentro el menú.");
    expect(out).not.toContain("El agente no avanza hacia el caso");
  });

  it("shows the progress of each case and says so when a case ran no step", () => {
    expect(html).toContain("Avance: 3 de 3 pasos");
    expect(html).toContain("Avance: 1 de 3 pasos");
    const base = richRun();
    const empty: RunSnapshot = { ...base, result: { ...base.result!, cases: base.result!.cases.map((item) => (item.caseId === "TC-003" ? { ...item, trace: [] } : item)) } };
    expect(buildRunReportHtml(input(empty), imagesFor(empty))).toContain("Este caso no llegó a ejecutar ningún paso.");
  });

  it("lists the image ids of the steps that ran, in order and once", () => {
    expect(evidenceIdsOf({ run })).toEqual(["TC-001-1.jpg", "TC-001-2.jpg", "TC-001-4.jpg", "TC-002-1.jpg", "TC-002-2.jpg", "TC-003-1.jpg"]);
    expect(evidenceIdsOf({ run: makeRunSnapshot() })).toEqual([]);
  });

  it("uses the live steps while a case has no result yet (a run cut short)", () => {
    const base = richRun();
    const live: RunSnapshot = {
      ...base,
      status: "cancelled",
      result: undefined,
      progress: { ...base.progress, cases: [makeCaseProgress("TC-009", "running", { title: "En curso", steps: [{ index: 1, description: "Click it", reason: "Pruebo.", advances: 1, status: "ok", screenshot: "TC-009-1.jpg" }, { index: 2, description: "Click that", reason: "Sigo.", advances: 1, status: "running" }] })] },
    };
    const out = buildRunReportHtml(input(live), new Map([["TC-009-1.jpg", jpegUri()]]));
    expect(out).toContain("Cancelada");
    expect(out.split("<figure").length - 1).toBe(1);
    expect(out).toContain("Este paso no llegó a terminar, así que no tiene imagen.");
  });
});

describe("the HTML report: safety of the file (X-79, AC-X51)", () => {
  const run = richRun();
  const html = buildRunReportHtml(input(run, { title: "T", reference: "R" }), imagesFor(run));

  it("has no script, no external resource, no inline style from data and only anchors to ids", () => {
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<(link|iframe|object|embed|form|base)\b/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/javascript:/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    const css = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!;
    expect(css).not.toMatch(/@import|url\(|https?:|expression\(/i);
    for (const match of html.matchAll(/\s(?:src|href)="([^"]*)"/g)) {
      const value = match[1]!;
      expect(value.startsWith("#") || value.startsWith("data:image/jpeg;base64,"), value.slice(0, 40)).toBe(true);
    }
    expect(textOf(html)).not.toMatch(/https?:\/\//);
  });

  it("escapes hostile text in every place a text goes: titles, steps, reasons, observed, failure, optional fields", () => {
    const hostile = `<script>alert(1)</script> "><img src=x onerror=alert(2)> 'single' \`tick\` & &amp; </style>`;
    const base = richRun();
    const withHostile: RunSnapshot = {
      ...base,
      model: hostile,
      error: hostile,
      progress: { ...base.progress, cases: base.progress.cases.map((item) => ({ ...item, title: hostile })) },
      result: {
        ...base.result!,
        cases: base.result!.cases.map((item) => ({
          ...item,
          title: hostile,
          ...(item.reason === undefined ? {} : { reason: hostile }),
          ...(item.failure === undefined ? {} : { failure: { ...item.failure, description: hostile, expected: hostile, observed: hostile } }),
          trace: item.trace.map((entry) => ({ ...entry, description: hostile, reason: hostile, ...(entry.observed === undefined ? {} : { observed: hostile }) })),
        })),
      },
    };
    const out = buildRunReportHtml(input(withHostile, { title: hostile, responsible: hostile, reference: hostile }), imagesFor(base));
    expect(out).not.toMatch(/<script/i);
    expect(out).not.toContain("<img src=x");
    expect(out).not.toContain("</style> ");
    expect(out).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(out).toContain("&quot;&gt;&lt;img src=x onerror=alert(2)&gt;");
    expect(out).toContain("&amp;amp;");
    expect(out).toContain("&#96;tick&#96;");
    expect(out).toContain("&#39;single&#39;");
    // The only <style> is ours, and the only images are the report's own.
    expect(out.split("<style>").length - 1).toBe(1);
    expect(out.split("<img ").length - 1).toBe(6);
    for (const match of out.matchAll(/<img [^>]*>/g)) expect(match[0]).toMatch(/^<img src="data:image\/jpeg;base64,[A-Za-z0-9+/=]+" alt="[^"<>]*"/);
  });

  it("only writes a JPEG data URI of the expected shape into src: anything else is an unavailable image", () => {
    const bad = ["javascript:alert(1)", "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=", 'data:image/jpeg;base64,AAAA" onerror="alert(1)', "https://evil.example/x.jpg", "data:text/html;base64,PHNjcmlwdD4="];
    for (const uri of bad) {
      const out = buildRunReportHtml(input(run), new Map(evidenceIdsOf({ run }).map((id) => [id, uri])));
      expect(out).not.toContain(uri);
      expect(out).not.toMatch(/<script/i);
      expect(out.split("<img ").length - 1).toBe(0);
      expect(out.split(IMAGE_UNAVAILABLE_LABEL).length - 1).toBe(6);
    }
  });

  it("never carries a test data value: the text part is only what the (already redacted) run holds", () => {
    expect(html).not.toContain(SENTINEL);
    const base = richRun();
    const redacted: RunSnapshot = { ...base, result: { ...base.result!, cases: base.result!.cases.map((item) => ({ ...item, trace: item.trace.map((entry) => ({ ...entry, description: entry.description.replace("Entrar", "{{usuario}}") })) })) } };
    const out = buildRunReportHtml(input(redacted), imagesFor(redacted));
    expect(out).not.toContain(SENTINEL);
    expect(out).toContain("{{usuario}}");
    expect(html).toContain("pueden mostrar los valores de datos de prueba");
  });

  it("cleans the optional fields as plain text: control characters out, 120 characters at most", () => {
    const out = buildRunReportHtml(input(run, { title: `Hola\u0001\n\tmundo${"x".repeat(300)}`, responsible: "\u202eAna\u202c" }), imagesFor(run));
    const title = /<h1>([^<]*)<\/h1>/.exec(out)![1]!;
    expect(title.length).toBe(120);
    expect(title.startsWith("Hola mundoxxx")).toBe(true);
    expect(out).toContain("<dd>Ana</dd>");
    expect(out).not.toMatch(/[\u0000-\u0008\u000e-\u001f\u202a-\u202e]/);
  });
});

describe("the HTML report: layout, print and contrast (X-80)", () => {
  const run = richRun();
  const html = buildRunReportHtml(input(run), imagesFor(run));
  const css = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!;

  it("has print rules that avoid splitting a step from its image and drop shadows, and a CSS-only larger view", () => {
    const print = css.slice(css.indexOf("@media print"));
    expect(print).toContain("page-break-inside:avoid");
    expect(print).toContain("break-inside:avoid");
    expect(print).toMatch(/box-shadow:none/);
    expect(print).toContain(".skip");
    expect(css).toContain(".shot:target");
    expect(css).toContain("max-width:960px");
    expect(css).toContain("border-radius:8px");
    expect(css).toContain(":focus-visible");
    expect(html).toContain('<a class="close" href="#caso-1-paso-1">Cerrar la imagen ampliada</a>');
    expect(html).toContain('<a class="zoom" href="#img-1-1">');
  });

  const luminance = (hex: string): number => {
    const channels = [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255).map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
  };
  const ratio = (a: string, b: string): number => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high! + 0.05) / (low! + 0.05);
  };
  /** The palette of the file, read from the `:root` block of its own style sheet: `--indigo-soft` becomes `indigoSoft`. */
  const P = Object.fromEntries(
    [...(/:root\{([^}]*)\}/.exec(STYLE_SHEET)?.[1] ?? "").matchAll(/--([a-z-]+):(#[0-9A-Fa-f]{6})/g)].map((match) => [match[1]!.replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase()), match[2]!]),
  ) as Record<"page" | "surface" | "text" | "muted" | "border" | "indigo" | "indigoSoft" | "okBg" | "okText" | "warnBg" | "warnText" | "dangerBg" | "dangerText" | "neutralBg" | "neutralText" | "overlay" | "onOverlay", string>;

  it.each([
    ["text on surface", P.text, P.surface],
    ["text on page", P.text, P.page],
    ["muted on surface", P.muted, P.surface],
    ["muted on page", P.muted, P.page],
    ["indigo (headings, links) on page", P.indigo, P.page],
    ["indigo on surface", P.indigo, P.surface],
    ["indigo on its soft tint", P.indigo, P.indigoSoft],
    ["text on the notice tint", P.text, P.indigoSoft],
    ["ok chip", P.okText, P.okBg],
    ["warning chip and notices", P.warnText, P.warnBg],
    ["danger chip and failure box", P.dangerText, P.dangerBg],
    ["neutral chip and code", P.neutralText, P.neutralBg],
    ["text on the white boxes inside the failure", P.text, P.surface],
    ["caption on the large view", P.onOverlay, P.overlay],
    ["close link on the large view", P.indigo, P.surface],
  ])("%s has at least 4.5:1", (_label, foreground, background) => {
    expect(ratio(foreground, background)).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps every colour literal inside the :root palette: the rules only use its variables", () => {
    expect(Object.keys(P)).toHaveLength(17);
    const rules = css.replace(/:root\{[^}]*\}/, "");
    expect(rules.match(/#[0-9A-Fa-f]{3,8}\b/g) ?? []).toEqual([]);
    expect([...rules.matchAll(/var\(--([a-z-]+)\)/g)].length).toBeGreaterThan(40);
    const defined = new Set([...(/:root\{([^}]*)\}/.exec(css)?.[1] ?? "").matchAll(/--([a-z-]+):/g)].map((match) => match[1]));
    for (const match of rules.matchAll(/var\(--([a-z-]+)\)/g)) expect(defined.has(match[1]!), match[1]).toBe(true);
  });
});

describe("the HTML report: determinism and size", () => {
  it("gives the same string for the same input", () => {
    const run = richRun();
    const first = buildRunReportHtml(input(run, { title: "A", responsible: "B", reference: "C" }), imagesFor(run));
    const second = buildRunReportHtml(input(richRun(), { title: "A", responsible: "B", reference: "C" }), imagesFor(richRun()));
    expect(second).toBe(first);
  });

  it("builds a 20-case, 25-step run with all its images quickly", () => {
    const base = richRun();
    const cases = Array.from({ length: 20 }, (_, caseIndex) => {
      const id = `TC-${String(caseIndex + 1).padStart(3, "0")}`;
      return caseResult({ caseId: id, verdict: "passed", trace: Array.from({ length: 25 }, (_unused, step) => makeTraceEntry(step + 1, click(1, `B${step}`), { screenshot: `${id}-${step + 1}.jpg` })) });
    });
    const big: RunSnapshot = { ...base, progress: { ...base.progress, totalCases: 20, cases: cases.map((item) => makeCaseProgress(item.caseId, "passed")) }, result: { ...base.result!, cases, totals: { passed: 20, failed: 0, blocked: 0 } } };
    const images = imagesFor(big);
    expect(images.size).toBe(500);
    const startedAt = performance.now();
    const out = buildRunReportHtml(input(big), images);
    expect(performance.now() - startedAt).toBeLessThan(2000);
    expect(out.split("<figure").length - 1).toBe(500);
  });

  it("names the file by date and time", () => {
    expect(htmlReportFileName(new Date(2026, 0, 5, 9, 7))).toBe("informe-ejecucion-2026-01-05-0907.html");
  });
});

describe("escapeHtml, the optional fields and the JPEG size", () => {
  it("escapes & < > quotes and backticks, once", () => {
    expect(escapeHtml(`<script>alert("x") & 'y' \`z\`</script>`)).toBe("&lt;script&gt;alert(&quot;x&quot;) &amp; &#39;y&#39; &#96;z&#96;&lt;/script&gt;");
    expect(escapeHtml("a &amp; b")).toBe("a &amp;amp; b");
    expect(escapeHtml("")).toBe("");
  });

  it("keeps unicode, accents and emoji untouched, drops control and bidi characters, and keeps new lines", () => {
    expect(escapeHtml("Ñandú — café ✓ 日本語 😀")).toBe("Ñandú — café ✓ 日本語 😀");
    expect(escapeHtml("a\u0000b\u0008c\u007fd\u202ee")).toBe("abcde");
    expect(escapeHtml("línea 1\nlínea 2\ttab")).toBe("línea 1\nlínea 2\ttab");
  });

  it("handles a very long string without a limit of its own and without a stack problem", () => {
    const out = escapeHtml(`<${"a&".repeat(200_000)}>`);
    expect(out.length).toBe(4 + 6 * 200_000 + 4);
    expect(out.startsWith("&lt;a&amp;a&amp;")).toBe(true);
  });

  it("validates the optional fields: 120 characters, no control characters, messages that do not repeat the text", () => {
    const ok = { title: "", responsible: "", reference: "" };
    expect(validateReportFields(ok)).toEqual({});
    expect(validateReportFields({ ...ok, title: "x".repeat(120) })).toEqual({});
    expect(validateReportFields({ ...ok, title: "x".repeat(121) }).title).toBe("Use hasta 120 caracteres (hay 121).");
    expect(validateReportFields({ ...ok, responsible: "a\nb" }).responsible).toContain("sin saltos de línea");
    expect(validateReportFields({ ...ok, reference: "HU\u0001" }).reference).toContain("caracteres de control");
    expect(validateReportFields({ ...ok, reference: "<b>HU-1</b>" })).toEqual({});
    expect(cleanReportField(undefined)).toBe("");
    expect(cleanReportField("  a \n b\u0000 ")).toBe("a b");
  });

  it("reads a JPEG's size from its data URI and refuses what it cannot read", () => {
    expect(jpegSizeOfDataUri(jpegUri(1920, 963))).toEqual({ width: 1920, height: 963 });
    expect(jpegSizeOfDataUri("data:image/jpeg;base64,AAAA")).toBeUndefined();
    expect(jpegSizeOfDataUri("data:image/jpeg;base64,")).toBeUndefined();
    expect(jpegSizeOfDataUri("data:image/jpeg;base64,!!!!")).toBeUndefined();
  });
});
