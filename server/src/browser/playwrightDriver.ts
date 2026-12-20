import { join } from "node:path";
import {
  buildObservation,
  targetMatcher,
  urlMatches,
  type BrowserDriver,
  type DriverResult,
  type DriverSnapshot,
  type ExecutionStep,
  type PerformOptions,
  type Target,
} from "@hackaton/qa-agent";
import type { UrlGuard } from "./hostGuard.js";
import { PAGE_SCAN_SCRIPT, clickablesForObservation, findClickableByText, parseScan, type PageScan } from "./pageScan.js";

/**
 * The Playwright adapter of the agent's `BrowserDriver` port (X-10, X-16, X-17, X-26, X-29, X-43).
 *
 * It talks to Playwright through the small interfaces below, which the real objects satisfy, so a test can drive it
 * with a fake browser and nothing here needs a real one. Only the real launcher (`launchChromium.ts`) imports Playwright.
 */

type Timeout = { readonly timeout: number };

export interface PwLocator {
  click(options: Timeout): Promise<void>;
  fill(value: string, options: Timeout): Promise<void>;
  selectOption(values: { label: string }, options: Timeout): Promise<unknown>;
  waitFor(options: { state: "visible"; timeout: number }): Promise<void>;
  innerText(options: Timeout): Promise<string>;
  ariaSnapshot(options: Timeout): Promise<string>;
  evaluateAll(pageFunction: string): Promise<unknown>;
  /** How many elements match right now, without waiting: lets a strategy that matches nothing be skipped at once. */
  count(): Promise<number>;
  /** One of several matches, in page order (the agent's `index`). */
  nth(index: number): PwLocator;
  first(): PwLocator;
}

export interface PwFrame {
  url(): string;
  parentFrame(): unknown;
}

export interface PwRequest {
  url(): string;
  isNavigationRequest(): boolean;
  frame(): PwFrame;
}

export interface PwRoute {
  request(): PwRequest;
  abort(errorCode?: string): Promise<void>;
  continue(): Promise<void>;
}

export interface PwPage {
  goto(url: string, options: { timeout: number; waitUntil: "domcontentloaded" }): Promise<unknown>;
  /** Lets a page that renders after `domcontentloaded` finish loading (some sites answer with an empty shell first). */
  waitForLoadState(state: "load" | "domcontentloaded" | "networkidle", options: { timeout: number }): Promise<unknown>;
  /** Runs one of OUR fixed scripts in the page (see `PAGE_SCAN_SCRIPT`). Never a string built from model output (X-28). */
  evaluate(script: string): Promise<unknown>;
  url(): string;
  title(): Promise<string>;
  locator(selector: string): PwLocator;
  getByRole(role: string, options: { name: string; exact: boolean }): PwLocator;
  getByLabel(text: string, options: { exact: boolean }): PwLocator;
  getByText(text: string, options: { exact: boolean }): PwLocator;
  /** The `title` attribute (a tooltip): some icon links and buttons carry their name only there. */
  getByTitle(text: string, options: { exact: boolean }): PwLocator;
  keyboard: { press(key: string): Promise<void> };
  /** `wheel` scrolls what is under the pointer (X-71); `click` hits a point the adapter found itself (X-67, X-68). */
  mouse: { wheel(deltaX: number, deltaY: number): Promise<void>; click(x: number, y: number): Promise<void> };
  screenshot(options: { path: string; timeout: number; type: "jpeg"; quality: number; fullPage: false }): Promise<unknown>;
  close(): Promise<void>;
  on(event: "framenavigated", handler: (frame: PwFrame) => void): void;
  on(event: "filechooser" | "download", handler: () => void): void;
}

export interface PwContextOptions {
  readonly acceptDownloads: false;
  readonly serviceWorkers: "block";
  readonly permissions: readonly string[];
  /** A fixed size for a headless run (X-66); `null` for a visible window, which then uses the whole window. */
  readonly viewport: { readonly width: number; readonly height: number } | null;
  readonly ignoreHTTPSErrors: false;
}

