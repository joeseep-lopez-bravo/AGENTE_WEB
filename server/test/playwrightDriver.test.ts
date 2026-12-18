import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ExecutionStep } from "@hackaton/qa-agent";
import { createUrlGuard, parseAllowedHosts } from "../src/browser/hostGuard.js";
import { createPlaywrightDriver, type PwBrowser } from "../src/browser/playwrightDriver.js";
import { FakeWorld, JPEG_BYTES, TimeoutError, type FakeContext } from "./fakeBrowser.js";

const BASE = "https://www.saucedemo.com/";
const guardFor = (hosts = "www.saucedemo.com", resolve = ["93.184.216.34"]) => createUrlGuard(parseAllowedHosts(hosts), async () => resolve);

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "driver-test-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function setup(world: FakeWorld, hosts?: string, headed = false) {
  const browser: PwBrowser = await world.launcher({ headless: !headed });
  const driver = createPlaywrightDriver({ browser, guard: guardFor(hosts), baseUrl: BASE, evidenceDir: dir, ...(headed ? { headed } : {}) });
  await driver.reset();
  return { driver, context: () => world.contexts.at(-1) as FakeContext };
}

const click = (name: string): ExecutionStep => ({ action: "click", advances: 1, target: { role: "button", name } });

describe("window size (X-66, AC-X42)", () => {
  it("a headless run keeps the fixed 1280x800 viewport and never opens a DevTools session", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    await setup(world);
    expect(world.contextOptions[0]!.viewport).toEqual({ width: 1280, height: 800 });
    expect(world.cdpSessions).toBe(0);
  });

  it("a visible run has no fixed viewport (the page uses the whole window) and maximizes the window", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    await setup(world, undefined, true);
    expect(world.contextOptions[0]!.viewport).toBeNull();
    expect(world.cdpCalls).toEqual([
      { method: "Browser.getWindowForTarget" },
      { method: "Browser.setWindowBounds", params: { windowId: 7, bounds: { windowState: "maximized" } } },
    ]);
  });

  it.each(["throws", "absent"] as const)("when maximizing fails (%s) the run goes on in the window it has", async (mode) => {
    const world = new FakeWorld({ [BASE]: { aria: '- button "Login"' } });
    world.cdp = mode;
    const { driver } = await setup(world, undefined, true);
    expect(world.contextOptions[0]!.viewport).toBeNull();
    expect(await driver.open(BASE, { timeoutMs: 1000 })).toEqual({ ok: true });
    expect((await driver.snapshot()).url).toBe(BASE);
  });

  it("a DevTools session that never answers does not hold the run for more than a moment", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    world.cdp = "hangs";
    const started = Date.now();
    const { driver } = await setup(world, undefined, true);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(await driver.open(BASE, { timeoutMs: 1000 })).toEqual({ ok: true });
  }, 10_000);

  it("the observation does not depend on the window size: the same page reads the same headless and visible", async () => {
    const aria = '- button "Login"\n- textbox "Username"';
    const read = async (headed: boolean) => {
      const world = new FakeWorld({ [BASE]: { title: "Swag Labs", aria } });
      const { driver } = await setup(world, undefined, headed);
      await driver.open(BASE, { timeoutMs: 1000 });
      return (await driver.snapshot()).text;
    };
    expect(await read(true)).toBe(await read(false));
  });
});

describe("isolated context (X-17, X-29)", () => {
  it("creates a context with no downloads, no service workers and no permissions, and a new one on every reset", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    const { driver } = await setup(world);
    expect(world.contextOptions[0]).toMatchObject({ acceptDownloads: false, serviceWorkers: "block", permissions: [], ignoreHTTPSErrors: false });

    await driver.reset();
    expect(world.contexts).toHaveLength(2);
    expect(world.contexts[0]!.closed).toBe(true);
    expect(world.contexts[1]!.closed).toBe(false);
  });

  it("answers neither a file chooser nor a download, and closes a window the page opens", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    const { driver, context } = await setup(world);
    const page = context().pages[0]!;
    expect(page.hasListener("filechooser")).toBe(true);
    expect(page.hasListener("download")).toBe(true);

    await driver.open(BASE, { timeoutMs: 1000 });
    const popup = context().openPopup("https://evil.example/ad");
    expect(popup.closed).toBe(true);
    expect(await driver.perform(click("Go"), { timeoutMs: 1000 })).toMatchObject({ ok: false, kind: "blocked_navigation" });
  });

  it("closes the context and the browser once, and is safe to call twice", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    const { driver, context } = await setup(world);
    await driver.close();
    await driver.close();
    expect(context().closed).toBe(true);
    expect(world.browserCloses).toBe(1);
    expect(await driver.open(BASE, { timeoutMs: 1000 })).toMatchObject({ ok: false, kind: "error" });
  });
});

