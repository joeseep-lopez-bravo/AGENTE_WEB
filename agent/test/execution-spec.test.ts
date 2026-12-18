import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ExecutionStepSchema, type ExecutionStep, type TraceEntry } from "../src/contract/index.js";
import { exportPlaywrightSpec, type TracedCase } from "../src/execution/index.js";

const BASE = "https://app.example.test/";

type Row = Pick<TraceEntry, "status" | "step" | "reason">;
const row = (status: Row["status"], step: unknown, reason = "Sigo hacia el objetivo."): Row => ({ status, step: ExecutionStepSchema.parse(step), reason });

const goto = (url: string): ExecutionStep => ({ action: "goto", advances: 1, url });

const tracedCase = (trace: Row[], id = "TC-001", title = "Open the product"): TracedCase => ({ caseId: id, title, trace });

/** The parts of @playwright/test the generated file uses, so tsc can check the file without the package. */
const PLAYWRIGHT_STUB = `
declare module "@playwright/test" {
  export interface Locator { click(options?: { timeout?: number }): Promise<void>; fill(value: string): Promise<void>; selectOption(option: { label: string }): Promise<void>; nth(index: number): Locator; first(): Locator; or(other: Locator): Locator; isVisible(): Promise<boolean> }
  export interface Page {
    goto(url: string): Promise<unknown>;
    keyboard: { press(key: string): Promise<void> };
    mouse: { wheel(deltaX: number, deltaY: number): Promise<void> };
    viewportSize(): { width: number; height: number } | null;
    getByRole(role: string, options: { name: string; exact?: boolean }): Locator;
    getByLabel(text: string, options?: { exact?: boolean }): Locator;
    getByText(text: string, options?: { exact?: boolean }): Locator;
  }
  export function expect(subject: unknown): { toBeVisible(): Promise<void>; toContainText(text: string): Promise<void>; toHaveURL(url: string): Promise<void> };
  export function test(name: string, body: (fixtures: { page: Page }) => Promise<void>): void;
  export namespace test { function fixme(name: string, body: () => Promise<void>): void }
}
`;

