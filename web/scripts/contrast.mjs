#!/usr/bin/env node
// WCAG 2.x contrast report for the stylesheet tokens. No dependencies.
//
//   node scripts/contrast.mjs          prints the table and exits 1 if a required pair fails
//   node scripts/contrast.mjs --md     prints Markdown tables
//   node scripts/contrast.mjs --write-docs  refreshes the generated tables in docs/design.md
//
// Colours are read from the :root blocks of src/styles.css, so the stylesheet stays the single source of
// truth. The light theme is flat: every surface is opaque, so a backdrop is a short stack of opaque tokens
// (page, panel, row inside a panel, chip on a row). A translucent colour, if one is ever added, is composited
// over the layers below it before it is compared.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const HIGH_CONTRAST_MARKER = "@media (prefers-contrast: more)";

const TEXT = 4.5;
const UI = 3;

/** Returns the token maps for the default theme and for the prefers-contrast: more override. */
export function parseTokens(css) {
  const read = (block) => {
    const map = new Map();
    for (const match of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      map.set(match[1], match[2].trim());
    }
    return map;
  };
  const markerAt = css.indexOf(HIGH_CONTRAST_MARKER);
  const rootBlocks = [...css.matchAll(/:root\s*\{([^}]*)\}/g)];
  const base = rootBlocks.find((block) => markerAt === -1 || block.index < markerAt);
  const more = rootBlocks.find((block) => markerAt !== -1 && block.index > markerAt);
  if (base === undefined) {
    throw new Error("No :root block found");
  }
  const defaults = read(base[1]);
  const overrides = more === undefined ? new Map() : read(more[1]);
  return { defaults, more: new Map([...defaults, ...overrides]) };
}

function parseColor(value, tokens, depth = 0) {
  const text = value.trim();
  const alias = /^var\((--[\w-]+)\)$/.exec(text);
  if (alias) {
    if (depth > 8 || !tokens.has(alias[1])) {
      throw new Error(`Cannot resolve ${text}`);
    }
    return parseColor(tokens.get(alias[1]), tokens, depth + 1);
  }
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text);
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map((d) => d + d).join("") : hex[1];
    return {
      r: parseInt(digits.slice(0, 2), 16),
      g: parseInt(digits.slice(2, 4), 16),
      b: parseInt(digits.slice(4, 6), 16),
      a: 1,
    };
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(text);
  if (rgb) {
    return { r: +rgb[1], g: +rgb[2], b: +rgb[3], a: rgb[4] === undefined ? 1 : +rgb[4] };
  }
  throw new Error(`Unsupported colour: ${value}`);
}

const over = (top, under) => ({
  r: top.r * top.a + under.r * (1 - top.a),
  g: top.g * top.a + under.g * (1 - top.a),
  b: top.b * top.a + under.b * (1 - top.a),
  a: 1,
});