describe("allowlist inside the browser (X-26)", () => {
  it("opens an allowed page and refuses a host that is not allowed without touching the browser", async () => {
    const world = new FakeWorld({ [BASE]: { title: "Swag Labs" } });
    const { driver } = await setup(world);
    expect(await driver.open(BASE, { timeoutMs: 1000 })).toEqual({ ok: true });

    const before = world.blockedRequests.length;
    const refused = await driver.open("https://evil.example/", { timeoutMs: 1000 });
    expect(refused).toMatchObject({ ok: false, kind: "blocked_navigation" });
    expect(world.blockedRequests).toHaveLength(before);
  });

  it("aborts a redirect to a host that is not allowed and reports blocked_navigation (AC-X4)", async () => {
    const world = new FakeWorld({ [BASE]: {}, "https://www.saucedemo.com/go": { redirectTo: "https://evil.example/landing" } });
    const { driver } = await setup(world);
    const result = await driver.open("https://www.saucedemo.com/go", { timeoutMs: 1000 });
    expect(result).toMatchObject({ ok: false, kind: "blocked_navigation" });
    expect(world.blockedRequests).toEqual(["https://evil.example/landing"]);
  });

  it("aborts a redirect that downgrades to http or leaves for a private address", async () => {
    const world = new FakeWorld({ [BASE]: {}, "https://www.saucedemo.com/down": { redirectTo: "http://www.saucedemo.com/x" } });
    const { driver } = await setup(world);
    expect(await driver.open("https://www.saucedemo.com/down", { timeoutMs: 1000 })).toMatchObject({ kind: "blocked_navigation" });

    const rebound = new FakeWorld({ [BASE]: {} });
    const second = await setup(rebound, "www.saucedemo.com");
    // The same host answers with a private address in this world: every request is refused.
    const hostile = createPlaywrightDriver({
      browser: await rebound.launcher({ headless: true }),
      guard: guardFor("www.saucedemo.com", ["10.0.0.5"]),
      baseUrl: BASE,
      evidenceDir: dir,
    });
    expect(await hostile.open(BASE, { timeoutMs: 1000 })).toMatchObject({ ok: false, kind: "blocked_navigation" });
    expect(second.driver).toBeDefined();
  });

  it("blocks a third-party subresource silently: it is not a failed navigation", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    const { driver, context } = await setup(world);
    await driver.open(BASE, { timeoutMs: 1000 });

    const allowed = await world.request(context(), "https://www.saucedemo.com/static/app.js", false);
    const tracker = await world.request(context(), "https://tracker.example/pixel.gif", false);
    expect([allowed, tracker]).toEqual([true, false]);
    expect(world.blockedRequests).toEqual(["https://tracker.example/pixel.gif"]);
    expect(await driver.perform(click("Go"), { timeoutMs: 1000 })).toEqual({ ok: true });
  });

  it("sends the page away when it ends on a scheme that never goes through the network (data:, file:)", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    const { driver, context } = await setup(world);
    await driver.open(BASE, { timeoutMs: 1000 });
    const page = context().pages[0]!;

    page.currentUrl = "data:text/html,<h1>x</h1>";
    page.emit("framenavigated", { url: () => page.currentUrl, parentFrame: () => null });
    expect(await driver.perform(click("Go"), { timeoutMs: 1000 })).toMatchObject({ ok: false, kind: "blocked_navigation" });
    expect(page.currentUrl).toBe("about:blank");
  });
});

