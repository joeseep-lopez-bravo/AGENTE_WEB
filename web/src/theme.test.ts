import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildReport, failures, parseTokens, spliceDoc } from "../scripts/contrast.mjs";

// Tests run from the package root (npm test / vitest).
const SRC = join(process.cwd(), "src");
const rawCss = readFileSync(join(SRC, "styles.css"), "utf8");
const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, "");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const COLOR_LITERAL = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/;
const withoutTokenBlocks = css.replace(/:root\s*\{[^}]*\}/g, "");

describe("theme tokens", () => {
  it("defines every custom property the stylesheet uses", () => {
    const defined = new Set(parseTokens(css).defaults.keys());
    const used = [...css.matchAll(/var\((--[\w-]+)/g)].map((match) => match[1] ?? "");
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((name) => !defined.has(name))).toEqual([]);
  });

  it("keeps colour literals inside the :root token blocks", () => {
    const offenders = withoutTokenBlocks.split("\n").filter((line) => COLOR_LITERAL.test(line));
    expect(offenders).toEqual([]);
  });

  it("uses no colour literals or inline styles in the components", () => {
    const sources = walk(SRC).filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file));
    const offenders = sources.filter((file) => {
      const text = readFileSync(file, "utf8");
      return COLOR_LITERAL.test(text) || /\bstyle=\{/.test(text);
    });
    expect(offenders).toEqual([]);
  });

  it("keeps the contrast table in docs/design.md in sync with the tokens", () => {
    const doc = readFileSync(join(process.cwd(), "docs", "design.md"), "utf8");
    expect(spliceDoc(doc, buildReport(rawCss))).toBe(doc);
  });

  it("meets WCAG contrast for every foreground/background pair, also with prefers-contrast: more", () => {
    const report = buildReport(rawCss);
    expect(report.default.length).toBeGreaterThan(40);
    expect(failures(report).map((row) => `${row.label}: ${row.fg} on ${row.bg} = ${row.ratio.toFixed(2)}`)).toEqual([]);
  });
});
