import { MAX_CLICKABLES, MAX_CLICKABLE_CHARS, type Clickable } from "@hackaton/qa-agent";

/**
 * What the adapter reads from the page to help the agent persist (X-67, X-68): the visible elements that have no role
 * but a short text or alt text, whether a dialog or overlay covers the page, the controls that could close it and a
 * point on its backdrop.
 *
 * `PAGE_SCAN_SCRIPT` is OUR fixed text, run with `page.evaluate`: nothing the model wrote ever becomes part of it
 * (X-28). Matching a model's target against what it found happens here, in Node, on plain data.
 */

export interface ScanPoint {
  readonly x: number;
  readonly y: number;
}

export interface ScanClickable extends ScanPoint {
  readonly text: string;
  readonly kind: string;
}

export interface ScanControl extends ScanPoint {
  /** `control`: a close control inside a dialog or overlay. `class`: an element whose class or id says close/dismiss. */
  readonly how: "control" | "class";
}

export interface PageScan {
  readonly overlay: boolean;
  readonly clickables: readonly ScanClickable[];
  readonly controls: readonly ScanControl[];
  readonly backdrop: ScanPoint | undefined;
}

const MAX_SCANNED_CLICKABLES = 200;
const MAX_SCANNED_CONTROLS = 8;

/**
 * Runs inside the page. Only elements that are visible, inside the viewport and not covered by something else (the
 * point at their centre hits them) are reported, so while a pop-up is open the page behind it is not offered. A
 * control or element whose text, label, id or class mentions a purchase, a payment, a deletion or an account is never
 * offered as something to close (the deny-list of X-48).
 */
export const PAGE_SCAN_SCRIPT = `(() => {
  const MAX_CLICKABLES = ${MAX_SCANNED_CLICKABLES};
  const MAX_CONTROLS = ${MAX_SCANNED_CONTROLS};
  const MAX_TEXT = ${MAX_CLICKABLE_CHARS};
  const view = { width: window.innerWidth, height: window.innerHeight };
  const RISKY = /pay|pago|pagar|buy|compra|order|pedido|purchase|delete|elimin|borrar|account|cuenta|confirm|checkout|submit|enviar|send/i;
  const CLOSE_WORD = /^(x|\\u00d7|\\u2715|\\u2716|\\u2573|close|cerrar|dismiss|descartar|no thanks|no gracias|later|luego|ahora no|not now)$/i;
  const SEMANTIC_ROLES = ['button', 'link', 'checkbox', 'menuitem', 'tab', 'radio', 'switch', 'option', 'textbox', 'combobox', 'searchbox'];
  const SEMANTIC_TAGS = ['BUTTON', 'SELECT', 'TEXTAREA', 'INPUT', 'SUMMARY', 'OPTION'];
  const collapse = value => (value || '').replace(/\\s+/g, ' ').trim();
  const look = element => {
    const rect = element.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return null;
    if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= view.height || rect.left >= view.width) return null;
    const style = getComputedStyle(element);
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return null;
    return { rect, style };
  };
  const centre = rect => ({
    x: Math.round(Math.min(Math.max(rect.left + rect.width / 2, 1), view.width - 1)),
    y: Math.round(Math.min(Math.max(rect.top + rect.height / 2, 1), view.height - 1)),
  });
  const reachable = (element, point) => {
    const hit = document.elementFromPoint(point.x, point.y);
    return hit !== null && (hit === element || element.contains(hit) || hit.contains(element));
  };
  const labelOf = element => collapse(element.innerText) || collapse(element.getAttribute('aria-label')) || collapse(element.getAttribute('title')) || collapse(element.getAttribute('alt'));
  const risky = element => RISKY.test([labelOf(element), element.id, typeof element.className === 'string' ? element.className : ''].join(' '));

  const roots = [];
  for (const child of Array.from(document.body.children)) {
    roots.push(child);
    for (const grandchild of Array.from(child.children)) roots.push(grandchild);
    if (roots.length > 400) break;
  }
  const dialogs = Array.from(document.querySelectorAll('[aria-modal="true"], dialog[open], [role="dialog"], [role="alertdialog"]')).filter(element => look(element) !== null);
  const layers = [];
  let backdrop = null;
  let backdropArea = 0;
  for (const element of roots) {
    const seen = look(element);
    if (seen === null || seen.style.position !== 'fixed') continue;
    const zIndex = parseInt(seen.style.zIndex, 10);
    if (!(zIndex >= 100)) continue;
    layers.push({ element, zIndex });
    const area = (seen.rect.width * seen.rect.height) / (view.width * view.height);
    if (area >= 0.3 && area > backdropArea) {
      backdrop = element;
      backdropArea = area;
    }
  }
  const overlay = dialogs.length > 0 || backdrop !== null;
  const scopes = dialogs.map(element => ({ element, zIndex: Number.MAX_SAFE_INTEGER })).concat(layers).sort((a, b) => b.zIndex - a.zIndex).map(item => item.element);

  const controls = [];
  const addControl = (element, how) => {
    if (controls.length >= MAX_CONTROLS || risky(element)) return;
    const seen = look(element);
    if (seen === null) return;
    const point = centre(seen.rect);
    if (!reachable(element, point) || controls.some(item => item.x === point.x && item.y === point.y)) return;
    controls.push({ how, x: point.x, y: point.y });
  };
  for (const scope of scopes) {
    for (const element of Array.from(scope.querySelectorAll('*')).slice(0, 300)) {
      if (CLOSE_WORD.test(labelOf(element))) addControl(element, 'control');
    }
  }
  for (const element of Array.from(document.querySelectorAll('[class*="close" i], [id*="close" i], [class*="dismiss" i], [id*="dismiss" i]')).slice(0, 40)) {
    const seen = look(element);
    if (seen !== null && seen.rect.width <= 120 && seen.rect.height <= 120) addControl(element, 'class');
  }

  let backdropPoint = null;
  if (backdrop !== null) {
    const rect = backdrop.getBoundingClientRect();
    const inset = 12;
    const points = [
      { x: rect.left + inset, y: rect.top + inset }, { x: rect.right - inset, y: rect.top + inset },
      { x: rect.left + inset, y: rect.bottom - inset }, { x: rect.right - inset, y: rect.bottom - inset },
    ].map(point => ({ x: Math.round(Math.min(Math.max(point.x, 1), view.width - 1)), y: Math.round(Math.min(Math.max(point.y, 1), view.height - 1)) }));
    backdropPoint = points.find(point => document.elementFromPoint(point.x, point.y) === backdrop) || null;
  }

  const clickables = [];
  const seenTexts = new Set();
  const consider = element => {
    if (clickables.length >= MAX_CLICKABLES) return;
    const tag = element.tagName;
    if (SEMANTIC_TAGS.includes(tag) || (tag === 'A' && element.hasAttribute('href'))) return;
    if (SEMANTIC_ROLES.includes((element.getAttribute('role') || '').toLowerCase())) return;
    const text = labelOf(element);
    if (text === '' || text.length > MAX_TEXT) return;
    const seen = look(element);
    if (seen === null) return;
    const point = centre(seen.rect);
    if (!reachable(element, point)) return;
    const kind = tag === 'A' ? 'link' : tag.toLowerCase();
    const key = kind + '|' + text;
    if (seenTexts.has(key)) return;
    seenTexts.add(key);
    clickables.push({ text, kind, x: point.x, y: point.y });
  };
  for (const element of Array.from(document.querySelectorAll('a:not([href]), [onclick], [tabindex]:not([tabindex="-1"]), [class*="close" i], [class*="btn" i], [class*="button" i], img[alt]')).slice(0, 600)) consider(element);
  for (const element of Array.from(document.querySelectorAll('div, span, i, li')).slice(0, 1500)) {
    if (clickables.length >= MAX_CLICKABLES) break;
    if (element.children.length > 2 || collapse(element.innerText).length > MAX_TEXT) continue;
    if (getComputedStyle(element).cursor === 'pointer') consider(element);
  }
  return { overlay, clickables, controls, backdrop: backdropPoint };
})()`;