describe("perform (X-10)", () => {
  it("resolves targets with an exact match and passes the resolved value to fill and select", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    const { driver } = await setup(world);
    await driver.open(BASE, { timeoutMs: 1000 });

    const steps: ExecutionStep[] = [
      { action: "fill", advances: 1, target: { label: "Username" }, value: "{{username}}" },
      { action: "select", advances: 1, target: { role: "combobox", name: "Sort" }, value: "Price" },
      { action: "click", advances: 2, target: { text: "Login" } },
      { action: "press", advances: 2, key: "Enter" },
    ];
    for (const [index, step] of steps.entries()) {
      expect(await driver.perform(step, { value: index === 0 ? "typed-value" : "Price", timeoutMs: 1000 })).toEqual({ ok: true });
    }
    expect(world.actions).toEqual(["fill label:Username", "select combobox:Sort", "click text:Login", "press Enter"]);
    expect(world.filled).toEqual(["typed-value", "Price"]);
  });

  it("maps a timeout to target_not_found for an action and to check_failed for a check", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    world.onAction = () => {
      throw new TimeoutError();
    };
    const { driver } = await setup(world);
    await driver.open(BASE, { timeoutMs: 1000 });

    expect(await driver.perform(click("Missing"), { timeoutMs: 1000 })).toMatchObject({ ok: false, kind: "target_not_found" });
    expect(await driver.perform({ action: "expect_visible", advances: 1, target: { text: "Missing" } }, { timeoutMs: 1000 })).toMatchObject({
      ok: false,
      kind: "check_failed",
    });
  });

  it("maps a strict-mode violation and any other error to error, with one line and never a throw", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    const { driver } = await setup(world);
    await driver.open(BASE, { timeoutMs: 1000 });

    world.onAction = () => {
      throw new Error("locator.click: Error: strict mode violation: getByRole('button') resolved to 6 elements\nCall log:\n - waiting");
    };
    expect(await driver.perform(click("Add"), { timeoutMs: 1000 })).toEqual({
      ok: false,
      kind: "error",
      observed: "The target matches 6 elements on the page. Add an index from 0 to 5 to choose one.",
    });

    world.onAction = () => {
      throw new Error("Target closed\nCall log:\n - secret details");
    };
    expect(await driver.perform(click("Add"), { timeoutMs: 1000 })).toEqual({ ok: false, kind: "error", observed: "Target closed" });
  });

  it("picks one of several matches with the index, and matches a name the observation cut by its prefix", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    const { driver } = await setup(world);
    await driver.open(BASE, { timeoutMs: 1000 });

    const steps: ExecutionStep[] = [
      { action: "click", advances: 1, target: { role: "button", name: "Add to cart", index: 2 } },
      { action: "click", advances: 1, target: { role: "link", name: "A very long product name…" } },
      { action: "click", advances: 1, target: { text: "Item", index: 0 } },
    ];
    for (const step of steps) expect(await driver.perform(step, { timeoutMs: 1000 })).toEqual({ ok: true });
    // `~` marks a prefix (non-exact) match and `#n` the nth match in the fake.
    expect(world.actions).toEqual(["click button:Add to cart#2", "click link:A very long product name~", "click text:Item#0"]);
  });

  it("a check without an index looks at the first match; with an index it looks at that one", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    world.texts["text:Total#1"] = "Total: 10";
    const { driver } = await setup(world);
    await driver.open(BASE, { timeoutMs: 1000 });
    const result = await driver.perform({ action: "expect_text", advances: 1, target: { text: "Total", index: 1 }, text: "10" }, { timeoutMs: 300 });
    expect(result).toEqual({ ok: true });
  });

  it("waits for the page to finish loading after a navigation and after a click", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    const { driver, context } = await setup(world);
    const page = context().pages[0]!;
    let waits = 0;
    page.waitForLoadState = async () => {
      waits += 1;
      return undefined;
    };
    await driver.open(BASE, { timeoutMs: 1000 });
    await driver.perform(click("Go"), { timeoutMs: 1000 });
    expect(waits).toBe(2);
  });

  it("decides expect_text by containment of the visible text, with the observed text when it fails", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    world.texts["heading:Cart"] = "  Your   Cart\n(2 items) ";
    const { driver } = await setup(world);
    await driver.open(BASE, { timeoutMs: 1000 });
    const check = (text: string): ExecutionStep => ({ action: "expect_text", advances: 1, target: { role: "heading", name: "Cart" }, text });

    expect(await driver.perform(check("Your Cart"), { timeoutMs: 300 })).toEqual({ ok: true });
    expect(await driver.perform(check("Checkout"), { timeoutMs: 300 })).toEqual({
      ok: false,
      kind: "check_failed",
      observed: 'Observed text: "Your Cart (2 items)"',
    });
  });

  it("decides expect_url with the agent's urlMatches, waiting for a slow navigation", async () => {
    const world = new FakeWorld({ [BASE]: {}, "https://www.saucedemo.com/inventory.html": {} });
    const { driver, context } = await setup(world);
    await driver.open(BASE, { timeoutMs: 1000 });
    const check: ExecutionStep = { action: "expect_url", advances: 1, url: "/inventory.html" };

    expect(await driver.perform(check, { timeoutMs: 250 })).toMatchObject({ ok: false, kind: "check_failed", observed: `Observed URL: ${BASE}` });
    setTimeout(() => {
      context().pages[0]!.currentUrl = "https://www.saucedemo.com/inventory.html#top";
    }, 100);
    expect(await driver.perform(check, { timeoutMs: 1000 })).toEqual({ ok: true });
  });
});