/** The part of a Chrome DevTools Protocol session the adapter uses, only to maximize the window (X-66). */
export interface PwCdpSession {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  detach?(): Promise<void>;
}

export interface PwContext {
  route(url: string, handler: (route: PwRoute) => Promise<void>): Promise<void>;
  newPage(): Promise<PwPage>;
  /** Optional: a minimal browser may not offer it. Used only as a best-effort fallback to maximize a visible window. */
  newCDPSession?(page: PwPage): Promise<PwCdpSession>;
  on(event: "page", handler: (page: PwPage) => void): void;
  close(): Promise<void>;
}

export interface PwBrowser {
  newContext(options: PwContextOptions): Promise<PwContext>;
  close(): Promise<void>;
}

/** Starts a browser. Injected, so tests and the server never depend on a real Chromium being installed. */
export type BrowserLauncher = (options: { readonly headless: boolean }) => Promise<PwBrowser>;

const MAX_LINKS = 200;
const MAX_OBSERVED_CHARS = 300;
const POLL_INTERVAL_MS = 100;
const SETTLE_MS = 100;
const SCREENSHOT_TIMEOUT_MS = 5000;
/**
 * Evidence images are JPEG at quality 70 (X-54, X-56): with up to 500 images per run, they weigh about half of a PNG on
 * pages with pictures (measured on the practice site: 93 KB against 257 KB; on Wikipedia 142 KB against 310 KB) and
 * the text stays readable. Only the visible viewport is captured, never the full page (X-55).
 */
const SCREENSHOT_QUALITY = 70;
const CLOSE_STEP_TIMEOUT_MS = 2000;
/** How long a step waits for the page to finish loading before the agent looks at it. Never an error. */
const LOAD_WAIT_MS = 4000;
/** After a click, a key or a navigation: how long the page may keep loading before it is observed (X-71). Best effort. */
const NETWORK_IDLE_WAIT_MS = 5000;
/** The share of a step's time the requested target gets before the other strategies are tried (a page may still be rendering or animating). */
const REQUESTED_SHARE = 0.6;
/** No fallback strategy gets less than this: enough for the element to settle after an animation frame or two. */
const MIN_FALLBACK_MS = 300;
/** The roles a clickable name may really have when the agent picked another one. */
const LINK_LIKE_ROLES = ["link", "button", "menuitem"] as const;
/** What the agent reads when nothing matched. Kept verbatim: the runner's guidance keys on the start of it. */
const NOT_FOUND_MESSAGE = "The target was not found or could not be used within the time limit.";
/** One screen of scrolling (X-71). */
const SCROLL_PIXELS = 600;
/** After a dismiss attempt the page gets a moment to close the pop-up (an animation) before it is looked at again. */
const DISMISS_SETTLE_MS = 300;
const MAX_CLOSE_ATTEMPTS = 3;
/** An empty observation is retried for this long: the page may still be rendering. */
const EMPTY_PAGE_WAIT_MS = 5000;
/** A big page can take a while to describe; the observation itself is cut to 7,000 characters by the agent. */
const ARIA_SNAPSHOT_TIMEOUT_MS = 10_000;
/** The visible text handed to the expectation check: a short read, cut to this many characters (see `DriverSnapshot.pageText`). */
const PAGE_TEXT_TIMEOUT_MS = 3000;
const MAX_PAGE_TEXT_CHARS = 1500;

// Fixed text run in the page to list visible links. It is ours, not model output (X-28).
const VISIBLE_LINKS_SCRIPT = `elements => elements
  .filter(element => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden')
  .map(element => element.href)`;

