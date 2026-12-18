import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUrlGuard, parseAllowedHosts } from "./browser/hostGuard.js";
import { launchChromium, systemResolver } from "./browser/launchChromium.js";
import { createPlaywrightDriver } from "./browser/playwrightDriver.js";

/**
 * `npm run smoke:observe [url...]`: opens real pages headless with the real adapter and prints the observation the
 * model would read (size, search box, navigation, robot-wall notice). No model, no ICA. It needs network access and
 * `npx playwright install chromium`. It proves that the observation builder keeps what the agent needs on big pages.
 */
export interface ObservationReport {
  readonly url: string;
  readonly opened: boolean;
  readonly detail: string;
  readonly finalUrl: string;
  readonly title: string;
  readonly chars: number;
  readonly hasSearchBox: boolean;
  readonly navigationLinks: number;
  readonly botWallNotice: boolean;
  readonly text: string;
}

const DEFAULT_URLS = ["https://en.wikipedia.org/wiki/Main_Page", "https://www.amazon.com/"];

export async function observePage(url: string): Promise<ObservationReport> {
  const empty = { url, finalUrl: "", title: "", chars: 0, hasSearchBox: false, navigationLinks: 0, botWallNotice: false, text: "" };
  const folder = await mkdtemp(join(tmpdir(), "qa-agent-observe-"));
  const browser = await launchChromium({ headless: true });
  const driver = createPlaywrightDriver({
    browser,
    guard: createUrlGuard(parseAllowedHosts(undefined), systemResolver, { pinnedUrl: url }),
    baseUrl: url,
    evidenceDir: folder,
  });
  try {
    const opened = await driver.open(url, { timeoutMs: 20_000 });
    if (!opened.ok) return { ...empty, opened: false, detail: `${opened.kind}: ${opened.observed ?? ""}` };
    let snapshot = await driver.snapshot();
    let detail = "opened";
    // Some sites show a "continue shopping" page first. The agent would click it with the closed actions: so does this check.
    if (snapshot.text.includes('button "Continue shopping"')) {
      const clicked = await driver.perform({ action: "click", advances: 1, target: { role: "button", name: "Continue shopping" } }, { timeoutMs: 10_000 });
      if (clicked.ok) {
        snapshot = await driver.snapshot();
        detail = 'opened; the page first asked to "Continue shopping" and the agent clicked it';
      }
    }
    const text = snapshot.text;
    const search = /SEARCH:\n((?:- .*\n?)+)/.exec(text)?.[1] ?? "";
    const navigation = /NAVIGATION:\n((?:- .*\n?)+)/.exec(text)?.[1] ?? "";
    return {
      url,
      opened: true,
      detail,
      finalUrl: snapshot.url,
      title: snapshot.title,
      chars: text.length,
      hasSearchBox: /searchbox|(textbox|combobox) "[^"]*(search|buscar)/i.test(search),
      navigationLinks: navigation.split("\n").filter((line) => /^- (link|button|menuitem|tab) /.test(line)).length,
      botWallNotice: text.includes("looks like a robot or CAPTCHA check"),
      text,
    };
  } finally {
    await driver.close();
    await rm(folder, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function printObservation(report: ObservationReport, previewLines = 28): void {
  console.log(`\n--- ${report.url}`);
  if (!report.opened) {
    console.log(`Could not open it: ${report.detail}`);
    return;
  }
  console.log(`Landed on ${report.finalUrl} (title: "${report.title}"). ${report.detail}.`);
  console.log(`Observation: ${report.chars} characters (limit 7000). Search box kept: ${report.hasSearchBox}. Navigation links kept: ${report.navigationLinks}. Robot-wall notice: ${report.botWallNotice}.`);
  console.log(report.text.split("\n").slice(0, previewLines).join("\n"));
}

if (process.argv[1]?.endsWith("smokeObserve.js")) {
  const urls = process.argv.slice(2).length > 0 ? process.argv.slice(2) : DEFAULT_URLS;
  (async () => {
    for (const url of urls) {
      try {
        printObservation(await observePage(url));
      } catch (error) {
        console.log(`\n--- ${url}\nCould not run: ${error instanceof Error ? error.message.split("\n")[0] : "unknown error"}`);
      }
    }
  })().catch(() => {
    process.exitCode = 1;
  });
}