describe("snapshot, links and evidence (X-08, X-43)", () => {
  it("returns the observation the agent builds: url, title, what can be acted on, search and navigation first, within 7000 characters", async () => {
    const aria = [
      "- banner:",
      "  - search:",
      '    - searchbox "Search the store"',
      '- navigation "Main":',
      '  - link "Deals" [ref=e3]:',
      "    - /url: /deals",
      "- main:",
      ...Array.from({ length: 800 }, (_, index) => `  - link "Product number ${index} with a fairly long name to fill the page up"`),
    ].join("\n");
    const world = new FakeWorld({ [BASE]: { title: "Swag Labs", aria } });
    const { driver } = await setup(world);
    await driver.open(BASE, { timeoutMs: 1000 });
    const snapshot = await driver.snapshot();
    expect(snapshot).toMatchObject({ url: BASE, title: "Swag Labs" });
    expect(snapshot.text.length).toBeLessThanOrEqual(7000);
    expect(snapshot.text.startsWith(`URL: ${BASE}\nTITLE: Swag Labs\nSEARCH:\n- searchbox "Search the store"`)).toBe(true);
    expect(snapshot.text).toContain('NAVIGATION:\n- link "Deals"');
    expect(snapshot.text).toContain("more not shown");
    expect(snapshot.text).not.toContain("[ref=");
  });

  it("tells the model when the page looks like a robot or CAPTCHA wall", async () => {
    const world = new FakeWorld({ [BASE]: { title: "Robot Check", aria: '- heading "Enter the characters you see below"\n- textbox "Type characters"' } });
    const { driver } = await setup(world);
    await driver.open(BASE, { timeoutMs: 1000 });
    expect((await driver.snapshot()).text).toContain("looks like a robot or CAPTCHA check");
  });

  it("reads a page that renders late: an empty snapshot is retried before it counts as empty", async () => {
    const world = new FakeWorld({ [BASE]: { title: "Late", aria: "" } });
    const { driver } = await setup(world);
    await driver.open(BASE, { timeoutMs: 1000 });
    setTimeout(() => {
      world.site[BASE]!.aria = '- button "Continue shopping"';
    }, 700);
    expect((await driver.snapshot()).text).toContain('button "Continue shopping"');
  });

  it("lists the links of the page and nothing when there is no page yet", async () => {
    const world = new FakeWorld({ [BASE]: { links: ["https://www.saucedemo.com/about", "https://evil.example/x"] } });
    const browser = await world.launcher({ headless: true });
    const driver = createPlaywrightDriver({ browser, guard: guardFor(), baseUrl: BASE, evidenceDir: dir });
    expect(await driver.visibleLinks()).toEqual([]);
    await driver.open(BASE, { timeoutMs: 1000 });
    // The runner, not the adapter, filters by origin.
    expect(await driver.visibleLinks()).toEqual(["https://www.saucedemo.com/about", "https://evil.example/x"]);
  });

  it("writes a viewport JPEG inside the run folder under a safe, unique name (X-55)", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    const { driver } = await setup(world);
    await driver.open(BASE, { timeoutMs: 1000 });

    const first = await driver.screenshot("TC-001-step-4");
    const second = await driver.screenshot("TC-001-step-4");
    const hostile = await driver.screenshot("../../etc/passwd\u0000 x");
    expect(first).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]*\.jpg$/);
    expect(new Set([first, second]).size).toBe(2);
    expect(hostile).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]*\.jpg$/);
    expect(hostile).not.toContain("..");
    expect(await readFile(join(dir, first))).toEqual(JPEG_BYTES);
    // Only the visible viewport, as a JPEG of quality 70 (about half the weight of a PNG).
    expect(world.screenshotOptions).toEqual(Array(3).fill({ type: "jpeg", quality: 70, fullPage: false }));
  });
});

