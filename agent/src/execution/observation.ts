import { MAX_SNAPSHOT_CHARS, TRUNCATION_MARK } from "../contract/index.js";

/**
 * The observation the model reads (X-43): a Playwright aria snapshot turned into a short, ordered list. A real page
 * can have thousands of elements; the model needs the ones it can act on, so interactive elements come first, the
 * landmarks and headings give context, and the page's search box and primary navigation are always kept.
 * Pure: no browser. The server's driver calls it with `page.locator("body").ariaSnapshot()`.
 */

export interface Clickable {
  /** Visible text or alt text, short (the driver cuts it to 60 characters). */
  text: string;
  /** What it is, in a word: `link`, `image`, `div`... Shown in parentheses. */
  kind: string;
}

export interface ObservationContext {
  url: string;
  title: string;
  /**
   * Visible elements with no role but a short text or alt text (a "×" made of a div, an image inside a link, an element
   * with a click handler), collected by the driver (X-68). The model clicks them with a `text` target.
   */
  clickables?: readonly Clickable[];
  /** The driver saw a modal dialog or an overlay covering the page (X-68). */
  overlay?: boolean;
}

export const MAX_NAME_CHARS = 80;
export const MAX_CLICKABLES = 30;
export const MAX_CLICKABLE_CHARS = 60;
export const BOT_WALL_NOTICE =
  "NOTICE: this page looks like a robot or CAPTCHA check. Do not stop: ignore the check, close it, wait, or reach the content another way (search box, navigation or a goto) and keep working on the case.";
export const SITE_ERROR_NOTICE =
  "NOTICE: this page looks like a site error (access denied, service unavailable, not found...). If it is not the page you need, answer cannot_continue.";
export const OVERLAY_NOTICE =
  "NOTICE: a dialog or overlay seems to cover the page. Close it first: click its close control by name or by text (see CLICKABLE), press Escape, or use dismiss_overlay.";

/** The roles the agent can click or type into: the names of these elements are targets, so they are never masked. */
export const INTERACTIVE_ROLES: ReadonlySet<string> = new Set([
  "link",
  "button",
  "textbox",
  "searchbox",
  "combobox",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "checkbox",
  "radio",
  "option",
  "switch",
  "slider",
  "spinbutton",
]);
const VALUE_ROLES: ReadonlySet<string> = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);
const DIALOG_ROLES: ReadonlySet<string> = new Set(["dialog", "alertdialog"]);
const NAV_ROLES: ReadonlySet<string> = new Set(["navigation", "banner"]);
const KEPT_STATES: ReadonlySet<string> = new Set(["checked", "disabled", "expanded", "selected", "pressed", "required", "invalid"]);
const SEARCH_NAME = /search|buscar|busca|recherche|suche|cerca/i;

/** Output size per part, in characters. Content takes everything the others leave, so the total never exceeds the limit. */
const CAPS = { dialog: 1500, clickable: 1000, search: 700, navigation: 2000, headings: 900 } as const;
const MAX_VALUE_CHARS = 40;
const MAX_RAW_SCANNED = 300_000;
const MAX_LINES = 20_000;

// `- role "name" [attr] [attr]: value`. Names keep the escapes Playwright writes (\" for a quote).
const LINE = /^(\s*)- ([A-Za-z]+)(?: "((?:[^"\\]|\\.)*)")?((?: \[[^\]]*\])*)(:)?(?: (.*))?$/;

const BOT_PHRASES = [
  "captcha",
  "not a robot",
  "verify you are human",
  "verify you re human",
  "unusual traffic",
  "automated access",
  "enter the characters you see",
  "type the characters you see",
  "robot check",
  "are you a robot",
  "are you human",
  "make sure you re not a robot",
  "press hold",
  "no eres un robot",
  "verifica que eres",
  "comprueba que eres humano",
  "trafico inusual",
  "acceso automatizado",
];
const BOT_TITLES = ["just a moment", "access denied", "attention required", "acceso denegado", "robot check"];

