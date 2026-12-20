import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCases, type ExecutionStep, type RunCasesOptions } from "@hackaton/qa-agent";
import { createUrlGuard, parseAllowedHosts } from "../src/browser/hostGuard.js";
import { launchChromium } from "../src/browser/launchChromium.js";
import { createPlaywrightDriver } from "../src/browser/playwrightDriver.js";
import type { BrowserDriver } from "@hackaton/qa-agent";

/**
 * The real Playwright adapter on a local page that behaves like the burger menu of a shop (Swag Labs): a button opens
 * an off-canvas drawer that slides in over 300 ms, its links are in the DOM but `visibility:hidden` until it opens.
 * Static HTML served on 127.0.0.1, no external network. Skipped (not failed) when Chromium is not installed.
 */

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Swag Shop</title>
<style>
  body { margin: 0; font-family: sans-serif; }
  header { display: flex; gap: 1rem; padding: 1rem; align-items: center; }
  .drawer { position: fixed; top: 0; left: 0; width: 260px; height: 100vh; background: #132322; transform: translateX(-100%);
    visibility: hidden; transition: transform 300ms ease, visibility 0s linear 300ms; }
  .drawer.open { transform: translateX(0); visibility: visible; transition: transform 300ms ease, visibility 0s; }
  .drawer a, .drawer button { display: block; padding: .75rem 1rem; color: #fff; background: none; border: 0; text-align: left; }
  .row { display: flex; }
  #sub { display: none; } #sub.open { display: block; }
  .tall { height: 3000px; }
</style></head>
<body>
<header>
  <button id="open" type="button">Open Menu</button>
  <h1>Products</h1>
</header>
<nav class="drawer" id="drawer" aria-label="Main menu" aria-hidden="true">
  <button id="close" type="button">Close Menu</button>
  <a href="#all">All Items</a>
  <div class="row"><a href="#catalog">Dynamic Catalog</a><button id="toggle" type="button" aria-expanded="false" aria-label="Toggle Dynamic Catalog submenu">+</button></div>
  <div id="sub"><a href="#shoes">Shoes</a></div>
  <a href="#about" aria-label="About page">About</a>
  <a href="#logout" id="logout_sidebar_link">Logout</a>
  <a href="#reset" title="Reset the app state">Reset App State</a>
</nav>
<main class="tall">
  <p id="status" role="status">Signed in</p>
  <a href="#footer" style="position:absolute; top: 2800px">Footer link</a>
</main>
<script>
  const drawer = document.getElementById("drawer");
  const setOpen = (open) => { drawer.classList.toggle("open", open); drawer.setAttribute("aria-hidden", String(!open)); };
  document.getElementById("open").addEventListener("click", () => setOpen(true));
  document.getElementById("close").addEventListener("click", () => setOpen(false));
  document.getElementById("toggle").addEventListener("click", (event) => {
    const expanded = event.currentTarget.getAttribute("aria-expanded") === "true";
    event.currentTarget.setAttribute("aria-expanded", String(!expanded));
    document.getElementById("sub").classList.toggle("open", !expanded);
  });
  window.addEventListener("hashchange", () => {
    document.getElementById("status").textContent = location.hash === "#logout" ? "Logged out" : "At " + location.hash;
    setOpen(false);
  });
</script>
</body></html>`;

async function chromiumAvailable(): Promise<boolean> {
  try {
    const browser = await launchChromium({ headless: true });
    await browser.close();
    return true;
  } catch {
    return false;
  }
}
const available = await chromiumAvailable();

const TIMEOUT_MS = 3000;
const click = (target: Extract<ExecutionStep, { action: "click" }>["target"]): ExecutionStep => ({ action: "click", advances: 1, target });

describe.skipIf(!available)("the real browser on a drawer menu (Swag Labs like)", () => {
  let server: Server;
  let baseUrl = "";
  let dir = "";
  let browser: Awaited<ReturnType<typeof launchChromium>>;
  let driver: BrowserDriver;

  beforeAll(async () => {
    server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}/`;
    dir = await mkdtemp(join(tmpdir(), "drawer-menu-"));
    browser = await launchChromium({ headless: true });
    const guard = createUrlGuard(parseAllowedHosts(`127.0.0.1:${port}`), async () => ["127.0.0.1"]);
    driver = createPlaywrightDriver({ browser, guard, baseUrl, evidenceDir: dir });
  }, 60_000);

  afterAll(async () => {
    await driver?.close();
    await new Promise<void>((resolve) => (server === undefined ? resolve() : server.close(() => resolve())));
    await rm(dir, { recursive: true, force: true });
  });

  async function fresh(): Promise<void> {
    await driver.reset();
    expect(await driver.open(baseUrl, { timeoutMs: 10_000 })).toEqual({ ok: true });
  }
  const perform = (step: ExecutionStep) => driver.perform(step, { timeoutMs: TIMEOUT_MS });

  it("with the menu closed the links are not offered to the model and a click says every way it tried", async () => {
    await fresh();
    const closed = await driver.snapshot();
    expect(closed.text).toContain('button "Open Menu"');
    expect(closed.text).not.toContain('link "Logout"');

    const result = await perform(click({ role: "link", name: "Logout" }));
    expect(result).toMatchObject({ ok: false, kind: "target_not_found" });
    const observed = result.ok ? "" : (result.observed ?? "");
    console.log(`closed menu, click link "Logout" -> ${observed}`);
    expect(observed).toContain("The target was not found or could not be used within the time limit.");
    expect(observed).toContain("Tried: role link, role button, role menuitem, text, label, title.");
    expect((await driver.snapshot()).url).toBe(baseUrl);
  }, 20_000);

  it("opens the menu and the observation lists the links of the open drawer, not only the buttons", async () => {
    await fresh();
    expect(await perform(click({ role: "button", name: "Open Menu" }))).toEqual({ ok: true });
    const open = await driver.snapshot();
    console.log(`open drawer observation:\n${open.text}`);
    for (const line of ['link "All Items"', 'link "Dynamic Catalog"', 'link "About page"', 'link "Logout"', 'link "Reset App State"', 'button "Toggle Dynamic Catalog submenu"', 'button "Close Menu"']) {
      expect(open.text, line).toContain(line);
    }
    expect(open.text).toContain("NAVIGATION:");
    expect(open.text.length).toBeLessThanOrEqual(7000);
  }, 20_000);

  it("clicks Logout by role link right after opening, while the drawer is still sliding, and the page changes", async () => {
    await fresh();
    await perform(click({ role: "button", name: "Open Menu" }));
    const result = await perform(click({ role: "link", name: "Logout" }));
    expect(result).toEqual({ ok: true });
    expect((await driver.snapshot()).url).toBe(`${baseUrl}#logout`);
    expect(await perform({ action: "expect_text", advances: 1, target: { text: "Logged out" }, text: "Logged out" })).toEqual({ ok: true });
  }, 20_000);

  it("clicks Logout by text, and falls through from a wrong role to the real one and says so", async () => {
    await fresh();
    await perform(click({ role: "button", name: "Open Menu" }));
    expect(await perform(click({ text: "Logout" }))).toEqual({ ok: true });
    expect((await driver.snapshot()).url).toBe(`${baseUrl}#logout`);

    await fresh();
    await perform(click({ role: "button", name: "Open Menu" }));
    const wrongRole = await perform(click({ role: "button", name: "Logout" }));
    console.log(`wrong role, click button "Logout" -> ${JSON.stringify(wrongRole)}`);
    expect(wrongRole).toEqual({ ok: true, observed: "Strategy used: role link (the requested role button was not found)." });
    expect((await driver.snapshot()).url).toBe(`${baseUrl}#logout`);
  }, 30_000);

  it("finds an element by its aria-label (label), by an accessible name given as text, and by its title attribute", async () => {
    await fresh();
    await perform(click({ role: "button", name: "Open Menu" }));
    expect(await perform(click({ label: "About page" }))).toEqual({ ok: true });
    expect((await driver.snapshot()).url).toBe(`${baseUrl}#about`);

    await fresh();
    await perform(click({ role: "button", name: "Open Menu" }));
    const byName = await perform(click({ text: "About page" }));
    expect(byName).toEqual({ ok: true, observed: "Strategy used: role link (the requested text was not found)." });

    await fresh();
    await perform(click({ role: "button", name: "Open Menu" }));
    const byTitle = await perform(click({ text: "Reset the app state" }));
    expect(byTitle).toEqual({ ok: true, observed: "Strategy used: title (the requested text was not found)." });
    expect((await driver.snapshot()).url).toBe(`${baseUrl}#reset`);
  }, 40_000);

  it("expands the submenu toggle and then offers its links", async () => {
    await fresh();
    await perform(click({ role: "button", name: "Open Menu" }));
    expect((await driver.snapshot()).text).not.toContain('link "Shoes"');
    expect(await perform(click({ role: "button", name: "Toggle Dynamic Catalog submenu" }))).toEqual({ ok: true });
    const expanded = await driver.snapshot();
    expect(expanded.text).toContain('button "Toggle Dynamic Catalog submenu" [expanded]');
    expect(expanded.text).toContain('link "Shoes"');
  }, 20_000);

  it("scrolls an element that is far below the fold into view before it clicks it", async () => {
    await fresh();
    expect(await perform(click({ role: "link", name: "Footer link" }))).toEqual({ ok: true });
    expect((await driver.snapshot()).url).toBe(`${baseUrl}#footer`);
  }, 20_000);

  it("a check never falls back: expect_visible on the wrong role stays a failed check", async () => {
    await fresh();
    await perform(click({ role: "button", name: "Open Menu" }));
    const result = await perform({ action: "expect_visible", advances: 1, target: { role: "button", name: "Logout" } });
    expect(result).toMatchObject({ ok: false, kind: "check_failed" });
  }, 20_000);

  it("end to end through the runner: a test data value equal to the link name does not stop the model from clicking it", async () => {
    // A fake model that reads the observation as the real one does: it opens the menu, then clicks the link it sees.
    const replies: string[] = [];
    const client: RunCasesOptions["deps"]["client"] = {
      async chat(call) {
        const content = call.messages.find((message) => message.role === "user")?.content ?? "";
        const decoded = /<page_observation>\n([\s\S]*?)\n<\/page_observation>/.exec(content)?.[1] ?? "";
        let decision: unknown;
        if (decoded.includes("#logout")) {
          decision = { kind: "ready_to_check", reason: "Ya puedo comprobar.", checks: [{ action: "expect_text", advances: 2, target: { text: "Logged out" }, text: "Logged out" }] };
        } else if (/- link "Logout"/.test(decoded)) {
          decision = { kind: "act", reason: "Selecciono la opcion del menu para cerrar sesion.", step: { action: "click", advances: 2, target: { role: "link", name: "Logout" } } };
        } else if (/- link "[^"]*\[redacted\][^"]*"/.test(decoded)) {
          decision = { kind: "act", reason: "Copio el nombre que veo.", step: { action: "click", advances: 2, target: { role: "link", name: "[redacted]" } } };
        } else if (decoded.includes('button "Open Menu"') && !decoded.includes("At ") && !decoded.includes('link "Logout"')) {
          decision = { kind: "act", reason: "Abro el menu.", step: { action: "click", advances: 1, target: { role: "button", name: "Open Menu" } } };
        } else {
          decision = { kind: "ready_to_check", reason: "Ya puedo comprobar.", checks: [{ action: "expect_text", advances: 2, target: { text: "Logged out" }, text: "Logged out" }] };
        }
        replies.push(JSON.stringify(decision));
        return { content: JSON.stringify(decision), model: "claude-sonnet-5-5", finishReason: "stop", usage: { promptTokens: 7, completionTokens: 3, totalTokens: 10 } };
      },
    };
    const result = await runCases({
      cases: [
        {
          id: "TC-001",
          title: "Close the session",
          sourceRefs: [{ kind: "story" }],
          technique: "acceptance_criteria_based",
          techniqueRationale: "Main flow.",
          type: "positive",
          priority: "high",
          preconditions: [],
          testData: [],
          steps: ["Open the menu", "Close the session (logout)"],
          expectedResult: "Logged out",
          missingInformation: [],
          assumptionIds: [],
          reviewStatus: "proposed",
        },
      ],
      driver,
      deps: { client, model: "claude-sonnet-5-5", authorizedModels: [] },
      baseUrl,
      dataAuthorization: { classification: "synthetic" },
      testData: { menu: "Logout", one: "1", letter: "a" },
      limits: { stepTimeoutMs: TIMEOUT_MS },
    });

    const traceLines = result.cases[0]!.trace.map((entry) => `${entry.index}. ${entry.description} -> ${entry.status}${entry.observed === undefined ? "" : ` (${entry.observed})`}`);
    console.log(`runner trace:\n${traceLines.join("\n")}\nverdict: ${result.cases[0]!.verdict}`);
    expect(result.cases[0]!.verdict).toBe("passed");
    expect(result.cases[0]!.trace.map((entry) => entry.description)).toEqual([
      'Click button "Open Menu"',
      'Click link "Logout"',
      'Expect text "Logged out" to contain "Logged out"',
    ]);
    expect(JSON.stringify(result)).not.toContain("[redacted]");
    expect(replies.some((reply) => reply.includes("[redacted]"))).toBe(false);
  }, 60_000);
});