const isPoint = (value: unknown): value is ScanPoint =>
  typeof value === "object" && value !== null && Number.isFinite((value as ScanPoint).x) && Number.isFinite((value as ScanPoint).y);

/** Narrows whatever the page returned to plain data, or undefined: a page can answer anything. */
export function parseScan(value: unknown): PageScan | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const clickables = Array.isArray(raw.clickables)
    ? raw.clickables
        .filter((item): item is ScanClickable => isPoint(item) && typeof (item as ScanClickable).text === "string" && typeof (item as ScanClickable).kind === "string")
        .slice(0, MAX_SCANNED_CLICKABLES)
    : [];
  const controls = Array.isArray(raw.controls)
    ? raw.controls.filter((item): item is ScanControl => isPoint(item) && ((item as ScanControl).how === "control" || (item as ScanControl).how === "class")).slice(0, MAX_SCANNED_CONTROLS)
    : [];
  return { overlay: raw.overlay === true, clickables, controls, backdrop: isPoint(raw.backdrop) ? { x: raw.backdrop.x, y: raw.backdrop.y } : undefined };
}

/** The glyphs that all mean "close" on a pop-up: a symbol-only control may be written with any of them (X-68). */
const CLOSE_GLYPHS = new Set(["x", "\u00d7", "\u2715", "\u2716", "\u2573", "\u2613"]);
const CLOSE_WORDS = /^(close|cerrar|dismiss|descartar|no thanks|no gracias|later|luego|ahora no|not now)$/;

/** Trimmed, NFKC-normalized, lower-cased text, with every close glyph reduced to one: "×", "✕" and "x" are the same. */
export function normalizeSymbol(text: string): string {
  const normalized = text.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
  return CLOSE_GLYPHS.has(normalized) ? "x" : normalized;
}

const isCloseLike = (text: string): boolean => {
  const normalized = normalizeSymbol(text);
  return normalized === "x" || CLOSE_WORDS.test(normalized);
};

/** The clickables the model reads: close-like ones first (a pop-up's "×" must not be cut by the cap), at most 30. */
export function clickablesForObservation(clickables: readonly ScanClickable[]): Clickable[] {
  const close = clickables.filter((item) => isCloseLike(item.text));
  const others = clickables.filter((item) => !isCloseLike(item.text));
  return [...close, ...others].slice(0, MAX_CLICKABLES).map(({ text, kind }) => ({ text: text.slice(0, MAX_CLICKABLE_CHARS), kind }));
}

/** The clickable a `{text}` target means: exact text first, then the normalized one. `index` chooses among several. */
export function findClickableByText(clickables: readonly ScanClickable[], text: string, index = 0): ScanClickable | undefined {
  const exact = clickables.filter((item) => item.text === text);
  if (exact.length > 0) return exact[index];
  const wanted = normalizeSymbol(text);
  if (wanted === "") return undefined;
  return clickables.filter((item) => normalizeSymbol(item.text) === wanted)[index];
}