export interface PlaywrightDriverOptions {
  readonly browser: PwBrowser;
  readonly guard: UrlGuard;
  /** The base URL of the run: `expect_url` compares against it. */
  readonly baseUrl: string;
  /** Folder of the run where screenshots are written. It must exist. */
  readonly evidenceDir: string;
  /**
   * A visible window (X-66): it opens maximized and the page uses the whole window (no fixed viewport). A headless
   * run, the default, keeps the fixed 1280x800 viewport so images and results stay comparable between runs.
   */
  readonly headed?: boolean;
}

/** A fixed viewport for headless runs. */
const HEADLESS_VIEWPORT = { width: 1280, height: 800 } as const;
/** Maximizing is a nicety: it never holds a run for longer than this. */
const MAXIMIZE_TIMEOUT_MS = 3000;

interface BlockEvent {
  readonly host: string;
  /** True when the blocked request was the main page navigating. */
  readonly isNavigation: boolean;
  /** Why, in Spanish and naming the host: what the runner reports to the person. */
  readonly message: string;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const collapse = (text: string) => text.replace(/\s+/g, " ").trim();
const clip = (text: string, max = MAX_OBSERVED_CHARS) => (text.length > max ? `${text.slice(0, max)}...` : text);
const firstLine = (error: unknown): string => clip((error instanceof Error ? error.message : "Unexpected error.").split("\n")[0] ?? "");

function hostOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/[^\w.-]/g, "?").slice(0, 80);
  } catch {
    return "(invalid)";
  }
}

const genericBlockMessage = (host: string) => `Se bloqueó la navegación a «${host}» porque no está permitida.`;

/**
 * Best effort (X-66): the launcher already asks for `--start-maximized`, and this maximizes the window through the
 * DevTools protocol in case the flag was not honoured. It never throws, never waits more than a moment, and does
 * nothing when the browser has no CDP support (a minimal or fake browser): a run goes on in the default window.
 */
async function maximizeWindow(context: PwContext, page: PwPage): Promise<void> {
  if (context.newCDPSession === undefined) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let session: PwCdpSession | undefined;
  try {
    const attempt = (async () => {
      session = await context.newCDPSession!(page);
      const target = (await session.send("Browser.getWindowForTarget")) as { windowId?: unknown } | undefined;
      if (typeof target?.windowId !== "number") return;
      await session.send("Browser.setWindowBounds", { windowId: target.windowId, bounds: { windowState: "maximized" } });
    })();
    attempt.catch(() => undefined);
    await Promise.race([attempt, new Promise<void>((resolve) => (timer = setTimeout(resolve, MAXIMIZE_TIMEOUT_MS)))]);
  } catch {
    // Not maximized: the window keeps the size it has.
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    session?.detach?.().catch(() => undefined);
  }
}