function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Plain phrase detection: a robot or CAPTCHA wall in the title or the text of the page. It is a hint, not a verdict. */
export function looksLikeBotWall(rawSnapshot: string, title: string): boolean {
  const haystack = ` ${normalize(rawSnapshot.slice(0, MAX_RAW_SCANNED))} `;
  const heading = ` ${normalize(title)} `;
  return BOT_PHRASES.some((phrase) => haystack.includes(` ${phrase} `)) || BOT_TITLES.some((phrase) => heading.includes(` ${phrase} `));
}

const SITE_ERROR_PHRASES = [
  "access denied",
  "service unavailable",
  "bad gateway",
  "gateway timeout",
  "internal server error",
  "this site can t be reached",
  "this page isn t working",
  "404 not found",
  "error 404",
  "403 forbidden",
  "error 403",
  "error 500",
  "acceso denegado",
  "servicio no disponible",
  "pagina no encontrada",
];
/** A page this short (normalized, in characters) is an error page itself, not a big page that mentions an error. */
const SHORT_PAGE_CHARS = 1500;

/**
 * Plain phrase detection of a site error page (X-69). The phrase counts only where an error page shows it: in the
 * title or in a heading (the main content), or anywhere on a SHORT page. A long page that merely mentions "error 404"
 * in an article or a menu is not flagged. It is a hint for the model and for the runner's give-up policy, not a verdict.
 */
export function looksLikeSiteError(rawSnapshot: string, title: string): boolean {
  const raw = rawSnapshot.slice(0, MAX_RAW_SCANNED);
  const has = (haystack: string) => SITE_ERROR_PHRASES.some((phrase) => haystack.includes(` ${phrase} `));
  if (has(` ${normalize(title)} `)) return true;
  const headings = [...raw.matchAll(/^\s*- heading "((?:[^"\\]|\\.)*)"/gm)].map((match) => normalize(match[1] ?? ""));
  if (headings.some((heading) => has(` ${heading} `))) return true;
  const body = normalize(raw);
  return body.length <= SHORT_PAGE_CHARS && has(` ${body} `);
}