/** The TypeScript errors of `source`, or an empty string when it compiles. TypeScript 7 has no compiler API: tsc runs as a program. */
function typeErrors(source: string): string {
  const dir = mkdtempSync(join(tmpdir(), "agent-spec-"));
  try {
    writeFileSync(join(dir, "spec.ts"), source);
    writeFileSync(join(dir, "stub.d.ts"), PLAYWRIGHT_STUB);
    execFileSync(
      join(process.cwd(), "node_modules", ".bin", "tsc"),
      ["--noEmit", "--ignoreConfig", "--strict", "--skipLibCheck", "--target", "es2022", "--module", "esnext", "--moduleResolution", "bundler", "--types", "node", join(dir, "spec.ts"), join(dir, "stub.d.ts")],
      { cwd: process.cwd(), encoding: "utf8", stdio: "pipe" },
    );
    return "";
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string };
    return `${failure.stdout ?? ""}${failure.stderr ?? ""}` || "tsc failed";
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const ONE_CHECK = { action: "expect_text", advances: 2, target: { role: "heading", name: "Wireless Headphones" }, text: "Wireless Headphones" };

describe("exportPlaywrightSpec from the trace (X-06, X-45, AC-X23)", () => {
  it("the checker itself rejects broken syntax", () => {
    expect(typeErrors("const = ;")).not.toBe("");
  });

  it("writes only what worked plus the checks that ran, with the case step and the agent's reason as a comment", () => {
    const spec = exportPlaywrightSpec(
      [
        tracedCase([
          row("ok", { action: "click", advances: "obstacle", target: { role: "button", name: "Dismiss" } }, "Cierro el aviso."),
          row("ok", { action: "fill", advances: 1, target: { role: "searchbox", name: "Search" }, value: "headphones" }, "Escribo la búsqueda."),
          row("failed", { action: "click", advances: 1, target: { text: "Not there" } }, "Pruebo algo que no existe."),
          row("ok", { action: "press", advances: 1, key: "Enter" }),
          row("refused", { action: "expect_visible", advances: 2, target: { text: "Free shipping" } }),
          row("refused", { action: "click", advances: 2, target: { role: "button", name: "Buy now" } }),
          row("ok", { action: "click", advances: 2, target: { role: "link", name: "Wireless Headphones", index: 1 } }),
          row("ok", ONE_CHECK),
        ]),
      ],
      { baseUrl: BASE },
    );
    expect(typeErrors(spec)).toBe("");
    expect(spec).toContain("// Obstacle (a dialog or banner that blocked the page): Cierro el aviso.");
    expect(spec).toContain('await page.getByRole("button", { name: "Dismiss", exact: true }).click();');
    expect(spec).toContain("// Case step 1: Escribo la búsqueda.");
    expect(spec).toContain('await page.getByRole("searchbox", { name: "Search", exact: true }).fill("headphones");');
    expect(spec).toContain('await page.keyboard.press("Enter");');
    expect(spec).toContain("// Case step 2: Sigo hacia el objetivo.");
    expect(spec).toContain('await page.getByRole("link", { name: "Wireless Headphones", exact: true }).nth(1).click();');
    expect(spec).toContain('await expect(page.getByRole("heading", { name: "Wireless Headphones", exact: true }).first()).toContainText("Wireless Headphones");');
    for (const left of ["Not there", "Free shipping", "Buy now"]) expect(spec).not.toContain(left);
    expect(spec.match(/test\(/g)).toHaveLength(1);
  });

  it("keeps a check that did not hold, so replaying the case shows the defect", () => {
    const spec = exportPlaywrightSpec([tracedCase([row("ok", goto("/cart")), row("failed", ONE_CHECK)])], { baseUrl: BASE });
    expect(spec).toContain("toContainText");
    expect(typeErrors(spec)).toBe("");
  });

  it("matches a name cut by the observation by prefix, and an exact one exactly", () => {
    const spec = exportPlaywrightSpec(
      [tracedCase([row("ok", { action: "click", advances: 1, target: { role: "link", name: "A very long product name…" } }), row("ok", { action: "expect_visible", advances: 2, target: { text: "Done…", index: 0 } })])],
      { baseUrl: BASE },
    );
    expect(spec).toContain('page.getByRole("link", { name: "A very long product name" }).click()');
    expect(spec).toContain('page.getByText("Done", {}).nth(0)');
    expect(typeErrors(spec)).toBe("");
  });

  it("reads placeholders from the environment and never writes a value", () => {
    const spec = exportPlaywrightSpec(
      [tracedCase([row("ok", { action: "fill", advances: 1, target: { label: "Username" }, value: "{{username}}" }), row("ok", ONE_CHECK)])],
      { baseUrl: BASE },
    );
    expect(spec).toContain('requireTestData("TEST_DATA_USERNAME")');
    expect(spec).not.toContain("{{");
    expect(typeErrors(spec)).toBe("");
  });

  it("is deterministic", () => {
    const cases = [tracedCase([row("ok", goto("/a")), row("ok", ONE_CHECK)])];
    expect(exportPlaywrightSpec(cases, { baseUrl: BASE })).toBe(exportPlaywrightSpec(cases, { baseUrl: BASE }));
  });

  it("escapes quotes, backticks, template markers, backslashes, newlines and line separators", () => {
    const nasty = 'He said "hi" `x` ${1+1} \\ end\u2028next\u2029line';
    const spec = exportPlaywrightSpec(
      [
        tracedCase(
          [
            row("ok", { action: "fill", advances: 1, target: { label: nasty }, value: nasty }, `reason ${nasty}\nsecond line`),
            row("ok", { action: "expect_text", advances: 1, target: { text: nasty }, text: nasty }),
          ],
          "TC-001",
          `title ${nasty}`,
        ),
      ],
      { baseUrl: BASE },
    );
    expect(typeErrors(spec)).toBe("");
    expect(spec).not.toMatch(/[\u2028\u2029]/);
  });

  it("marks a case as fixme when nothing can be replayed: no accepted check, or a step that leaves the site", () => {
    const spec = exportPlaywrightSpec(
      [
        tracedCase([row("ok", goto("/a")), row("refused", ONE_CHECK)], "TC-001"),
        tracedCase([row("ok", goto("https://evil.example/x")), row("ok", ONE_CHECK)], "TC-002"),
        tracedCase([row("ok", goto("/a")), row("ok", ONE_CHECK)], "TC-003"),
      ],
      { baseUrl: BASE },
    );
    expect(spec).toContain('test.fixme("TC-001 - Open the product"');
    expect(spec).toContain("no accepted check");
    expect(spec).toContain('test.fixme("TC-002 - Open the product"');
    expect(spec).toContain("another origin");
    expect(spec).toContain('test("TC-003 - Open the product"');
    expect(typeErrors(spec)).toBe("");
  });

  it("writes dismiss_overlay as a best-effort helper and scroll as a mouse wheel, and the file still compiles (X-67, X-71)", () => {
    const spec = exportPlaywrightSpec(
      [
        tracedCase([
          row("ok", { action: "dismiss_overlay", advances: "obstacle" }, "Cierro la ventana emergente."),
          row("ok", { action: "scroll", advances: 1, direction: "down" }),
          row("ok", { action: "scroll", advances: "obstacle", direction: "up" }),
          row("ok", ONE_CHECK),
        ]),
      ],
      { baseUrl: BASE },
    );
    expect(spec).toContain('import { test, expect, type Page } from "@playwright/test";');
    expect(spec).toContain("async function dismissOverlay(page: Page): Promise<void> {");
    expect(spec).toContain('await page.keyboard.press("Escape");');
    expect(spec).toContain("// Obstacle (a dialog or banner that blocked the page): Cierro la ventana emergente.");
    expect(spec).toContain("await dismissOverlay(page);");
    expect(spec).toContain("await page.mouse.wheel(0, (page.viewportSize()?.height ?? 800));");
    expect(spec).toContain("await page.mouse.wheel(0, -(page.viewportSize()?.height ?? 800));");
    expect(typeErrors(spec)).toBe("");
    // Nothing from the model is in the helper: its words are fixed.
    expect(spec.match(/async function dismissOverlay/g)).toHaveLength(1);
  });

  it("does not add the helper, nor change the import, when no case dismissed anything", () => {
    const spec = exportPlaywrightSpec([tracedCase([row("ok", goto("/a")), row("ok", ONE_CHECK)])], { baseUrl: BASE });
    expect(spec).toContain('import { test, expect } from "@playwright/test";');
    expect(spec).not.toContain("dismissOverlay");
  });

  it("refuses a base URL that is not http(s)", () => {
    expect(() => exportPlaywrightSpec([], { baseUrl: "ftp://x" })).toThrow();
  });
});
