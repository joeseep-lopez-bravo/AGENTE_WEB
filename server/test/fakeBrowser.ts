import { writeFile } from "node:fs/promises";
import type {
  BrowserLauncher,
  PwBrowser,
  PwCdpSession,
  PwContext,
  PwContextOptions,
  PwFrame,
  PwLocator,
  PwPage,
  PwRoute,
} from "../src/browser/playwrightDriver.js";

/** A tiny JPEG header (SOI + JFIF marker): enough for a file the evidence route serves back byte for byte. */
export const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

export interface FakePageContent {
  title?: string;
  aria?: string;
  links?: string[];
  /** Where a navigation to this URL really ends up (a redirect). */
  redirectTo?: string;
  /** What our fixed page script returns on this page (clickables, overlay, close controls, backdrop). */
  scan?: unknown;
}

export type ActionHook = (action: string, description: string, value?: string) => Promise<void> | void;

export class TimeoutError extends Error {
  constructor(message = "Timeout 10000ms exceeded.") {
    super(message);
    this.name = "TimeoutError";
  }
}

/**
 * A fake of Playwright's browser: no process, no network. Every request a page makes goes through the route the
 * adapter installed, exactly where the real browser would, so the allowlist can be tested end to end.
 */
export class FakeWorld {
  readonly launches: Array<{ headless: boolean }> = [];
  readonly contextOptions: PwContextOptions[] = [];
  readonly actions: string[] = [];
  readonly filled: string[] = [];
  readonly contexts: FakeContext[] = [];
  readonly blockedRequests: string[] = [];
  browserCloses = 0;
  launchError: Error | undefined;
  onAction: ActionHook | undefined;
  /** Text `innerText` returns, by locator description. */
  texts: Record<string, string> = {};
  /** What a screenshot writes. Set to undefined to write nothing. */
  screenshotBytes: Buffer | undefined = JPEG_BYTES;
  /** The options of every screenshot taken, to prove it is a viewport JPEG. */
  readonly screenshotOptions: Array<{ type: string; quality: number; fullPage: boolean }> = [];
  /** Makes the next screenshots fail with this error (a page that cannot be captured). */
  screenshotError: Error | undefined;
  /** What a CDP session does when the adapter maximizes a visible window: it works, throws, never answers, or does not exist. */
  cdp: "ok" | "throws" | "hangs" | "absent" = "ok";
  readonly cdpCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  cdpSessions = 0;
  /** Every point clicked with the mouse (a close control found by the page script) and every wheel scroll. */
  readonly mouseClicks: Array<{ x: number; y: number }> = [];
  readonly wheels: Array<{ x: number; y: number }> = [];
  /** The load states waited for, in order. */
  readonly loadStates: string[] = [];
  /** The scripts run in the page: only ever our fixed one. */
  readonly scripts: string[] = [];
  /** Replaces the page's scan for the next reads: lets a test close a pop-up after a click. */
  scanOverride: ((page: FakePage) => unknown) | undefined;
  /** Makes the page script throw (a page that cannot be read). */
  evaluateError: Error | undefined;
  /** The mouse hook: lets a test change what the page shows after a click at a point. */
  onMouseClick: ((point: { x: number; y: number }, page: FakePage) => void) | undefined;

  constructor(readonly site: Record<string, FakePageContent> = {}) {}

  readonly launcher: BrowserLauncher = async (options) => {
    this.launches.push({ headless: options.headless });
    if (this.launchError !== undefined) throw this.launchError;
    return this.createBrowser();
  };

  private createBrowser(): PwBrowser {
    return {
      newContext: async (options) => {
        this.contextOptions.push(options);
        const context = new FakeContext(this);
        this.contexts.push(context);
        return context;
      },
      close: async () => {
        this.browserCloses += 1;
      },
    };
  }

  async act(action: string, description: string, value?: string): Promise<void> {
    this.actions.push(`${action} ${description}`);
    if (value !== undefined) this.filled.push(value);
    await this.onAction?.(action, description, value);
  }

  /** One request through the context's route. Returns true when the adapter let it continue. */
  async request(context: FakeContext, url: string, isNavigation: boolean): Promise<boolean> {
    let continued = false;
    const frame: PwFrame = { url: () => url, parentFrame: () => null };
    const route: PwRoute = {
      request: () => ({ url: () => url, isNavigationRequest: () => isNavigation, frame: () => frame }),
      abort: async () => {
        this.blockedRequests.push(url);
      },
      continue: async () => {
        continued = true;
      },
    };
    await context.handler?.(route);
    return continued;
  }

  async navigate(page: FakePage, url: string): Promise<void> {
    if (url === "about:blank") {
      // A real browser never routes about:blank through the network.
      page.currentUrl = url;
      return;
    }
    let target = url;
    for (let hop = 0; hop < 5; hop += 1) {
      if (!(await this.request(page.context, target, true))) {
        throw new Error(`page.goto: net::ERR_BLOCKED_BY_CLIENT at ${target}\nCall log:\n  - navigating`);
      }
      const next = this.site[target]?.redirectTo;
      if (next === undefined) break;
      target = next;
    }
    page.currentUrl = target;
    page.emit("framenavigated", { url: () => target, parentFrame: () => null });
  }
}

export class FakeContext implements PwContext {
  handler: ((route: PwRoute) => Promise<void>) | undefined;
  readonly pages: FakePage[] = [];
  closed = false;
  private readonly pageListeners: Array<(page: PwPage) => void> = [];