const channel = (value) => {
  const s = value / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

const luminance = ({ r, g, b }) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

export function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const toHex = ({ r, g, b }) =>
  `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

/** A row inside a panel, which is the deepest stack of the interface. */
const ROW = ["--color-surface", "--color-surface-nested"];

/** Backdrops as ordered token layers, bottom first. */
const BACKDROPS = {
  "page": ["--color-bg"],
  // The header is a dark gradient from `topbar-bg` to `topbar-bg-end`; its pills and steps add a translucent layer.
  "header (start)": ["--color-topbar-bg"],
  "header (end)": ["--color-topbar-bg-end"],
  "header pill": ["--color-topbar-bg-end", "--color-topbar-surface"],
  "header pill (hover)": ["--color-topbar-bg-end", "--color-topbar-surface-hover"],
  "header pill (accent)": ["--color-topbar-bg-end", "--color-topbar-accent-bg"],
  "panel": ["--color-surface"],
  "row (panel > row)": ROW,
  "chip (row + neutral)": [...ROW, "--color-neutral-bg"],
  "table head (panel + neutral)": ["--color-surface", "--color-neutral-bg"],
  "dialog": ["--color-surface-solid"],
  "dialog chip": ["--color-surface-solid", "--color-neutral-bg"],
  "field in panel": ["--color-surface", "--color-field-bg"],
  "field in row": [...ROW, "--color-field-bg"],
  "dialog field": ["--color-surface-solid", "--color-field-bg"],
  "disabled button": [...ROW, "--color-disabled-bg"],
  "hovered button": ["--color-surface", "--color-neutral-bg"],
};

const withTint = (name, tint) => [...BACKDROPS[name], tint];

/** Pairs: a label, a foreground token, a backdrop (name or layers), the minimum ratio and the kind. */
function pairs() {
  const list = [];
  const add = (label, fg, backdrop, min, kind = "text") => {
    const named = typeof backdrop === "string";
    list.push({ label, fg, layers: named ? BACKDROPS[backdrop] : backdrop, backdropName: named ? backdrop : null, min, kind });
  };

  for (const name of ["page", "panel", "row (panel > row)", "chip (row + neutral)", "table head (panel + neutral)", "dialog", "dialog chip", "hovered button"]) {
    add("Body text", "--color-text", name, TEXT);
    add("Secondary text", "--color-muted", name, TEXT);
  }
  // The header is dark: its text uses the light `topbar` tokens, never the body text colours.
  for (const name of ["header (start)", "header (end)", "header pill", "header pill (hover)"]) {
    add("Header text (title, active step)", "--color-topbar-text", name, TEXT);
    add("Header secondary text (subtitle, steps)", "--color-topbar-muted", name, TEXT);
  }
  for (const name of ["header (start)", "header (end)", "header pill", "header pill (accent)"]) {
    add("Header accent text (suite label, done step, live run)", "--color-cyan-bright", name, TEXT);
  }
  for (const name of ["field in panel", "field in row", "dialog field"]) {
    add("Text typed in a field", "--color-text", name, TEXT);
    add("Placeholder", "--color-placeholder", name, TEXT);
  }
  add("Disabled button label", "--color-muted", "disabled button", TEXT);
  for (const name of ["page", "panel", "row (panel > row)", "dialog", "chip (row + neutral)", "hovered button"]) {
    add("Link, secondary button label and active tab", "--color-link", name, TEXT);
  }
  add("Active tab on hover", "--color-primary", "hovered button", TEXT);

  const tints = {
    success: "--color-success-bg",
    warning: "--color-warning-bg",
    danger: "--color-danger-bg",
    info: "--color-info-bg",
  };
  for (const kind of ["success", "warning", "danger"]) {
    for (const name of ["panel", "row (panel > row)", "dialog"]) {
      add(`${kind} text on its own tint`, `--color-${kind}`, withTint(name, tints[kind]), TEXT);
      add(`${kind} text without tint`, `--color-${kind}`, name, TEXT);
    }
  }
  for (const kind of Object.keys(tints)) {
    for (const name of ["page", "panel", "row (panel > row)", "dialog"]) {
      add(`Body text on ${kind} notice or flagged row`, "--color-text", withTint(name, tints[kind]), TEXT);
    }
  }
  add("Highlight (mark)", "--color-mark-text", ["--color-mark-bg"], TEXT);
  add("Label on primary button, pressed button and skip link", "--color-primary-text", ["--color-primary"], TEXT);
  add("Label on primary button when hovered", "--color-primary-text", ["--color-primary-hover"], TEXT);

  for (const name of ["page", "panel", "row (panel > row)", "dialog"]) {
    add("Control border (strong)", "--color-border-strong", name, UI, "ui");
  }
  add("Field border against its fill", "--color-border-strong", "field in row", UI, "ui");
  add("Field border against its fill", "--color-border-strong", "dialog field", UI, "ui");
  add("Secondary button border", "--color-primary", "panel", UI, "ui");
  add("Secondary button border", "--color-primary", "row (panel > row)", UI, "ui");
  add("Invalid field border", "--color-danger", "field in row", UI, "ui");
  for (const kind of ["success", "warning", "danger", "info"]) {
    add(`Semantic border or marker: ${kind}`, `--color-${kind}`, "row (panel > row)", UI, "ui");
    add(`Semantic border or marker: ${kind}`, `--color-${kind}`, "dialog", UI, "ui");
  }
  add("Accent (checkbox, spinner, strong change)", "--color-accent", "row (panel > row)", UI, "ui");
  add("Brand mark (orange, decoration with no text)", "--color-orange", "header (start)", UI, "ui");
  add("Emblem icon (white shield on the cyan end of its gradient)", "--color-primary-text", ["--color-cyan"], UI, "ui");
  add("Header pill border", "--color-cyan-bright", "header (end)", UI, "ui");
  add("Focus ring against the page", "--color-focus", "page", UI, "ui");
  add("Focus ring against a panel", "--color-focus", "panel", UI, "ui");
  add("Focus ring against a row", "--color-focus", "row (panel > row)", UI, "ui");
  add("Focus ring against a dialog", "--color-focus", "dialog", UI, "ui");
  add("Focus ring against its halo", "--color-focus", ["--color-focus-halo"], UI, "ui");

  add("Subtle border (decorative)", "--color-border", "row (panel > row)", 1, "decor");
  add("Subtle border (decorative)", "--color-border", "dialog", 1, "decor");
  return list;
}

function resolveBackdrop(layers, tokens) {
  const [first, ...rest] = layers;
  let current = parseColor(`var(${first})`, tokens);
  if (current.a < 1) {
    throw new Error(`${first} must be opaque`);
  }
  for (const layer of rest) {
    current = over(parseColor(`var(${layer})`, tokens), current);
  }
  return current;
}

function rowsFor(tokens) {
  return pairs().map((pair) => {
    const backdrop = resolveBackdrop(pair.layers, tokens);
    const fgRaw = parseColor(`var(${pair.fg})`, tokens);
    const fg = fgRaw.a < 1 ? over(fgRaw, backdrop) : fgRaw;
    const value = ratio(fg, backdrop);
    return {
      label: pair.label,
      fg: pair.fg.replace("--color-", ""),
      fgHex: toHex(fg),
      bg: pair.backdropName ?? pair.layers.map((layer) => layer.replace(/^--(color-)?/, "")).join(" + "),
      bgHex: toHex(backdrop),
      ratio: value,
      min: pair.min,
      kind: pair.kind,
      pass: value >= pair.min,
    };
  });
}

export function buildReport(css) {
  const { defaults, more } = parseTokens(css);
  return { default: rowsFor(defaults), more: rowsFor(more) };
}

export function failures(report) {
  return [...report.default, ...report.more].filter((row) => !row.pass);
}

const kindLabel = { text: "text 4.5", ui: "UI 3", decor: "info" };
const result = (row) => (row.kind === "decor" ? "info" : row.pass ? "pass" : "FAIL");

function toMarkdown(rows) {
  const head = "| Pair | Foreground | Background | Ratio | Needs | Result |\n| --- | --- | --- | ---: | --- | --- |";
  const body = rows.map(
    (row) => `| ${row.label} | \`${row.fg}\` ${row.fgHex} | ${row.bg} ${row.bgHex} | ${row.ratio.toFixed(2)} | ${kindLabel[row.kind]} | ${result(row)} |`,
  );
  return [head, ...body].join("\n");
}

