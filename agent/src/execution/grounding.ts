import { targetMatcher, type CheckStep, type TestCase } from "../contract/index.js";

/**
 * Grounding of the checks the model proposes (the "catálogo de productos" bug).
 *
 * A written expected result is INTENT: "Se muestra el catálogo de productos" says what should be true, not which
 * words the page shows (the page may be in another language). So a literal check may only use text that is real:
 *
 *  (i)  quoted verbatim in the case: between "double quotes", “curly quotes”, «guillemets» or `backticks`, in the
 *       title, the steps, the expected result, the preconditions or the test data (an exact message, a heading, a path);
 *  (ii) visible right now: an exact, case-insensitive piece of a name, heading, value or title that the observation
 *       lists, or of its address.
 *
 * A check that is neither is never run against the page (waiting 10 s for words nobody wrote on it): the expected
 * result is verified by interpretation instead (`verifyExpectation`), which can only be accepted with evidence that
 * is a real piece of the page.
 */

/** Case-insensitive, single-spaced, with curly quotes and apostrophes straightened: the comparison form. */
export function fold(value: string): string {
  return value
    .normalize("NFC")
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

const QUOTED = /"([^"\n]{1,300})"|\u201c([^\u201d\n]{1,300})\u201d|\u00ab([^\u00bb\n]{1,300})\u00bb|`([^`\n]{1,300})`/g;

/** The pieces of one text written between quotation marks, exactly as written (not folded), without repeats. */
export function quotedRaw(value: string): string[] {
  const found = new Set<string>();
  for (const match of value.matchAll(QUOTED)) {
    const piece = (match[1] ?? match[2] ?? match[3] ?? match[4] ?? "").trim();
    if (piece !== "") found.add(piece);
  }
  return [...found];
}

/** The pieces of the case written between quotation marks, folded. They are the person's exact words. */
export function quotedLiterals(testCase: TestCase): string[] {
  const sources = [testCase.title, ...testCase.preconditions, ...testCase.testData, ...testCase.steps, testCase.expectedResult ?? ""];
  return [...new Set(sources.flatMap((source) => quotedRaw(source).map(fold)))];
}

/** The words a check looks for: the text of an `expect_text`, the target of an `expect_visible`, the path of an `expect_url`. */
export function checkMainText(check: CheckStep): string {
  if (check.action === "expect_url") return urlPart(check.url);
  return check.action === "expect_text" ? check.text : targetMatcher(check.target).text;
}

/** The whole text of the case, folded: where a path or an address written without quotes is looked for. */
function caseTextFolded(testCase: TestCase): string {
  return fold([testCase.title, ...testCase.preconditions, ...testCase.testData, ...testCase.steps, testCase.expectedResult ?? ""].join(" \n "));
}

const unescape = (value: string): string => value.replace(/\\(.)/g, "$1");

/**
 * The texts the page really shows, taken from an observation: the name of every listed element, heading and
 * clickable, the value of a field, the title and the address. Section labels and notices are not page text.
 */
export function observedTexts(observation: string): { texts: string[]; url: string } {
  const texts: string[] = [];
  let url = "";
  for (const line of observation.split("\n")) {
    const header = /^(URL|TITLE): ?(.*)$/.exec(line);
    if (header !== null) {
      if (header[1] === "URL") url = header[2] ?? "";
      else if ((header[2] ?? "").trim() !== "") texts.push(fold(header[2] ?? ""));
      continue;
    }
    if (!/^\s*- /.test(line)) continue;
    for (const match of line.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
      const piece = fold(unescape(match[1] ?? ""));
      if (piece !== "") texts.push(piece);
    }
  }
  return { texts, url };
}

