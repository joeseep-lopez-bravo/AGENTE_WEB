import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ExecutionStep } from "@hackaton/qa-agent";
import { createUrlGuard, parseAllowedHosts } from "../src/browser/hostGuard.js";
import { createPlaywrightDriver, type PwBrowser } from "../src/browser/playwrightDriver.js";
import { PAGE_SCAN_SCRIPT, clickablesForObservation, findClickableByText, normalizeSymbol, parseScan, type ScanClickable } from "../src/browser/pageScan.js";
import { FakeWorld, TimeoutError } from "./fakeBrowser.js";

const BASE = "https://www.saucedemo.com/";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "persist-test-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function setup(world: FakeWorld) {
  const browser: PwBrowser = await world.launcher({ headless: true });
  const guard = createUrlGuard(parseAllowedHosts("www.saucedemo.com"), async () => ["93.184.216.34"]);
  const driver = createPlaywrightDriver({ browser, guard, baseUrl: BASE, evidenceDir: dir });
  await driver.reset();
  await driver.open(BASE, { timeoutMs: 1000 });
  return driver;
}

const perform = (driver: Awaited<ReturnType<typeof setup>>, step: ExecutionStep) => driver.perform(step, { timeoutMs: 1000 });
const dismiss: ExecutionStep = { action: "dismiss_overlay", advances: "obstacle" };
const popup = { overlay: true, clickables: [{ text: "×", kind: "div", x: 900, y: 60 }], controls: [{ how: "control", x: 900, y: 60 }], backdrop: { x: 10, y: 10 } };
const noPopup = { overlay: false, clickables: [], controls: [], backdrop: null };

describe("pure helpers (X-68)", () => {
  it("normalizes close glyphs, accents of width and spaces so that × ✕ and x are the same", () => {
    for (const glyph of ["×", "✕", "x", "X", "  ×  ", "✖"]) expect(normalizeSymbol(glyph)).toBe("x");
    expect(normalizeSymbol(" Ｃｅｒｒａｒ ")).toBe("cerrar");
  });

  it("finds a clickable by exact text first and by normalized text second, with an index", () => {
    const items: ScanClickable[] = [
      { text: "✕", kind: "div", x: 1, y: 1 },
      { text: "×", kind: "span", x: 2, y: 2 },
      { text: "×", kind: "i", x: 3, y: 3 },
    ];
    expect(findClickableByText(items, "×")?.x).toBe(2);
    expect(findClickableByText(items, "×", 1)?.x).toBe(3);
    expect(findClickableByText(items, "x")?.x).toBe(1);
    expect(findClickableByText(items, "Comprar")).toBeUndefined();
    expect(findClickableByText(items, "   ")).toBeUndefined();
  });

  it("puts close-like clickables first and caps the list at 30 entries of at most 60 characters", () => {
    const many: ScanClickable[] = Array.from({ length: 50 }, (_, index) => ({ text: `Item ${index} ${"y".repeat(80)}`, kind: "div", x: index, y: 1 }));
    many.push({ text: "×", kind: "div", x: 99, y: 1 });
    const listed = clickablesForObservation(many);
    expect(listed).toHaveLength(30);
    expect(listed[0]).toEqual({ text: "×", kind: "div" });
    expect(listed.every((item) => item.text.length <= 60)).toBe(true);
  });

  it("narrows whatever a page answers to plain data, and ignores anything else", () => {
    expect(parseScan(undefined)).toBeUndefined();
    expect(parseScan("x")).toBeUndefined();
    const scan = parseScan({ overlay: true, clickables: [{ text: "a", kind: "div", x: 1, y: 2 }, { text: 3 }, null], controls: [{ how: "other", x: 1, y: 1 }, { how: "class", x: 4, y: 5 }], backdrop: { x: 1, y: 1 } });
    expect(scan?.overlay).toBe(true);
    expect(scan?.clickables).toHaveLength(1);
    expect(scan?.controls).toEqual([{ how: "class", x: 4, y: 5 }]);
    expect(parseScan({ clickables: "no", controls: 7 })).toEqual({ overlay: false, clickables: [], controls: [], backdrop: undefined });
  });

  it("the page script is a fixed text: it has no placeholder for anything the model wrote", () => {
    expect(PAGE_SCAN_SCRIPT).not.toContain("${");
    expect(PAGE_SCAN_SCRIPT.startsWith("(() => {")).toBe(true);
  });
});