function toText(rows) {
  return rows
    .map(
      (row) =>
        `${row.ratio.toFixed(2).padStart(6)}  ${kindLabel[row.kind].padEnd(8)} ${result(row).padEnd(4)}  ${row.label} | ${row.fg} ${row.fgHex} on ${row.bg} ${row.bgHex}`,
    )
    .join("\n");
}

function tightest(rows) {
  const checked = rows.filter((row) => row.kind !== "decor");
  return checked.reduce((a, b) => (a.ratio / a.min <= b.ratio / b.min ? a : b));
}

/** The Markdown block kept between the contrast markers of docs/design.md. */
export function markdownReport(report) {
  return [
    "### Default theme",
    "",
    toMarkdown(report.default),
    "",
    "### prefers-contrast: more",
    "",
    toMarkdown(report.more),
  ].join("\n");
}

export const DOC_START = "<!-- contrast:start -->";
export const DOC_END = "<!-- contrast:end -->";

/** Replaces the generated block of a design document. Returns null when the markers are missing. */
export function spliceDoc(doc, report) {
  const start = doc.indexOf(DOC_START);
  const end = doc.indexOf(DOC_END);
  if (start === -1 || end === -1 || end < start) {
    return null;
  }
  return `${doc.slice(0, start + DOC_START.length)}\n\n${markdownReport(report)}\n\n${doc.slice(end)}`;
}

if (process.argv[1] !== undefined && process.argv[1].endsWith("contrast.mjs")) {
  const report = buildReport(readFileSync(fileURLToPath(new URL("../src/styles.css", import.meta.url)), "utf8"));
  if (process.argv.includes("--write-docs")) {
    const docPath = fileURLToPath(new URL("../docs/design.md", import.meta.url));
    const next = spliceDoc(readFileSync(docPath, "utf8"), report);
    if (next === null) {
      throw new Error(`Add ${DOC_START} and ${DOC_END} to docs/design.md first`);
    }
    writeFileSync(docPath, next);
    console.log("docs/design.md updated");
  }
  const markdown = process.argv.includes("--md");
  const render = markdown ? toMarkdown : toText;
  console.log(markdown ? "### Default theme\n" : "== Default theme ==");
  console.log(render(report.default));
  console.log(markdown ? "\n### prefers-contrast: more\n" : "\n== prefers-contrast: more ==");
  console.log(render(report.more));
  for (const [name, rows] of [["default", report.default], ["more contrast", report.more]]) {
    const row = tightest(rows);
    console.log(`\nTightest margin (${name}): ${row.ratio.toFixed(2)} needs ${row.min} (${row.label}: ${row.fg} on ${row.bg})`);
  }
  const failed = failures(report);
  console.log(failed.length === 0 ? "All required pairs pass." : `${failed.length} required pair(s) FAIL.`);
  process.exitCode = failed.length === 0 ? 0 : 1;
}