/** The path (and query) an `expect_url` names, as the page would show it. */
function urlPart(url: string): string {
  try {
    const parsed = new URL(url, "https://placeholder.invalid");
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}

export type CheckGrounding = {
  /** The check can be run against the page: its words are quoted in the case or visible now. */
  grounded: boolean;
  /** The words are the person's own (quoted in the case): a check that does not hold is a real failure. */
  quoted: boolean;
  /** Why it is not grounded, in English, for the model and the report. */
  reason?: string;
};

/**
 * Where the words of a check come from. For `expect_text` the text decides and the target must also be real (an
 * element that is not on the page cannot hold a text). A path of `expect_url` of "/" says nothing and is grounded
 * only when the page is at "/".
 */
export function groundCheck(check: CheckStep, testCase: TestCase, observation: string): CheckGrounding {
  const literals = quotedLiterals(testCase);
  const caseText = caseTextFolded(testCase);
  const seen = observedTexts(observation);
  const inLiterals = (piece: string): boolean => piece !== "" && literals.some((literal) => literal.includes(piece));
  const inPage = (piece: string): boolean => piece !== "" && seen.texts.some((text) => text.includes(piece));

  if (check.action === "expect_url") {
    const path = fold(urlPart(check.url));
    if (path === "" || path === "/") {
      const onRoot = urlPart(seen.url) === "/" || urlPart(seen.url) === "";
      return onRoot ? { grounded: true, quoted: false } : { grounded: false, quoted: false, reason: "The address \"/\" is not a check of the case." };
    }
    const quoted = inLiterals(path) || caseText.includes(path);
    const visible = fold(urlPart(seen.url)).includes(path) || fold(seen.url).includes(path);
    return quoted || visible
      ? { grounded: true, quoted }
      : { grounded: false, quoted: false, reason: `The address ${check.url} is not written in the case and is not the address of the page.` };
  }

  const target = fold(targetMatcher(check.target).text);
  const main = check.action === "expect_text" ? fold(check.text) : target;
  const mainQuoted = inLiterals(main);
  const mainVisible = inPage(main);
  const targetOk = check.action === "expect_visible" || inLiterals(target) || inPage(target);
  if (!(mainQuoted || mainVisible)) {
    return { grounded: false, quoted: false, reason: `The text "${main}" is not quoted in the case and is not shown on the page.` };
  }
  if (!targetOk) {
    return { grounded: false, quoted: false, reason: `The element "${target}" is not quoted in the case and is not listed on the page.` };
  }
  return { grounded: true, quoted: mainQuoted };
}

/**
 * True when `evidence` is a real piece of the page: of a name, heading, value or title the observation lists, or of its
 * address. Case-insensitive. A quote copied as a whole observation line (`heading "Products"`) counts by its name. Section
 * labels and notices of the observation are not page text and never count.
 */
export function isEvidenceOnPage(evidence: string, observation: string): boolean {
  const asLine = /^\s*(?:- )?[A-Za-z]+ "((?:[^"\\]|\\.)*)"(?: \[[^\]]*\])*\s*$/.exec(evidence);
  const wanted = fold(unescape(asLine?.[1] ?? evidence.replace(/^\s*(?:URL|TITLE):\s*/i, "")));
  if (wanted === "") return false;
  const { texts, url } = observedTexts(observation);
  return fold(url).includes(wanted) || texts.some((text) => text.includes(wanted));
}

/** The plain text a page shows, as a section the expectation check reads beside the observation. */
export const PAGE_TEXT_HEADER = "PAGE TEXT (what the page shows as plain text, not a control):";
const MAX_PAGE_TEXT_LINES_CHARS = 1500;

/**
 * The observation with the visible text of the page appended as a section, within `maxChars`. The pieces are quoted like
 * the names of the other lines, so they count as page text for grounding and as evidence.
 */
export function withPageText(text: string, pageText: string | undefined, maxChars: number): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  let used = 0;
  for (const raw of (pageText ?? "").split("\n")) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (line === "" || line.length > 200 || seen.has(line)) continue;
    seen.add(line);
    const quoted = `- "${line.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    if (used + quoted.length + 1 > MAX_PAGE_TEXT_LINES_CHARS) break;
    lines.push(quoted);
    used += quoted.length + 1;
  }
  if (lines.length === 0) return text.slice(0, maxChars);
  const section = [PAGE_TEXT_HEADER, ...lines].join("\n");
  return `${text.slice(0, Math.max(0, maxChars - section.length - 1))}\n${section}`;
}

/** What the page shows, in one line for a failure message: its address, its title, its first headings and first visible text. */
export function describePage(observation: string): string {
  const parts: string[] = [];
  const headings: string[] = [];
  const texts: string[] = [];
  let inPageText = false;
  for (const line of observation.split("\n")) {
    const header = /^(URL|TITLE): ?(.*)$/.exec(line);
    if (header !== null) {
      const value = (header[2] ?? "").trim();
      if (value !== "") parts.push(header[1] === "URL" ? `URL ${value}` : `title "${value}"`);
      continue;
    }
    if (line === PAGE_TEXT_HEADER) {
      inPageText = true;
      continue;
    }
    if (inPageText) {
      const piece = /^- "((?:[^"\\]|\\.)*)"$/.exec(line);
      if (piece !== null && texts.length < 3) texts.push(`"${unescape(piece[1] ?? "")}"`);
      continue;
    }
    const heading = /^\s*- heading "((?:[^"\\]|\\.)*)"/.exec(line);
    if (heading !== null && headings.length < 3) headings.push(`"${unescape(heading[1] ?? "")}"`);
  }
  if (headings.length > 0) parts.push(`headings ${headings.join(", ")}`);
  if (texts.length > 0) parts.push(`text ${texts.join(", ")}`);
  return parts.length === 0 ? "nothing it could read" : parts.join("; ");
}