/** Cuts a name to 80 characters with the truncation mark, never inside an escape sequence. */
function clipName(name: string): string {
  if (name.length <= MAX_NAME_CHARS) return name;
  let cut = name.slice(0, MAX_NAME_CHARS);
  // An odd number of trailing backslashes would leave a half escape.
  const trailing = /\\+$/.exec(cut)?.[0].length ?? 0;
  if (trailing % 2 === 1) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}${TRUNCATION_MARK}`;
}

function clipValue(value: string): string {
  return value.length <= MAX_VALUE_CHARS ? value : `${value.slice(0, MAX_VALUE_CHARS)}${TRUNCATION_MARK}`;
}

function statesOf(raw: string): string {
  const states = [...raw.matchAll(/\[([a-z-]+)(?:=([^\]]*))?\]/g)]
    .filter((match) => KEPT_STATES.has(match[1] ?? ""))
    .map((match) => (match[2] === undefined || match[2] === "true" ? `[${match[1]}]` : `[${match[1]}=${match[2]}]`));
  return states.length === 0 ? "" : ` ${states.join(" ")}`;
}

type Section = "dialog" | "search" | "navigation" | "content" | "ignored";

interface Item {
  role: string;
  name: string;
  /** Role, name, states and value: what a line shows, without the count. */
  text: string;
  section: Section;
  count: number;
}

interface Container {
  indent: number;
  role: string;
  name: string;
}

/** Keyboard-shortcut and skip-link menus (Amazon has one) are noise for the model: they are never shown. */
const SHORTCUT_MENU = /shortcut|skip to|atajo|saltar/i;
const MAX_OPTIONS_PER_SECTION = 3;

function sectionOf(role: string, name: string, containers: readonly Container[]): Section {
  if (containers.some((container) => NAV_ROLES.has(container.role) && SHORTCUT_MENU.test(container.name))) return "ignored";
  if (containers.some((container) => DIALOG_ROLES.has(container.role))) return "dialog";
  const inSearch = containers.some((container) => container.role === "search" || (container.role === "form" && SEARCH_NAME.test(container.name)));
  if (inSearch || role === "searchbox" || ((role === "textbox" || role === "combobox") && SEARCH_NAME.test(name))) return "search";
  if (containers.some((container) => NAV_ROLES.has(container.role))) return "navigation";
  return "content";
}

/** Inside a section the typing fields come first, then buttons: a search box must never be pushed out by a long list. */
const ROLE_PRIORITY: Readonly<Record<string, number>> = { searchbox: 0, textbox: 0, button: 1, combobox: 2, link: 3 };
const priorityOf = (item: Item): number => ROLE_PRIORITY[item.role] ?? 4;

const lineOf = (item: Item): string => `- ${item.text}${item.count > 1 ? ` (x${item.count})` : ""}`;

/**
 * The lines of one section: dialogs and the search keep their typing fields and buttons first; the options of a list
 * are shown only a few at a time, because a department menu can have dozens and hides everything else.
 */
function sectionLines(items: readonly Item[], section: Section): string[] {
  const ordered = items.filter((item) => item.section === section);
  if (section !== "content") ordered.sort((left, right) => priorityOf(left) - priorityOf(right));
  const lines: string[] = [];
  let options = 0;
  let hidden = 0;
  for (const item of ordered) {
    if (item.role === "option") {
      options += 1;
      if (options > MAX_OPTIONS_PER_SECTION) {
        hidden += 1;
        continue;
      }
    }
    lines.push(lineOf(item));
  }
  if (hidden > 0) lines.push(`- (${hidden} more options not shown)`);
  return lines;
}

/** Lines that fit in `cap` characters (a newline counts), and how many were left out. */
function fit(lines: readonly string[], cap: number): { kept: string[]; left: number } {
  const kept: string[] = [];
  let used = 0;
  for (const line of lines) {
    if (used + line.length + 1 > cap) break;
    kept.push(line);
    used += line.length + 1;
  }
  return { kept, left: lines.length - kept.length };
}

const CLOSE_WORDS = new Set(["x", "close", "cerrar", "dismiss", "descartar", "no thanks", "no gracias", "later", "ahora no", "not now"]);

/**
 * The clickable lines: role-less elements the driver found with a visible text or alt text (X-68). Close-like ones
 * come first (a pop-up's "×" must not be pushed out by a long list), duplicates and elements the aria snapshot already
 * lists by name are dropped, and the list is capped (30 elements, 60 characters each).
 */
function clickableLines(clickables: readonly Clickable[], listed: ReadonlySet<string>): string[] {
  const seen = new Set<string>();
  const entries: { line: string; closeLike: boolean }[] = [];
  for (const clickable of clickables) {
    const text = clickable.text.replace(/\s+/g, " ").trim();
    if (text === "") continue;
    const clipped = text.length > MAX_CLICKABLE_CHARS ? `${text.slice(0, MAX_CLICKABLE_CHARS).trimEnd()}${TRUNCATION_MARK}` : text;
    const key = normalize(clipped) === "" ? clipped : normalize(clipped);
    if (seen.has(key) || listed.has(key)) continue;
    seen.add(key);
    const kind = clickable.kind.replace(/[^\w-]/g, "").slice(0, 20);
    const closeLike = CLOSE_WORDS.has(normalize(clipped)) || /^[×✕✖xX]$/u.test(clipped);
    entries.push({ line: `- text ${JSON.stringify(clipped)}${kind === "" ? "" : ` (${kind})`}`, closeLike });
    if (entries.length >= MAX_CLICKABLES) break;
  }
  return [...entries.filter((entry) => entry.closeLike), ...entries.filter((entry) => !entry.closeLike)].map((entry) => entry.line);
}

/**
 * Builds the text the model sees for one page: the URL and title, a notice when the page looks like a robot wall,
 * a site error or has a dialog on top, then the dialogs that block the page, the role-less clickable elements, the
 * search box, the navigation, the headings and the rest of the interactive elements. Names are cut to 80 characters
 * (a cut name ends with "…" and matches by prefix), duplicates collapse into one line with their count (the model
 * picks one with `index`), and the result never exceeds 7,000 characters.
 */
export function buildObservation(rawAriaSnapshot: string, context: ObservationContext): string {
  const items = new Map<string, Item>();
  const headings = new Map<string, number>();
  const containers: Container[] = [];

  const lines = rawAriaSnapshot.split("\n", MAX_LINES);
  for (const line of lines) {
    const match = LINE.exec(line);
    if (match === null) continue;
    const indent = (match[1] ?? "").length;
    const role = (match[2] ?? "").toLowerCase();
    const rawName = match[3] ?? "";
    while (containers.length > 0 && (containers.at(-1)?.indent ?? 0) >= indent) containers.pop();

    const isContainer = match[5] !== undefined && match[6] === undefined;
    if (isContainer || DIALOG_ROLES.has(role) || NAV_ROLES.has(role) || role === "search" || role === "form") {
      containers.push({ indent, role, name: rawName });
    }

    if (role === "heading") {
      if (rawName !== "") {
        const key = clipName(rawName);
        headings.set(key, (headings.get(key) ?? 0) + 1);
      }
      continue;
    }
    if (!INTERACTIVE_ROLES.has(role) || rawName === "") continue;

    const name = clipName(rawName);
    const key = `${role}|${name}`;
    const known = items.get(key);
    if (known !== undefined) {
      known.count += 1;
      continue;
    }
    const value = VALUE_ROLES.has(role) && match[6] !== undefined && match[6] !== "" ? ` = ${JSON.stringify(clipValue(match[6]))}` : "";
    items.set(key, {
      role,
      name,
      text: `${role} "${name}"${statesOf(match[4] ?? "")}${value}`,
      section: sectionOf(role, rawName, containers),
      count: 1,
    });
  }

  const all = [...items.values()];
  const bySection = (section: Section) => sectionLines(all, section);
  const botWall = looksLikeBotWall(rawAriaSnapshot, context.title);
  const siteError = !botWall && looksLikeSiteError(rawAriaSnapshot, context.title);
  const overlay = context.overlay === true || all.some((item) => item.section === "dialog");
  const listedNames = new Set(all.map((item) => normalize(item.name)));

  const oneLine = (value: string) => value.replace(/\s+/g, " ").trim().slice(0, 300);
  const header = [
    `URL: ${oneLine(context.url)}`,
    `TITLE: ${oneLine(context.title)}`,
    ...(botWall ? [BOT_WALL_NOTICE] : []),
    ...(siteError ? [SITE_ERROR_NOTICE] : []),
    ...(overlay ? [OVERLAY_NOTICE] : []),
  ].join("\n");
  const sections: string[] = [header];
  let used = header.length;
  const add = (title: string, lines: readonly string[], cap: number): number => {
    if (lines.length === 0) return 0;
    const { kept, left } = fit(lines, cap);
    if (kept.length === 0) return 0;
    const block = [title, ...kept, ...(left > 0 ? [`- (${left} more not shown)`] : [])].join("\n");
    sections.push(block);
    used += block.length + 1;
    return left;
  };

  add("DIALOG (blocks the page until it is closed):", bySection("dialog"), CAPS.dialog);
  add("CLICKABLE (no role: click it with a text target):", clickableLines(context.clickables ?? [], listedNames), CAPS.clickable);
  add("SEARCH:", bySection("search"), CAPS.search);
  add("NAVIGATION:", bySection("navigation"), CAPS.navigation);
  add("HEADINGS:", [...headings.keys()].map((name) => `- heading "${name}"`), CAPS.headings);
  const contentCap = MAX_SNAPSHOT_CHARS - used - "CONTENT:".length - 40;
  if (contentCap > 0) add("CONTENT:", bySection("content"), contentCap);

  // Belt and braces: the limit is a contract, whatever the sections add up to.
  return sections.join("\n").slice(0, MAX_SNAPSHOT_CHARS);
}
