import { TestCaseSchema, type TestCase } from "@contract";
import { DECISION_LABEL, PRIORITY_LABEL, RISK_LABEL, TECHNIQUE_LABEL, TEST_TYPE_LABEL } from "./labels";
import { EXECUTION_TEST_DATA_HEADING } from "./executionTestData";
import { parseScenarioLines } from "./gherkinCases";

/**
 * Reads the Markdown the tool itself exports (`buildMarkdownExport`, "Casos de prueba" section) back into test cases
 * (qa-agent-web-execution X-58 to X-61). Pure and tolerant, and the file is untrusted: it is read line by line with no
 * backtracking pattern, it is never rendered as HTML, and nothing it says is echoed in a message. A block that cannot
 * be read is only counted.
 *
 * What the exporter writes, and what is undone here:
 * - `### TC-001: title`, then `- Label: value` lines and nested `  - item` / `  1. step` lines.
 * - Inline text is escaped with a backslash before `\ ` * _ { } [ ] ( ) < > | ~ & # !`, before a leading `+ = -`, and
 *   after a leading number (`1\.`). Line breaks inside a field were collapsed to one space when it was exported.
 */

/** More blocks than this are not read (they are counted as unreadable). The JSON path allows 1000 cases. */
export const MAX_MARKDOWN_BLOCKS = 200;
const MAX_LIST_ITEMS = 100;
/** A line or a field longer than this cannot be a case of ours: the block is unreadable. */
const MAX_LINE_LENGTH = 20_000;
const MAX_FIELD_LENGTH = 2000;
const MAX_SOURCE_REFS = 20;
/** A fenced Gherkin block longer than this is not ours: the block is unreadable. */
const MAX_GHERKIN_LINES = 200;

const NEUTRAL_RATIONALE = "Caso leído de un archivo Markdown exportado por el Agente QA.";
const NO_EXPECTED_RESULT_NOTE = "El archivo no indica el resultado esperado de este caso.";
const NONE_MARK = "(ninguno)";
const UNKNOWN_MARK = "**desconocido**";

export type MarkdownDecision = "approved" | "pending" | "rejected" | "none";

export interface MarkdownCaseEntry {
  /** What the file says about the review: `none` when the block has no "Estado de la revisión" line (X-59). */
  readonly decision: MarkdownDecision;
  readonly testCase: TestCase;
}

export interface MarkdownParse {
  /** The title of the story, when the file has the export's first heading. */
  readonly title: string | null;
  /** The model the file says produced the cases (`- Modelo:` in the header), when it does. */
  readonly model: string | null;
  /** Blocks whose heading starts with `### TC-`. */
  readonly blocks: number;
  /** The readable cases that are approved or have no status. */
  readonly entries: readonly MarkdownCaseEntry[];
  /** Blocks marked pending or rejected: they are not read further. */
  readonly ignored: number;
  /** Blocks that could not be read (no id or title, no steps, over a limit, or not valid for the contract). */
  readonly unreadable: number;
  /**
   * The lines of the "Datos de prueba de la ejecución" section (X-85), as they were written and NOT validated: the
   * caller validates them with the editor's rules. At most `MAX_MARKDOWN_TEST_DATA_LINES` are kept.
   */
  readonly testData: readonly { readonly name: string; readonly value: string }[];
  /** Lines of that section past the limit, or too long to be an entry: only counted. */
  readonly testDataOverflow: number;
}

/** A section of more lines than this is not ours: the rest is counted, not read. */
export const MAX_MARKDOWN_TEST_DATA_LINES = 200;

/** Undoes the escaping of a test-data value exactly: no trimming, because the exporter did not trim it either. */
const unescapeExact = (value: string): string => value.replace(ESCAPED, "$1");

