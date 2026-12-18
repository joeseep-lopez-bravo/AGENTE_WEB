import { lookup } from "node:dns/promises";
import { chromium } from "playwright";
import type { HostResolver } from "./hostGuard.js";
import type { BrowserLauncher, PwBrowser } from "./playwrightDriver.js";

/**
 * The only file that imports Playwright. It starts Chromium; everything else in the server works with the
 * small interfaces of `playwrightDriver.ts`, so tests never start a browser.
 */
export const launchChromium: BrowserLauncher = async ({ headless }) => {
  // Headed by default for the person watching on the same computer (X-16), and maximized (X-66): the window opens
  // at the full size of the screen and the page uses all of it. A headless run takes no argument and keeps the fixed
  // viewport of the context. The browser runs in a throwaway profile: Playwright creates it for the launch and
  // deletes it on close.
  const browser = await chromium.launch({ headless, ...(headless ? {} : { args: ["--start-maximized"] }) });
  // The real Browser has many more members than the adapter uses; it satisfies the narrow interface structurally.
  return browser as unknown as PwBrowser;
};

/** The system resolver: every address a name has, so one private address among public ones is still refused. */
export const systemResolver: HostResolver = async (hostname) => {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
};
