import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ExecutionStep } from "@hackaton/qa-agent";
import { createUrlGuard, parseAllowedHosts } from "../src/browser/hostGuard.js";
import { createPlaywrightDriver, type PwBrowser } from "../src/browser/playwrightDriver.js";
import { FakeWorld, TimeoutError } from "./fakeBrowser.js";

const BASE = "https://www.saucedemo.com/";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "click-strategies-"));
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

const perform = (driver: Awaited<ReturnType<typeof setup>>, step: ExecutionStep) => driver.perform(step, { timeoutMs: 2000 });
const clickStep = (target: Extract<ExecutionStep, { action: "click" }>["target"]): ExecutionStep => ({ action: "click", advances: 1, target });

/** The click attempts the fake saw, in order, as `kind:name`. */
const clicks = (world: FakeWorld) => world.actions.filter((action) => action.startsWith("click ")).map((action) => action.slice("click ".length));

describe("click strategies (the menu item that was never found)", () => {
  it("the requested target is clicked once and nothing else is tried when it works", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    const driver = await setup(world);
    expect(await perform(driver, clickStep({ role: "link", name: "Logout" }))).toEqual({ ok: true });
    expect(clicks(world)).toEqual(["link:Logout"]);
  });

  it("falls from the wrong role to the real one, in this order, and says which strategy worked", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    world.onAction = (action, description) => {
      if (action === "click" && description === "button:Logout") throw new TimeoutError();
    };
    const driver = await setup(world);
    const result = await perform(driver, clickStep({ role: "button", name: "Logout" }));
    expect(result).toEqual({ ok: true, observed: "Strategy used: role link (the requested role button was not found)." });
    expect(clicks(world)).toEqual(["button:Logout", "link:Logout"]);
  });

  it("tries link-like roles, text, label and title, never CSS, and lists them when nothing works", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    world.onAction = (action) => {
      if (action === "click") throw new TimeoutError();
    };
    const driver = await setup(world);
    const result = await perform(driver, clickStep({ role: "button", name: "Logout" }));
    expect(result).toMatchObject({ ok: false, kind: "target_not_found" });
    expect(result.ok ? "" : result.observed).toBe(
      "The target was not found or could not be used within the time limit. Tried: role button, role link, role menuitem, text, label, title.",
    );
    expect(clicks(world)).toEqual(["button:Logout", "link:Logout", "menuitem:Logout", "text:Logout", "label:Logout", "title:Logout"]);
    expect(world.actions.join(" ")).not.toMatch(/css|xpath|selector/i);
  });

  it("a text target also tries the roles, the label and the title before the normalized text", async () => {
    const world = new FakeWorld({ [BASE]: { scan: { overlay: false, clickables: [], controls: [], backdrop: null } } });
    world.onAction = (action) => {
      if (action === "click") throw new TimeoutError();
    };
    const driver = await setup(world);
    const result = await perform(driver, clickStep({ text: "Logout" }));
    expect(clicks(world)).toEqual(["text:Logout", "link:Logout", "button:Logout", "menuitem:Logout", "label:Logout", "title:Logout"]);
    expect(result.ok ? "" : result.observed).toContain("Tried: text, role link, role button, role menuitem, label, title, normalized text.");
  });

  it("the index of the target goes to every strategy", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    world.onAction = (action, description) => {
      if (action === "click" && description === "button:Logout#1") throw new TimeoutError();
    };
    const driver = await setup(world);
    await perform(driver, clickStep({ role: "button", name: "Logout", index: 1 }));
    expect(clicks(world)).toEqual(["button:Logout#1", "link:Logout#1"]);
  });

  it("a strict-mode error of the requested target is reported as it is and no other strategy is tried", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    world.onAction = (action) => {
      if (action === "click") throw new Error("strict mode violation: getByRole('link') resolved to 3 elements");
    };
    const driver = await setup(world);
    const result = await perform(driver, clickStep({ role: "link", name: "Logout" }));
    expect(result).toMatchObject({ ok: false, kind: "error", observed: expect.stringContaining("3 elements") });
    expect(clicks(world)).toEqual(["link:Logout"]);
  });

  it("a fallback that matches several elements is skipped, not fatal, and the next one is tried", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    world.onAction = (action, description) => {
      if (action !== "click") return;
      if (description === "button:Logout") throw new TimeoutError();
      if (description === "link:Logout") throw new Error("strict mode violation: resolved to 2 elements");
    };
    const driver = await setup(world);
    const result = await perform(driver, clickStep({ role: "button", name: "Logout" }));
    expect(result).toEqual({ ok: true, observed: "Strategy used: role menuitem (the requested role button was not found)." });
    expect(clicks(world)).toEqual(["button:Logout", "link:Logout", "menuitem:Logout"]);
  });

  it("a check never falls back: it is one locator and its failure is a failed check", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    world.onAction = (action) => {
      if (action === "waitFor") throw new TimeoutError();
    };
    const driver = await setup(world);
    const result = await perform(driver, { action: "expect_visible", advances: 1, target: { role: "button", name: "Logout" } });
    expect(result).toMatchObject({ ok: false, kind: "check_failed" });
    expect(world.actions.filter((action) => action.startsWith("waitFor "))).toEqual(["waitFor button:Logout"]);
    expect(clicks(world)).toEqual([]);
  });

  it("the answer names strategies only: no test data value can be in it", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    world.onAction = (action) => {
      if (action === "click") throw new TimeoutError();
    };
    const driver = await setup(world);
    const result = await perform(driver, clickStep({ role: "button", name: "Logout" }));
    // Only the fixed strategy names and the target's own words may appear: no typed value ever reaches a click.
    expect(result.ok ? "" : result.observed).toMatch(/^The target was not found or could not be used within the time limit\. Tried: [a-z ,]+\.$/);
  });
});
