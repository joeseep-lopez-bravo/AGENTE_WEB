import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Tests run from the package root (npm test / vitest).
const SRC = join(process.cwd(), "src");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const sourceFiles = walk(SRC).filter(
  (file) => /\.(ts|tsx)$/.test(file) && !/\.test\.(ts|tsx)$/.test(file) && !file.includes(`${join("src", "test")}`),
);

const rel = (file: string) => relative(SRC, file);

function importsOf(file: string): string[] {
  const text = readFileSync(file, "utf8");
  return [...text.matchAll(/(?:from|import)\s+["']([^"']+)["']/g)].map((match) => match[1] ?? "");
}

const inLayer = (layer: string) =>
  sourceFiles.filter((file) => rel(file).startsWith(join("features", "review", layer) + "/"));

describe("architecture", () => {
  it("finds the layers it is supposed to check", () => {
    expect(inLayer("domain").length).toBeGreaterThan(0);
    expect(inLayer("application").length).toBeGreaterThan(0);
  });

  it.each(["domain", "application"])("%s imports no React, adapters, UI or fixtures", (layer) => {
    for (const file of inLayer(layer)) {
      for (const specifier of importsOf(file)) {
        expect(specifier, `${rel(file)} imports ${specifier}`).not.toMatch(
          /^react($|\/|-dom)|adapters|\/ui(\/|$)|fixtures/,
        );
      }
    }
  });

  it("domain does not depend on the application layer", () => {
    for (const file of inLayer("domain")) {
      for (const specifier of importsOf(file)) {
        expect(specifier, `${rel(file)} imports ${specifier}`).not.toMatch(/application/);
      }
    }
  });

  it("adapters only reach the application through its ports", () => {
    for (const file of inLayer("adapters")) {
      for (const specifier of importsOf(file)) {
        if (specifier.includes("application")) {
          expect(specifier, `${rel(file)} imports ${specifier}`).toMatch(/application\/ports$/);
        }
      }
    }
  });

  it("no source file renders HTML from a string", () => {
    const forbidden = new RegExp(["dangerously", "SetInnerHTML"].join(""));
    const innerHtml = new RegExp(["inner", "HTML\\s*="].join(""));
    for (const file of sourceFiles) {
      const text = readFileSync(file, "utf8");
      expect(text, rel(file)).not.toMatch(forbidden);
      expect(text, rel(file)).not.toMatch(innerHtml);
    }
  });

  it("no source file persists content in the browser (W-23)", () => {
    const storage = /localStorage|sessionStorage|document\.cookie|indexedDB/;
    for (const file of sourceFiles) {
      expect(readFileSync(file, "utf8"), rel(file)).not.toMatch(storage);
    }
  });
  it("the UI layer reaches the feature only through its barrel and never calls the network", () => {
    const uiFiles = inLayer("ui");
    expect(uiFiles.length).toBeGreaterThan(0);
    for (const file of uiFiles) {
      for (const specifier of importsOf(file)) {
        expect(specifier, `${rel(file)} imports ${specifier}`).not.toMatch(
          /\/(domain|application|adapters)(\/|$)|fixtures/,
        );
      }
      expect(readFileSync(file, "utf8"), rel(file)).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket/);
    }
  });
});