  /** Present only when the world offers CDP, like a minimal browser that does not. */
  newCDPSession?: (page: PwPage) => Promise<PwCdpSession>;

  constructor(readonly world: FakeWorld) {
    if (world.cdp === "absent") return;
    this.newCDPSession = async () => {
      world.cdpSessions += 1;
      if (world.cdp === "throws") throw new Error("CDP is not available");
      return {
        send: async (method, params) => {
          world.cdpCalls.push(params === undefined ? { method } : { method, params });
          if (world.cdp === "hangs") return new Promise<never>(() => undefined);
          return method === "Browser.getWindowForTarget" ? { windowId: 7, bounds: {} } : {};
        },
        detach: async () => undefined,
      };
    };
  }

  async route(_url: string, handler: (route: PwRoute) => Promise<void>): Promise<void> {
    this.handler = handler;
  }

  async newPage(): Promise<PwPage> {
    return this.addPage();
  }

  on(_event: "page", handler: (page: PwPage) => void): void {
    this.pageListeners.push(handler);
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  /** A window opened by the page (target=_blank, window.open). */
  openPopup(url: string): FakePage {
    const popup = this.addPage();
    popup.currentUrl = url;
    return popup;
  }

  private addPage(): FakePage {
    const page = new FakePage(this);
    this.pages.push(page);
    for (const listener of this.pageListeners) listener(page);
    return page;
  }
}

type Listener = (arg?: never) => void;

export class FakePage implements PwPage {
  currentUrl = "about:blank";
  closed = false;
  private readonly listeners = new Map<string, Listener[]>();
  readonly keyboard = { press: async (key: string) => this.context.world.act("press", key) };
  readonly mouse = {
    wheel: async (x: number, y: number) => {
      this.world.wheels.push({ x, y });
    },
    click: async (x: number, y: number) => {
      this.world.mouseClicks.push({ x, y });
      this.world.onMouseClick?.({ x, y }, this);
    },
  };

  constructor(readonly context: FakeContext) {}

  private get world() {
    return this.context.world;
  }

  async goto(url: string): Promise<unknown> {
    await this.world.navigate(this, url);
    return undefined;
  }

  async waitForLoadState(state: string): Promise<unknown> {
    this.world.loadStates.push(state);
    return undefined;
  }

  async evaluate(script: string): Promise<unknown> {
    this.world.scripts.push(script);
    if (this.world.evaluateError !== undefined) throw this.world.evaluateError;
    if (this.world.scanOverride !== undefined) return this.world.scanOverride(this);
    return this.world.site[this.currentUrl]?.scan ?? { overlay: false, clickables: [], controls: [], backdrop: null };
  }

  url(): string {
    return this.currentUrl;
  }

  async title(): Promise<string> {
    return this.world.site[this.currentUrl]?.title ?? "";
  }

  locator(selector: string): PwLocator {
    return this.locatorFor(selector);
  }

  getByRole(role: string, options: { name: string; exact: boolean }): PwLocator {
    return this.locatorFor(`${role}:${options.name}${options.exact ? "" : "~"}`);
  }

  getByLabel(text: string, options: { exact: boolean }): PwLocator {
    return this.locatorFor(`label:${text}${options.exact ? "" : "~"}`);
  }

  getByText(text: string, options: { exact: boolean }): PwLocator {
    return this.locatorFor(`text:${text}${options.exact ? "" : "~"}`);
  }

  getByTitle(text: string, options: { exact: boolean }): PwLocator {
    return this.locatorFor(`title:${text}${options.exact ? "" : "~"}`);
  }

  async screenshot(options: { path: string; type: "jpeg"; quality: number; fullPage: false }): Promise<unknown> {
    this.world.screenshotOptions.push({ type: options.type, quality: options.quality, fullPage: options.fullPage });
    if (this.world.screenshotError !== undefined) throw this.world.screenshotError;
    if (this.world.screenshotBytes !== undefined) await writeFile(options.path, this.world.screenshotBytes);
    return undefined;
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  on(event: "framenavigated", handler: (frame: PwFrame) => void): void;
  on(event: "filechooser" | "download", handler: () => void): void;
  on(event: string, handler: (arg: never) => void): void {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), handler as Listener]);
  }

  emit(event: string, arg?: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) (listener as (value: unknown) => void)(arg);
  }

  hasListener(event: string): boolean {
    return (this.listeners.get(event)?.length ?? 0) > 0;
  }

  private locatorFor(description: string): PwLocator {
    const world = this.world;
    const page = this;
    return {
      click: async () => world.act("click", description),
      fill: async (value) => world.act("fill", description, value),
      selectOption: async (values) => world.act("select", description, values.label),
      waitFor: async () => world.act("waitFor", description),
      innerText: async () => {
        await world.act("innerText", description);
        return world.texts[description] ?? "";
      },
      ariaSnapshot: async () => world.site[page.currentUrl]?.aria ?? "",
      evaluateAll: async () => world.site[page.currentUrl]?.links ?? [],
      // The fake has one match per description: every strategy "is there", so a test decides what a click does.
      count: async () => 1,
      nth: (index) => this.locatorFor(`${description}#${index}`),
      // The fake has one match per description, so the first match is the same locator.
      first: () => this.locatorFor(description),
    };
  }
}