describe("dismiss_overlay (X-67, AC-X43)", () => {
  it("Escape closes the dialog: the strategy used is reported and nothing else is tried", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    let open = true;
    world.onAction = (action, description) => {
      if (action === "press" && description === "Escape") open = false;
    };
    world.scanOverride = () => (open ? popup : noPopup);
    const driver = await setup(world);
    const result = await perform(driver, dismiss);
    expect(result).toEqual({ ok: true, observed: "Strategy used: Escape closed the dialog." });
    expect(world.mouseClicks).toEqual([]);
  });

  it("when Escape does nothing it clicks the close control it found, and says so", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    let open = true;
    world.onMouseClick = ({ x, y }) => {
      if (x === 900 && y === 60) open = false;
    };
    world.scanOverride = () => (open ? popup : noPopup);
    const driver = await setup(world);
    const result = await perform(driver, dismiss);
    expect(result).toEqual({ ok: true, observed: "Strategy used: clicked a close control, and the dialog closed." });
    expect(world.actions).toContain("press Escape");
    expect(world.mouseClicks).toEqual([{ x: 900, y: 60 }]);
  });

  it("falls back to an element marked close, then to the backdrop, and stops at the first that works", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    let open = true;
    world.onMouseClick = ({ x }) => {
      if (x === 10) open = false;
    };
    world.scanOverride = () =>
      open ? { overlay: true, clickables: [], controls: [{ how: "class", x: 500, y: 40 }], backdrop: { x: 10, y: 10 } } : noPopup;
    const driver = await setup(world);
    const result = await perform(driver, dismiss);
    expect(result).toEqual({ ok: true, observed: "Strategy used: clicked the backdrop, and the dialog closed." });
    expect(world.mouseClicks).toEqual([{ x: 500, y: 40 }, { x: 10, y: 10 }]);
  });

  it("answers target_not_found, listing what was tried, when nothing works; it never throws", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    world.scanOverride = () => popup;
    const driver = await setup(world);
    const result = await perform(driver, dismiss);
    expect(result).toEqual({
      ok: false,
      kind: "target_not_found",
      observed: "No way of closing a dialog worked (tried: Escape, a close control, the backdrop).",
    });
  });

  it("without a reported dialog a click on a close control counts, and with nothing to click it says nothing worked", async () => {
    const withControl = new FakeWorld({ [BASE]: { scan: { overlay: false, clickables: [], controls: [{ how: "class", x: 5, y: 5 }], backdrop: null } } });
    expect(await perform(await setup(withControl), dismiss)).toEqual({ ok: true, observed: "Strategy used: clicked an element marked close." });
    const empty = new FakeWorld({ [BASE]: { scan: noPopup } });
    expect(await perform(await setup(empty), dismiss)).toEqual({ ok: false, kind: "target_not_found", observed: "No way of closing a dialog worked (tried: Escape)." });
  });

  it("never throws when the page cannot be read or the mouse fails", async () => {
    const unreadable = new FakeWorld({ [BASE]: {} });
    const driver = await setup(unreadable);
    unreadable.evaluateError = new Error("Execution context was destroyed");
    expect((await perform(driver, dismiss)).ok).toBe(false);

    const world = new FakeWorld({ [BASE]: { scan: popup } });
    const second = await setup(world);
    world.onMouseClick = () => {
      throw new Error("mouse failed");
    };
    expect((await perform(second, dismiss)).ok).toBe(false);
  });

  it("runs only our fixed script in the page, never a string built from the step", async () => {
    const world = new FakeWorld({ [BASE]: { aria: '- link "Inicio"', scan: popup } });
    const driver = await setup(world);
    await perform(driver, dismiss);
    await driver.snapshot();
    expect(world.scripts.length).toBeGreaterThan(0);
    expect(new Set(world.scripts)).toEqual(new Set([PAGE_SCAN_SCRIPT]));
  });
});

