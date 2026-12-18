import { describe, expect, it } from "vitest";
import { MAX_SNAPSHOT_CHARS } from "../src/contract/index.js";
import { BOT_WALL_NOTICE, MAX_NAME_CHARS, buildObservation, looksLikeBotWall } from "../src/execution/index.js";

const CONTEXT = { url: "https://shop.example.test/", title: "Shop" };

/** The shape Playwright's ariaSnapshot gives: roles, quoted names, [attributes], children indented. */
const small = `
- banner:
  - link "Shop" [ref=e1] [cursor=pointer]:
    - /url: /
  - search:
    - searchbox "Search the store"
    - button "Go"
- navigation "Main":
  - link "Deals" [ref=e4]:
    - /url: /deals
  - button "Menu" [expanded]
- main:
  - heading "Welcome" [level=1]
  - text: Some paragraph that is not interactive
  - checkbox "Gift wrap" [checked]
  - textbox "Coupon": SAVE10
  - link "Add to cart"
  - link "Add to cart"
  - link "Add to cart"
  - img "decorative"
`;

function huge(): string {
  const lines = ["- banner:", '  - link "Shop":', "    - /url: /", "  - search:", '    - searchbox "Search Amazon"', '    - button "Go"', '- navigation "Primary":'];
  for (let index = 0; index < 400; index += 1) lines.push(`  - link "Category number ${index}"`);
  lines.push("- main:", '  - heading "Today\'s deals" [level=2]');
  for (let index = 0; index < 3000; index += 1) lines.push(`  - link "Product ${index} ${"long name ".repeat(12)}"`, '  - button "Add to cart"');
  lines.push("- contentinfo:", '  - link "Conditions of use"');
  return lines.join("\n");
}

describe("buildObservation (X-43)", () => {
  it("starts with the address and the title, then lists what the model can act on", () => {
    const text = buildObservation(small, CONTEXT);
    expect(text.startsWith("URL: https://shop.example.test/\nTITLE: Shop\n")).toBe(true);
    expect(text).toContain('SEARCH:\n- searchbox "Search the store"\n- button "Go"');
    expect(text).toContain('NAVIGATION:\n- button "Menu" [expanded]\n- link "Shop"');
    expect(text).toContain('- link "Deals"');
    expect(text).toContain('- button "Menu" [expanded]');
    expect(text).toContain('HEADINGS:\n- heading "Welcome"');
    expect(text).toContain('- checkbox "Gift wrap" [checked]');
    expect(text).toContain('- textbox "Coupon" = "SAVE10"');
  });

  it("leaves out references, urls, plain text and images, and collapses duplicates with their count", () => {
    const text = buildObservation(small, CONTEXT);
    expect(text).not.toContain("[ref=");
    expect(text).not.toContain("/url");
    expect(text).not.toContain("paragraph");
    expect(text).not.toContain("decorative");
    expect(text).toContain('- link "Add to cart" (x3)');
    expect(text.match(/Add to cart/g)).toHaveLength(1);
  });

  it("puts a dialog first, because it blocks the page", () => {
    const withDialog = `${small}\n- dialog "Choose your location":\n  - heading "Location"\n  - button "Descartar"\n  - link "Change address"`;
    const text = buildObservation(withDialog, CONTEXT);
    expect(text.indexOf("DIALOG")).toBeLessThan(text.indexOf("SEARCH:"));
    expect(text).toMatch(/DIALOG[^\n]*\n- button "Descartar"\n- link "Change address"/);
    // What is in the dialog is not repeated as page content.
    expect(text.match(/Descartar/g)).toHaveLength(1);
  });

  it("keeps the search box and the primary navigation, within 7000 characters, on a page with thousands of elements", () => {
    const raw = huge();
    expect(raw.length).toBeGreaterThan(200_000);
    const text = buildObservation(raw, { url: "https://www.amazon.test/", title: "Amazon" });
    expect(text.length).toBeLessThanOrEqual(MAX_SNAPSHOT_CHARS);
    expect(text).toContain('searchbox "Search Amazon"');
    expect(text).toContain('link "Category number 0"');
    expect(text).toContain("NAVIGATION:");
    expect(text).toContain('heading "Today\'s deals"');
    expect(text).toContain('CONTENT:');
    expect(text).toContain('button "Add to cart" (x3000)');
    expect(text).toMatch(/\(\d+ more not shown\)/);
  });

  it("cuts names to 80 characters with the mark, so the model copies a prefix the driver can match", () => {
    const name = "A".repeat(200);
    const text = buildObservation(`- main:\n  - link "${name}"`, CONTEXT);
    const cut = /- link "(A+…)"/.exec(text)![1]!;
    expect(cut).toBe(`${"A".repeat(MAX_NAME_CHARS)}…`);
  });

  it("never cuts inside an escape", () => {
    const name = `${"B".repeat(MAX_NAME_CHARS - 1)}\\"tail`;
    const text = buildObservation(`- main:\n  - link "${name}"`, CONTEXT);
    expect(text).not.toMatch(/\\…/);
  });

  it("skips elements with no name (the model could not target them) and survives an empty or odd snapshot", () => {
    expect(buildObservation('- main:\n  - button\n  - link ""', CONTEXT)).not.toContain("button");
    expect(buildObservation("", CONTEXT)).toBe("URL: https://shop.example.test/\nTITLE: Shop");
    expect(() => buildObservation("garbage \u0000 \n- - - \n  -", CONTEXT)).not.toThrow();
  });

  it("flags a robot or CAPTCHA wall with a notice, and not a page that merely sells robots", () => {
    const wall = '- main:\n  - heading "Enter the characters you see below"\n  - textbox "Type characters"\n  - button "Continue shopping"';
    expect(buildObservation(wall, CONTEXT)).toContain(BOT_WALL_NOTICE);
    expect(buildObservation('- main:\n  - heading "Robot vacuum cleaners"\n  - link "Robot arm kit"', CONTEXT)).not.toContain(BOT_WALL_NOTICE);
    expect(looksLikeBotWall("", "Just a moment...")).toBe(true);
    expect(looksLikeBotWall('- text: Sorry, we just need to make sure you\'re not a robot', "")).toBe(true);
    expect(looksLikeBotWall("- heading \"Verifica que eres humano\"", "")).toBe(true);
    expect(looksLikeBotWall("- heading \"Welcome\"", "Home")).toBe(false);
  });

  it("keeps the search box when a department list with dozens of options comes before it, and ignores the shortcut menu", () => {
    const options = Array.from({ length: 35 }, (_, index) => `      - option "Department ${index}"`).join("\n");
    const raw = [
      '- navigation "Shortcuts menu":',
      '  - link "main content"',
      '  - link "Search, option, forward slash"',
      "- banner:",
      "  - search:",
      '    - combobox "Search in":',
      options,
      '    - searchbox "Search Amazon"',
      '    - button "Go"',
      '- navigation "Main":',
      '  - link "Today\'s Deals"',
    ].join("\n");
    const text = buildObservation(raw, CONTEXT);
    expect(text).toContain('SEARCH:\n- searchbox "Search Amazon"\n- button "Go"\n- combobox "Search in"');
    expect(text).toContain("(32 more options not shown)");
    expect(text).not.toContain("forward slash");
    expect(text).toContain('link "Today\'s Deals"');
  });

  it("is deterministic", () => {
    expect(buildObservation(huge(), CONTEXT)).toBe(buildObservation(huge(), CONTEXT));
  });
});