describe("open mode inside the browser (X-25, X-26 revised)", () => {
  const SITE = "https://example.com/";
  const addresses: Record<string, string[]> = { "example.com": ["93.184.216.34"], "www.example.com": ["93.184.216.34"], "www.iana.org": ["93.184.216.34"], "cdn.example.net": ["93.184.216.34"], "internal.example.net": ["10.0.0.7"] };

  async function openSetup(world: FakeWorld, hosts = "*") {
    const guard = createUrlGuard(parseAllowedHosts(hosts), async (host) => addresses[host] ?? ["93.184.216.34"], { pinnedUrl: SITE });
    const browser: PwBrowser = await world.launcher({ headless: true });
    const driver = createPlaywrightDriver({ browser, guard, baseUrl: SITE, evidenceDir: dir });
    await driver.reset();
    return { driver, context: () => world.contexts.at(-1) as FakeContext };
  }

  it("blocks a redirect to another host and says which host and how to allow it", async () => {
    const world = new FakeWorld({ [SITE]: {}, "https://example.com/go": { redirectTo: "https://www.iana.org/landing" } });
    const { driver } = await openSetup(world);
    const result = await driver.open("https://example.com/go", { timeoutMs: 1000 });

    expect(result).toMatchObject({ ok: false, kind: "blocked_navigation" });
    const observed = result.ok ? "" : (result.observed ?? "");
    expect(observed).toContain("«www.iana.org»");
    expect(observed).toContain("«example.com»");
    expect(observed).toContain("QA_AGENT_EXEC_ALLOWED_HOSTS");
    expect(world.blockedRequests).toEqual(["https://www.iana.org/landing"]);
  });

  it("refuses to open another host directly, and lets the same site with or without www through", async () => {
    const world = new FakeWorld({ [SITE]: { redirectTo: "https://www.example.com/" }, "https://www.example.com/": {}, "https://www.iana.org/": {} });
    const { driver } = await openSetup(world);
    expect(await driver.open(SITE, { timeoutMs: 1000 })).toEqual({ ok: true });
    expect(await driver.open("https://www.iana.org/", { timeoutMs: 1000 })).toMatchObject({ ok: false, kind: "blocked_navigation" });
  });

  it("a page that ends on another host is sent away and reported, even without a request the route saw", async () => {
    const world = new FakeWorld({ [SITE]: {} });
    const { driver, context } = await openSetup(world);
    await driver.open(SITE, { timeoutMs: 1000 });
    const page = context().pages[0]!;
    page.currentUrl = "https://www.iana.org/domains";
    expect(await driver.perform(click("Go"), { timeoutMs: 1000 })).toMatchObject({ ok: false, kind: "blocked_navigation" });
    expect(page.currentUrl).toBe("about:blank");
  });

  it("subresources: another public host loads, one that resolves to a private address is aborted without failing the step", async () => {
    const world = new FakeWorld({ [SITE]: {} });
    const { driver, context } = await openSetup(world);
    await driver.open(SITE, { timeoutMs: 1000 });

    expect(await world.request(context(), "https://cdn.example.net/app.js", false)).toBe(true);
    expect(await world.request(context(), "https://internal.example.net/metadata", false)).toBe(false);
    expect(await world.request(context(), "http://cdn.example.net/insecure.js", false)).toBe(false);
    expect(world.blockedRequests).toEqual(["https://internal.example.net/metadata", "http://cdn.example.net/insecure.js"]);
    expect(await driver.perform(click("Go"), { timeoutMs: 1000 })).toEqual({ ok: true });
  });

  it("a host listed next to * may be navigated to", async () => {
    const world = new FakeWorld({ [SITE]: {}, "https://www.iana.org/": {} });
    const { driver } = await openSetup(world, "*,www.iana.org");
    expect(await driver.open("https://www.iana.org/", { timeoutMs: 1000 })).toEqual({ ok: true });
  });
});