const ESCAPED = /\\([\\`*_{}[\]()<>|~&#!+=.\-)])/g;

/** Undoes the exporter's escaping. A single pass of a one-character class: it runs in linear time. */
const unescapeMarkdown = (value: string): string => value.replace(ESCAPED, "$1").trim();

const isDigit = (char: string | undefined): boolean => char !== undefined && char >= "0" && char <= "9";

/** `  1. text` -> `text`; `  - text` -> `text`; anything else is not an item. */
function itemOf(line: string): string | null {
  const trimmed = line.trimStart();
  if (trimmed.startsWith("- ")) {
    return trimmed.slice(2);
  }
  let digits = 0;
  while (digits < 7 && isDigit(trimmed[digits])) {
    digits += 1;
  }
  return digits > 0 && trimmed[digits] === "." && trimmed[digits + 1] === " " ? trimmed.slice(digits + 2) : null;
}

type ListKey = "preconditions" | "testData" | "steps" | "missingInformation" | "assumptions";

const LIST_LABELS: Readonly<Record<string, ListKey>> = {
  precondiciones: "preconditions",
  "datos de prueba": "testData",
  pasos: "steps",
  "información faltante": "missingInformation",
  "supuestos de los que depende": "assumptions",
};

interface RawBlock {
  id: string;
  title: string;
  decision: MarkdownDecision;
  sources: string;
  technique: string;
  type: string;
  priority: string;
  /** `- Elemento de cobertura:` and `- Riesgo:` of the two-stage design (K-11). Empty when the file has no such line. */
  coverageItem: string;
  risk: string;
  provisional: boolean;
  dependsOn: string;
  expected: string | null;
  lists: Record<ListKey, string[]>;
  /** The lines of the fenced `gherkin` block, as written. Empty when the case has none. */
  gherkinLines: string[];
  /** A limit was hit while reading the block. */
  broken: boolean;
}

const newBlock = (id: string, title: string): RawBlock => ({
  id,
  title,
  decision: "none",
  sources: "",
  technique: "",
  type: "",
  priority: "",
  coverageItem: "",
  risk: "",
  provisional: false,
  dependsOn: "",
  expected: null,
  lists: { preconditions: [], testData: [], steps: [], missingInformation: [], assumptions: [] },
  gherkinLines: [],
  broken: false,
});

function decisionOf(value: string): MarkdownDecision {
  const clean = unescapeMarkdown(value).replace(/\*/g, "").trim().toLowerCase();
  const entries = Object.entries(DECISION_LABEL) as [Exclude<MarkdownDecision, "none">, string][];
  return entries.find(([, label]) => label.toLowerCase() === clean)?.[0] ?? "none";
}

/** Finds which label of a record the text starts with, and what follows it. Labels are short and fixed. */
function matchLabel<T extends string>(value: string, labels: Readonly<Record<T, string>>): { key: T; rest: string } | null {
  const clean = unescapeMarkdown(value);
  const lower = clean.toLowerCase();
  let best: { key: T; rest: string; length: number } | null = null;
  for (const key of Object.keys(labels) as T[]) {
    const label = labels[key].toLowerCase();
    if (lower.startsWith(label) && (best === null || label.length > best.length)) {
      best = { key, rest: clean.slice(label.length), length: label.length };
    }
  }
  return best === null ? null : { key: best.key, rest: best.rest };
}

function applyLabelLine(block: RawBlock, line: string): ListKey | null {
  const rest = line.slice(2);
  const colon = rest.indexOf(":");
  if (colon === -1) {
    return null;
  }
  let label = rest.slice(0, colon).trim().toLowerCase();
  if (label.startsWith("**") && label.endsWith("**")) {
    label = label.slice(2, -2).trim();
  }
  const value = rest.slice(colon + 1).trim();
  switch (label) {
    case "estado de la revisión":
      block.decision = decisionOf(value);
      return null;
    case "provisional":
      block.provisional = true;
      return null;
    case "depende de":
      block.dependsOn = value;
      return null;
    case "fuentes":
      block.sources = value;
      return null;
    case "técnica":
      block.technique = value;
      return null;
    case "tipo":
      block.type = value;
      return null;
    case "prioridad":
      block.priority = value;
      return null;
    case "elemento de cobertura":
      block.coverageItem = value;
      return null;
    case "riesgo":
      block.risk = value;
      return null;
    case "resultado esperado":
      block.expected = value;
      return null;
    default:
      return LIST_LABELS[label] ?? null;
  }
}

function addItem(block: RawBlock, key: ListKey, raw: string): void {
  const item = unescapeMarkdown(raw);
  if (item === "" || item === NONE_MARK) {
    return;
  }
  const list = block.lists[key];
  if (list.length >= MAX_LIST_ITEMS) {
    block.broken = true;
    return;
  }
  list.push(item);
}

function sourceRefsOf(value: string): TestCase["sourceRefs"] {
  const refs: TestCase["sourceRefs"] = [];
  for (const token of unescapeMarkdown(value).split(",")) {
    if (refs.length >= MAX_SOURCE_REFS) {
      break;
    }
    const name = token.trim();
    const lower = name.toLowerCase();
    if (lower === "historia" || lower === "story") {
      refs.push({ kind: "story" });
    } else if (lower === "contexto" || lower === "context") {
      refs.push({ kind: "context" });
    } else if (lower === "criterio de aceptación") {
      refs.push({ kind: "acceptance_criterion" });
    } else if (/^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(name)) {
      refs.push({ kind: "acceptance_criterion", id: name });
    }
  }
  return refs.length > 0 ? refs : [{ kind: "story" }];
}

const reverseLookup = <T extends string>(labels: Readonly<Record<T, string>>, value: string): T | null => {
  const lower = unescapeMarkdown(value).toLowerCase();
  const found = (Object.keys(labels) as T[]).find((key) => labels[key].toLowerCase() === lower || key === lower);
  return found ?? null;
};

/** Turns what was read into a case the contract accepts, or null when it cannot be one. */
function toTestCase(block: RawBlock): TestCase | null {
  const { lists } = block;
  const tooLong = [block.id, block.title, ...Object.values(lists).flat()].some((item) => item.length > MAX_FIELD_LENGTH);
  if (block.broken || tooLong || block.title === "" || lists.steps.length === 0) {
    return null;
  }
  const technique = matchLabel(block.technique, TECHNIQUE_LABEL);
  const rationale = technique === null ? unescapeMarkdown(block.technique) : technique.rest.replace(/^[.\s]+/, "");
  const expectedRaw = block.expected?.trim() ?? "";
  const unknownExpected = block.expected === null || expectedRaw === "" || expectedRaw === UNKNOWN_MARK;
  const expectedResult = unknownExpected ? null : unescapeMarkdown(expectedRaw);
  const missingInformation = expectedResult === null && lists.missingInformation.length === 0 ? [NO_EXPECTED_RESULT_NOTE] : lists.missingInformation;
  const dependsOn = block.provisional
    ? unescapeMarkdown(block.dependsOn)
        .split(",")
        .map((id) => id.trim())
        .filter((id) => /^[QFA]-\d{3,}$/.test(id))
    : [];
  // An unreadable or unknown value is ignored, never a reason to lose the case: the contract fields are optional.
  const coverageItemId = /^CI-\d{3,}$/.test(unescapeMarkdown(block.coverageItem)) ? unescapeMarkdown(block.coverageItem) : null;
  const riskLevel = reverseLookup(RISK_LABEL, block.risk);
  const gherkin = block.gherkinLines.length === 0 ? null : parseScenarioLines(block.gherkinLines);
  const candidate = {
    id: block.id,
    title: block.title,
    sourceRefs: sourceRefsOf(block.sources),
    technique: technique?.key ?? "exploratory",
    techniqueRationale: rationale.length > 0 && rationale.length <= MAX_FIELD_LENGTH ? rationale : NEUTRAL_RATIONALE,
    type: reverseLookup(TEST_TYPE_LABEL, block.type) ?? "positive",
    priority: reverseLookup(PRIORITY_LABEL, block.priority) ?? "medium",
    preconditions: lists.preconditions,
    testData: lists.testData,
    steps: lists.steps,
    expectedResult,
    missingInformation,
    assumptionIds: lists.assumptions.map((item) => item.split(":")[0]?.trim() ?? "").filter((id) => /^A-\d{3,}$/.test(id)),
    reviewStatus: "proposed",
    ...(dependsOn.length > 0 ? { provisional: true, dependsOn } : {}),
    ...(coverageItemId === null ? {} : { coverageItemId }),
    ...(riskLevel === null ? {} : { riskLevel }),
    ...(gherkin === null ? {} : { gherkin }),
  };
  const parsed = TestCaseSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

const TITLE_PREFIX = "# Revisión de historia:";
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** Reads every `### TC-NNN: title` block of an exported Markdown file. Never throws. */
export function parseMarkdownCases(text: string): MarkdownParse {
  const lines = text.replace(CONTROL_CHARACTERS, " ").split(/\r\n|\r|\n/);
  let title: string | null = null;
  let model: string | null = null;
  /** The first `##` heading ends the header block of the export, where the title and the model are. */
  let pastHeader = false;
  let blocks = 0;
  let ignored = 0;
  let unreadable = 0;
  const entries: MarkdownCaseEntry[] = [];
  const seen = new Set<string>();

  let current: RawBlock | null = null;
  let list: ListKey | null = null;
  /** Past the cap: the block is only counted, its lines are skipped. */
  let skipping = false;
  /** The closing line of the Gherkin fence we are inside, or `null` outside one. */
  let fence: string | null = null;
  /** Inside the "Datos de prueba de la ejecución" section: its `- name: value` lines are read until the next heading. */
  let inData = false;
  const testData: { name: string; value: string }[] = [];
  let testDataOverflow = 0;

  const close = () => {
    if (current === null) {
      return;
    }
    const block = current;
    current = null;
    list = null;
    if (block.decision === "pending" || block.decision === "rejected") {
      ignored += 1;
      return;
    }
    const testCase = toTestCase(block);
    if (testCase === null || seen.has(testCase.id)) {
      unreadable += 1;
      return;
    }
    seen.add(testCase.id);
    entries.push({ decision: block.decision, testCase });
  };

  for (const line of lines) {
    if (line.startsWith("#")) {
      if (line.startsWith("### TC-")) {
        close();
        blocks += 1;
        skipping = blocks > MAX_MARKDOWN_BLOCKS;
        if (skipping) {
          unreadable += 1;
          continue;
        }
        const colon = line.indexOf(":");
        const id = colon === -1 ? "" : line.slice(4, colon).trim();
        const heading = colon === -1 ? "" : line.slice(colon + 1);
        const valid = id.length <= 20 && /^TC-\d{3,}$/.test(id) && heading.length <= MAX_LINE_LENGTH;
        current = newBlock(valid ? id : "", valid ? unescapeMarkdown(heading) : "");
        continue;
      }
      if (line.startsWith("# ") || line.startsWith("## ") || line.startsWith("### ")) {
        close();
        skipping = false;
        // Any heading ends the section of test data; only its own heading starts it (and it ends the case block above).
        inData = line.trimEnd() === `## ${EXECUTION_TEST_DATA_HEADING}`;
        if (line.startsWith("## ")) {
          pastHeader = true;
        }
        if (title === null && line.startsWith(TITLE_PREFIX) && line.length <= MAX_LINE_LENGTH) {
          title = unescapeMarkdown(line.slice(TITLE_PREFIX.length)) || null;
        }
        continue;
      }
    }
    if (inData) {
      if (line.startsWith("- ")) {
        if (testData.length >= MAX_MARKDOWN_TEST_DATA_LINES || line.length > MAX_LINE_LENGTH) {
          testDataOverflow += 1;
        } else {
          const rest = line.slice(2);
          const colon = rest.indexOf(": ");
          // A line with no ": " has no value: it is kept with an empty one so that it is counted as invalid.
          const nameEnd = colon === -1 ? (rest.endsWith(":") ? rest.length - 1 : rest.length) : colon;
          testData.push({ name: unescapeMarkdown(rest.slice(0, nameEnd)), value: colon === -1 ? "" : unescapeExact(rest.slice(colon + 2)) });
        }
      }
      continue;
    }
    if (current === null || skipping) {
      if (!pastHeader && model === null && line.startsWith("- Modelo: ") && line.length <= 400) {
        model = unescapeMarkdown(line.slice("- Modelo: ".length)) || null;
      }
      continue;
    }
    if (line.length > MAX_LINE_LENGTH) {
      current.broken = true;
      continue;
    }
    // The fenced Gherkin block of the case (G-10): its lines are read apart, whatever they look like.
    if (fence !== null) {
      if (line.trim() === fence) {
        fence = null;
      } else if (current.gherkinLines.length < MAX_GHERKIN_LINES) {
        current.gherkinLines.push(line);
      } else {
        current.broken = true;
      }
      continue;
    }
    if (/^\s*(`{3,4})gherkin\s*$/.test(line)) {
      fence = /`{3,4}/.exec(line)![0];
      list = null;
      continue;
    }
    if (line.startsWith("- ")) {
      list = applyLabelLine(current, line);
    } else if (list !== null && (line.startsWith(" ") || line.startsWith("\t"))) {
      const item = itemOf(line);
      if (item !== null) {
        addItem(current, list, item);
      }
    }
  }
  close();
  return {
    title: title !== null && title.length <= MAX_FIELD_LENGTH ? title : null,
    model: model !== null && model.length <= 200 ? model : null,
    blocks,
    entries,
    ignored,
    unreadable,
    testData,
    testDataOverflow,
  };
}