export function createPlaywrightDriver(options: PlaywrightDriverOptions): BrowserDriver {
  const { browser, guard, baseUrl, evidenceDir, headed = false } = options;
  const blocks: BlockEvent[] = [];
  let context: PwContext | undefined;
  let page: PwPage | undefined;
  let closed = false;
  let screenshots = 0;
  /** Set by a step that can change the page: the next observation waits for the network to settle first (X-71). */
  let needsSettle = false;

  // Blocks the runner has already been told about. A popup or a late redirect is blocked between two steps, so
  // what counts is everything not yet reported, not only what happened during the current call.
  let reported = 0;

  const blockedResult = (): DriverResult | undefined => {
    const navigation = blocks.slice(reported).find((event) => event.isNavigation);
    reported = blocks.length;
    return navigation === undefined ? undefined : { ok: false, kind: "blocked_navigation", observed: navigation.message };
  };

  async function createContext(): Promise<PwPage> {
    const created = await browser.newContext({
      acceptDownloads: false, // X-29: no downloads
      serviceWorkers: "block", // a service worker could answer requests the route below never sees
      permissions: [], // X-17: no permission is granted
      viewport: headed ? null : HEADLESS_VIEWPORT,
      ignoreHTTPSErrors: false,
    });
    context = created;

    // X-25, X-26: every request, subresources and redirects included, is checked: the shape, the addresses of its
    // host and, for the main frame in open mode, that it stays on the typed site.
    await created.route("**/*", async (route) => {
      const request = route.request();
      const isMainFrame = request.isNavigationRequest() && request.frame().parentFrame() === null;
      const verdict = await (isMainFrame ? guard.checkNavigation(request.url()) : guard.check(request.url())).catch(() => undefined);
      try {
        if (verdict?.ok === true) {
          await route.continue();
          return;
        }
        const host = hostOf(request.url());
        blocks.push({ host, isNavigation: isMainFrame, message: verdict?.message ?? genericBlockMessage(host) });
        await route.abort("blockedbyclient");
      } catch {
        // The page was closed while the request was in flight: nothing left to answer.
      }
    });

    const main = await created.newPage();
    page = main;
    if (headed) await maximizeWindow(created, main);
    // X-29: a window opened by the page is closed at once, and counts as a blocked navigation.
    created.on("page", (opened) => {
      if (opened === main) return;
      blocks.push({ host: "(new window)", isNavigation: true, message: "Se cerró una ventana nueva que abrió la página: no se permiten ventanas emergentes." });
      opened.close().catch(() => undefined);
    });
    main.on("framenavigated", (frame) => {
      if (frame.parentFrame() !== null) return;
      const url = frame.url();
      // data:, file:, javascript: and other schemes never go through the network route above.
      if (url === "about:blank" || url === "") return;
      const verdict = guard.checkShape(url);
      if (!verdict.ok) {
        blocks.push({ host: hostOf(url), isNavigation: true, message: verdict.message });
        main.goto("about:blank", { timeout: 5000, waitUntil: "domcontentloaded" }).catch(() => undefined);
      }
    });
    // X-29: no upload (the chooser is never answered) and no download (acceptDownloads is off).
    main.on("filechooser", () => undefined);
    main.on("download", () => undefined);
    return main;
  }

  async function ensurePage(): Promise<PwPage> {
    if (closed) throw new Error("The browser is closed.");
    return page ?? createContext();
  }

  async function disposeContext(): Promise<void> {
    const current = context;
    context = undefined;
    page = undefined;
    if (current !== undefined) {
      await Promise.race([current.close().catch(() => undefined), sleep(CLOSE_STEP_TIMEOUT_MS)]);
    }
  }

  /**
   * Exact, case-sensitive match, as the exported spec does; a name cut by the observation (ends with …) matches by
   * prefix. A check without an index looks at the first match: a text that appears in several places is still shown.
   */
  const locatorFor = (target: Target, current: PwPage, isCheck = false): PwLocator => {
    const { text, exact } = targetMatcher(target);
    const found =
      "role" in target
        ? current.getByRole(target.role, { name: text, exact })
        : "label" in target
          ? current.getByLabel(text, { exact })
          : current.getByText(text, { exact });
    if (target.index !== undefined) return found.nth(target.index);
    return isCheck ? found.first() : found;
  };

  /** After any step: a page that ended on a host that is not allowed is sent away and reported (X-26). */
  async function afterStep(current: PwPage): Promise<DriverResult | undefined> {
    const url = current.url();
    if (url !== "" && url !== "about:blank") {
      const verdict = guard.checkShape(url);
      if (!verdict.ok) {
        blocks.push({ host: hostOf(url), isNavigation: true, message: verdict.message });
        await current.goto("about:blank", { timeout: 5000, waitUntil: "domcontentloaded" }).catch(() => undefined);
      }
    }
    return blockedResult();
  }

  /** Maps a Playwright failure to the port's kinds. */
  function failureOf(error: unknown, isCheck: boolean): DriverResult {
    const name = error instanceof Error ? error.name : "";
    const message = firstLine(error);
    if (/strict mode violation/i.test(message)) {
      const matches = /resolved to (\d+) elements/i.exec(message)?.[1];
      return {
        ok: false,
        kind: "error",
        observed:
          matches === undefined
            ? "The target matches more than one element on the page. Add an index to choose one."
            : `The target matches ${matches} elements on the page. Add an index from 0 to ${Number(matches) - 1} to choose one.`,
      };
    }
    if (name === "TimeoutError") {
      return isCheck
        ? { ok: false, kind: "check_failed", observed: "The check did not hold within the time limit." }
        : { ok: false, kind: "target_not_found", observed: "The target was not found or could not be used within the time limit." };
    }
    return { ok: false, kind: "error", observed: message };
  }

  async function poll(deadline: number, attempt: () => Promise<boolean>): Promise<boolean> {
    for (;;) {
      if (await attempt()) return true;
      if (Date.now() + POLL_INTERVAL_MS >= deadline) return false;
      await sleep(POLL_INTERVAL_MS);
    }
  }

  /** Reads the page with our fixed script (X-68). A page that cannot be read gives nothing, never an error. */
  async function scanPage(current: PwPage): Promise<PageScan | undefined> {
    try {
      return parseScan(await current.evaluate(PAGE_SCAN_SCRIPT));
    } catch {
      return undefined;
    }
  }

  /**
   * The text a person sees on the page, one piece per line, without repeats, cut to 1,500 characters. Only for the
   * expectation check (the plain text a page shows, such as a title in a `span`). A page that cannot be read gives "".
   */
  async function readPageText(current: PwPage): Promise<string> {
    try {
      const raw = await current.locator("body").innerText({ timeout: PAGE_TEXT_TIMEOUT_MS });
      const seen = new Set<string>();
      const lines: string[] = [];
      let used = 0;
      for (const piece of raw.split("\n")) {
        const line = collapse(piece);
        if (line === "" || seen.has(line)) continue;
        if (used + line.length + 1 > MAX_PAGE_TEXT_CHARS) break;
        seen.add(line);
        lines.push(line);
        used += line.length + 1;
      }
      return lines.join("\n");
    } catch {
      return "";
    }
  }

  /**
   * A click (X-68). The target the agent asked for is tried first, with most of the time; if it is not there, the same
   * name is looked for in the other ways a page can name a clickable thing, in this order, and the first that works
   * wins:
   *
   *   1. the requested role and name (or text, or label)
   *   2. the other link-like roles with that name: link, button, menuitem (a model that sees "Logout" in a menu may
   *      call it a button when the page made it a link)
   *   3. the visible text, 4. the label (this also covers `aria-label`), 5. the `title` attribute
   *   6. for a text target only: the text normalized (trimmed, NFKC, "×", "✕" and "x" alike) among the visible elements
   *      that have no role, clicked at a point the adapter found
   *
   * There is no CSS or XPath step: the name always came from the model, and a selector built from it would break the
   * closed set of targets (X-28). Playwright's own click does the rest for every strategy: it waits until the element
   * is attached, visible, stable (a drawer that slides in is clicked once it stops), enabled and not covered, and it
   * scrolls it into view. A strategy that does not find it in its share of the time falls through to the next; a name
   * that matches several elements is a failure of the requested strategy (the agent adds an index) and is skipped for
   * the others. The answer says which strategies were tried, never more than the names of the strategies.
   */
  async function clickChain(current: PwPage, target: Target, timeoutMs: number): Promise<DriverResult> {
    const { text, exact } = targetMatcher(target);
    const pick = (locator: PwLocator): PwLocator => (target.index === undefined ? locator : locator.nth(target.index));
    const requested = "role" in target ? `role ${target.role}` : "label" in target ? "label" : "text";
    const strategies: Array<{ label: string; locator: PwLocator }> = [{ label: requested, locator: locatorFor(target, current) }];
    for (const role of LINK_LIKE_ROLES) {
      if (!("role" in target && target.role === role)) strategies.push({ label: `role ${role}`, locator: pick(current.getByRole(role, { name: text, exact })) });
    }
    if (!("text" in target)) strategies.push({ label: "text", locator: pick(current.getByText(text, { exact })) });
    if (!("label" in target)) strategies.push({ label: "label", locator: pick(current.getByLabel(text, { exact })) });
    strategies.push({ label: "title", locator: pick(current.getByTitle(text, { exact })) });

    const deadline = Date.now() + timeoutMs;
    const tried: string[] = [];
    for (const [position, strategy] of strategies.entries()) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      // A fallback that matches nothing right now is skipped at once: waiting for it would only use the time of the
      // ones that do match. (The requested strategy waits: the page may still be rendering.)
      if (position > 0 && (await strategy.locator.count().catch(() => 1)) === 0) {
        tried.push(strategy.label);
        continue;
      }
      const remaining = strategies.length - position;
      const share = position === 0 ? Math.ceil(timeoutMs * REQUESTED_SHARE) : Math.max(MIN_FALLBACK_MS, Math.floor(left / remaining));
      try {
        await strategy.locator.click({ timeout: Math.min(left, share) });
        return position === 0 ? { ok: true } : { ok: true, observed: `Strategy used: ${strategy.label} (the requested ${requested} was not found).` };
      } catch (error) {
        const timedOut = error instanceof Error && error.name === "TimeoutError";
        // The requested strategy reports its own failures as they are (a strict-mode error asks for an index).
        if (position === 0 && !timedOut) throw error;
        tried.push(timedOut ? strategy.label : `${strategy.label} (unusable)`);
      }
    }

    if ("text" in target) {
      const scan = await scanPage(current);
      const found = scan === undefined ? undefined : findClickableByText(scan.clickables, text, target.index);
      tried.push("normalized text");
      if (found !== undefined) {
        await current.mouse.click(found.x, found.y);
        return { ok: true, observed: `Clicked the visible ${found.kind} with the text "${clip(found.text, 60)}", matched after normalizing the text.` };
      }
    }
    return { ok: false, kind: "target_not_found", observed: `${NOT_FOUND_MESSAGE} Tried: ${tried.join(", ")}.` };
  }

  /**
   * `dismiss_overlay` (X-67). The strategies run in this order and stop at the first that works: Escape; a close control
   * inside the top-most dialog or overlay; an element whose class or id says close/dismiss; a click on the backdrop.
   * When a dialog was reported, "worked" means it is gone; when none was, a click on a close control counts. Nothing
   * that mentions a purchase, a payment, a deletion or an account is ever clicked (the page script skips it), and it
   * never throws: the answer is `ok`, or `target_not_found` listing what was tried.
   */
  async function dismissOverlay(current: PwPage, timeoutMs: number): Promise<DriverResult> {
    const deadline = Date.now() + timeoutMs;
    const tried: string[] = [];
    const before = await scanPage(current);
    const hadOverlay = before?.overlay === true;
    const isClosed = async (): Promise<boolean> => {
      await sleep(DISMISS_SETTLE_MS);
      const after = await scanPage(current);
      return after !== undefined && !after.overlay;
    };

    try {
      await current.keyboard.press("Escape");
      tried.push("Escape");
      if (hadOverlay && (await isClosed())) return { ok: true, observed: "Strategy used: Escape closed the dialog." };
    } catch {
      // A page that does not take the key: try the next way.
    }

    // The page may have changed after Escape: the controls are read again when a dialog was there.
    const scan = hadOverlay ? ((await scanPage(current)) ?? before) : before;
    const attempts: Array<{ label: string; point: { x: number; y: number } }> = [
      ...(scan?.controls ?? []).slice(0, MAX_CLOSE_ATTEMPTS).map((control) => ({
        label: control.how === "control" ? "a close control" : "an element marked close",
        point: control,
      })),
      ...(hadOverlay && scan?.backdrop !== undefined ? [{ label: "the backdrop", point: scan.backdrop }] : []),
    ];
    for (const attempt of attempts) {
      if (Date.now() >= deadline) break;
      try {
        await current.mouse.click(attempt.point.x, attempt.point.y);
      } catch {
        continue;
      }
      tried.push(attempt.label);
      if (!hadOverlay) return { ok: true, observed: `Strategy used: clicked ${attempt.label}.` };
      if (await isClosed()) return { ok: true, observed: `Strategy used: clicked ${attempt.label}, and the dialog closed.` };
    }
    return {
      ok: false,
      kind: "target_not_found",
      observed: `No way of closing a dialog worked (tried: ${tried.join(", ") || "nothing"}).`,
    };
  }

  async function openUrl(url: string, timeoutMs: number): Promise<DriverResult> {
    const verdict = await guard.checkNavigation(url);
    if (!verdict.ok) return { ok: false, kind: "blocked_navigation", observed: verdict.message };
    const current = await ensurePage();
    try {
      await current.goto(verdict.url.href, { timeout: timeoutMs, waitUntil: "domcontentloaded" });
    } catch (error) {
      return blockedResult() ?? { ok: false, kind: "error", observed: firstLine(error) };
    }
    await current.waitForLoadState("load", { timeout: Math.min(timeoutMs, LOAD_WAIT_MS) }).catch(() => undefined);
    needsSettle = true;
    return (await afterStep(current)) ?? { ok: true };
  }

  async function runStep(current: PwPage, step: ExecutionStep, value: string | undefined, timeoutMs: number): Promise<DriverResult> {
    const timeout = { timeout: timeoutMs };
    const deadline = Date.now() + timeoutMs;
    switch (step.action) {
      case "goto":
        // The runner opens pages itself; this keeps the port total. The guard checks it like any other request.
        return openUrl(new URL(step.url, current.url() === "about:blank" ? baseUrl : current.url()).href, timeoutMs);
      case "click":
        return clickChain(current, step.target, timeoutMs);
      case "dismiss_overlay":
        return dismissOverlay(current, timeoutMs);
      case "scroll":
        await current.mouse.wheel(0, step.direction === "down" ? SCROLL_PIXELS : -SCROLL_PIXELS);
        return { ok: true };
      case "fill":
        await locatorFor(step.target, current).fill(value ?? "", timeout);
        return { ok: true };
      case "select":
        await locatorFor(step.target, current).selectOption({ label: value ?? "" }, timeout);
        return { ok: true };
      case "press":
        await current.keyboard.press(step.key);
        return { ok: true };
      case "expect_visible":
        await locatorFor(step.target, current, true).waitFor({ state: "visible", timeout: timeoutMs });
        return { ok: true };
      case "expect_text": {
        const target = locatorFor(step.target, current, true);
        await target.waitFor({ state: "visible", timeout: timeoutMs });
        const expected = collapse(step.text);
        let observed = "";
        const held = await poll(deadline, async () => {
          observed = collapse(await target.innerText({ timeout: Math.max(deadline - Date.now(), 1) }));
          return observed.includes(expected);
        });
        return held ? { ok: true } : { ok: false, kind: "check_failed", observed: `Observed text: "${clip(observed)}"` };
      }
      case "expect_url": {
        const held = await poll(deadline, async () => urlMatches(step.url, current.url(), baseUrl));
        return held ? { ok: true } : { ok: false, kind: "check_failed", observed: `Observed URL: ${clip(current.url())}` };
      }
    }
  }

  return {
    open: async (url, { timeoutMs }) => {
      try {
        return await openUrl(url, timeoutMs);
      } catch (error) {
        return { ok: false, kind: "error", observed: firstLine(error) };
      }
    },

    async reset() {
      if (closed) return;
      // A new isolated context: no cookies, no storage, nothing from the previous case.
      await disposeContext();
      reported = blocks.length; // whatever the previous case's window did is not this case's business
      await createContext();
    },

    async snapshot(): Promise<DriverSnapshot> {
      const current = page;
      if (current === undefined) return { url: "", title: "", text: "" };
      // X-71: let a page that is still loading finish before it is described: domcontentloaded, then up to 5 s of
      // network idle, best effort (a site that never goes idle just costs the wait). Only after a step that can change
      // the page, so a quiet step does not pay for it.
      if (needsSettle) {
        needsSettle = false;
        await current.waitForLoadState("domcontentloaded", { timeout: LOAD_WAIT_MS }).catch(() => undefined);
        await current.waitForLoadState("networkidle", { timeout: NETWORK_IDLE_WAIT_MS }).catch(() => undefined);
      }
      const read = () => Promise.all([current.title(), current.locator("body").ariaSnapshot({ timeout: ARIA_SNAPSHOT_TIMEOUT_MS })]);
      let [title, raw] = await read();
      // A page that is still rendering (an empty shell first) is read again for a few seconds before it counts as empty.
      for (let waited = 0; raw.trim() === "" && waited < EMPTY_PAGE_WAIT_MS; waited += 500) {
        await sleep(500);
        [title, raw] = await read();
      }
      const url = current.url();
      const scan = await scanPage(current);
      const overlay = scan?.overlay === true;
      // The observation the model reads (X-43, X-68): interactive elements first, the search box and the navigation
      // kept, the clickables that have no role and a notice when a dialog covers the page or the page looks like a robot
      // or CAPTCHA wall or an error page, at most 7,000 characters. None of it depends on the window size.
      const clickables = scan === undefined ? [] : clickablesForObservation(scan.clickables);
      const pageText = await readPageText(current);
      return { url, title, text: buildObservation(raw, { url, title, clickables, overlay }), overlay, ...(pageText === "" ? {} : { pageText }) };
    },

    async visibleLinks() {
      const current = page;
      if (current === undefined) return [];
      const links = await current.locator("a[href]").evaluateAll(VISIBLE_LINKS_SCRIPT);
      return Array.isArray(links) ? links.filter((link): link is string => typeof link === "string").slice(0, MAX_LINKS) : [];
    },

    async perform(step, performOptions: PerformOptions) {
      try {
        const current = await ensurePage();
        let result: DriverResult;
        try {
          result = await runStep(current, step, performOptions.value, performOptions.timeoutMs);
        } catch (error) {
          result = failureOf(error, step.action.startsWith("expect_"));
        }
        // A click can start a navigation that the route aborts a moment later: let that be recorded before looking.
        if (step.action === "click" || step.action === "press" || step.action === "dismiss_overlay") {
          await sleep(SETTLE_MS);
          await current.waitForLoadState("load", { timeout: LOAD_WAIT_MS }).catch(() => undefined);
          needsSettle = true;
        }
        // A navigation the guard stopped wins over whatever the step itself reported.
        return (await afterStep(current)) ?? result;
      } catch (error) {
        return { ok: false, kind: "error", observed: firstLine(error) };
      }
    },

    async screenshot(label) {
      const current = page;
      if (current === undefined) throw new Error("There is no page to capture.");
      const safe = label.replace(/[^A-Za-z0-9_-]/g, "-").replace(/^-+/, "").slice(0, 60) || "evidence";
      screenshots += 1;
      const file = `${safe}-${screenshots}.jpg`;
      await current.screenshot({ path: join(evidenceDir, file), timeout: SCREENSHOT_TIMEOUT_MS, type: "jpeg", quality: SCREENSHOT_QUALITY, fullPage: false });
      return file;
    },

    async close() {
      if (closed) return;
      closed = true;
      await disposeContext();
      await Promise.race([browser.close().catch(() => undefined), sleep(CLOSE_STEP_TIMEOUT_MS)]);
    },
  };
}