describe("click by text and clickables (X-68, AC-X44)", () => {
  it("an exact text click uses the locator and does not read the page", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    const driver = await setup(world);
    const result = await perform(driver, { action: "click", advances: "obstacle", target: { text: "Acepto" } });
    expect(result).toEqual({ ok: true });
    expect(world.actions).toContain("click text:Acepto");
    expect(world.scripts).toEqual([]);
  });

  it("when the exact text is not there it matches a normalized text and clicks that element's point", async () => {
    const world = new FakeWorld({ [BASE]: { scan: { overlay: true, clickables: [{ text: "✕", kind: "div", x: 321, y: 45 }], controls: [], backdrop: null } } });
    world.onAction = (action) => {
      if (action === "click") throw new TimeoutError();
    };
    const driver = await setup(world);
    const result = await perform(driver, { action: "click", advances: "obstacle", target: { text: "×" } });
    expect(result).toEqual({ ok: true, observed: 'Clicked the visible div with the text "✕", matched after normalizing the text.' });
    expect(world.mouseClicks).toEqual([{ x: 321, y: 45 }]);
  });

  it("is target_not_found when neither the exact nor the normalized text exists", async () => {
    const world = new FakeWorld({ [BASE]: { scan: noPopup } });
    world.onAction = (action) => {
      if (action === "click") throw new TimeoutError();
    };
    const driver = await setup(world);
    const result = await perform(driver, { action: "click", advances: "obstacle", target: { text: "×" } });
    expect(result).toMatchObject({ ok: false, kind: "target_not_found" });
    expect(world.mouseClicks).toEqual([]);
  });

  it("a strict-mode error is reported as it is, not retried by text", async () => {
    const world = new FakeWorld({ [BASE]: { scan: popup } });
    world.onAction = (action) => {
      if (action === "click") throw new Error("strict mode violation: resolved to 3 elements");
    };
    const driver = await setup(world);
    const result = await perform(driver, { action: "click", advances: 1, target: { text: "Ok" } });
    expect(result).toMatchObject({ ok: false, kind: "error" });
    expect(world.mouseClicks).toEqual([]);
  });

  it("the observation carries the CLICKABLE section and the overlay notice, and the snapshot flags the overlay", async () => {
    const world = new FakeWorld({ [BASE]: { title: "Tienda", aria: '- link "Inicio"', scan: popup } });
    const driver = await setup(world);
    const snapshot = await driver.snapshot();
    expect(snapshot.overlay).toBe(true);
    expect(snapshot.text).toContain("CLICKABLE");
    expect(snapshot.text).toContain('text "×" (div)');
    expect(snapshot.text).toMatch(/dialog|overlay/i);
  });

  it("an unreadable page gives a plain observation without clickables, never an error", async () => {
    const world = new FakeWorld({ [BASE]: { title: "Tienda", aria: '- link "Inicio"' } });
    world.evaluateError = new Error("Execution context was destroyed");
    const driver = await setup(world);
    const snapshot = await driver.snapshot();
    expect(snapshot.overlay).toBe(false);
    expect(snapshot.text).toContain('link "Inicio"');
    expect(snapshot.text).not.toContain("CLICKABLE");
  });
});

describe("scroll and waiting for the page (X-71, AC-X47)", () => {
  it("scrolls one screen down or up with the mouse wheel", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    const driver = await setup(world);
    expect(await perform(driver, { action: "scroll", advances: 1, direction: "down" })).toEqual({ ok: true });
    expect(await perform(driver, { action: "scroll", advances: "obstacle", direction: "up" })).toEqual({ ok: true });
    expect(world.wheels).toEqual([{ x: 0, y: 600 }, { x: 0, y: -600 }]);
  });

  it("after a click it waits for domcontentloaded and then for network idle before observing, once", async () => {
    const world = new FakeWorld({ [BASE]: { aria: '- button "Ir"' } });
    const driver = await setup(world);
    await driver.snapshot(); // the page opened by open(): settles once
    world.loadStates.length = 0;
    await driver.snapshot();
    expect(world.loadStates).toEqual([]); // nothing changed since: no wait
    await perform(driver, { action: "click", advances: 1, target: { role: "button", name: "Ir" } });
    world.loadStates.length = 0;
    await driver.snapshot();
    expect(world.loadStates).toEqual(["domcontentloaded", "networkidle"]);
  });

  it("a page that never goes idle is not an error: the wait is best effort", async () => {
    const world = new FakeWorld({ [BASE]: { aria: '- button "Ir"' } });
    const driver = await setup(world);
    const page = world.contexts.at(-1)!.pages.at(-1)!;
    page.waitForLoadState = async (state: string) => {
      if (state === "networkidle") throw new TimeoutError("Timeout 5000ms exceeded.");
      return undefined;
    };
    await perform(driver, { action: "click", advances: 1, target: { role: "button", name: "Ir" } });
    expect((await driver.snapshot()).text).toContain('button "Ir"');
  });
});
