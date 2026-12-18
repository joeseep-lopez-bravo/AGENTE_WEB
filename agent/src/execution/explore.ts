import { MAX_EXPLORED_PAGES, MAX_SNAPSHOT_CHARS, STEP_TIMEOUT_MS, type ExplorationStatus, type PageMapEntry } from "../contract/index.js";
import type { BrowserDriver } from "./driver.js";
import { guarded } from "./guard.js";

export interface ExplorationResult {
  /** `failed` always comes with an empty map (X-09): planning goes on without it. */
  exploration: Extract<ExplorationStatus, "ok" | "failed">;
  pages: PageMapEntry[];
  /** Why it failed, short. Absent when it worked. */
  reason?: string;
}

export interface ExploreOptions {
  driver: BrowserDriver;
  baseUrl: string;
  /** Pages to read, the first included. Never more than 8. */
  maxPages?: number;
  signal?: AbortSignal | undefined;
}

const DOWNLOAD_EXTENSION = /\.(pdf|zip|gz|tgz|tar|rar|7z|exe|dmg|pkg|apk|iso|csv|xlsx?|docx?|pptx?|mp3|mp4|avi|mov)$/i;
// A link that ends a session or removes something is never followed, even though a GET should be harmless.
const STATE_CHANGING_PATH = /(log-?out|sign-?out|delete|remove)/i;
const MAX_TITLE_LENGTH = 300;
const MAX_URL_LENGTH = 2000;
const CANCELLED = "The exploration was cancelled.";

const failed = (reason: string): ExplorationResult => ({ exploration: "failed", pages: [], reason });

/** The page identity: the URL without the fragment. */
function pageKey(url: URL): string {
  return `${url.origin}${url.pathname}${url.search}`;
}

/** An http(s) URL of the app's own origin, without its fragment. */
function sameOriginUrl(link: string, from: URL, origin: string): URL | undefined {
  let url: URL;
  try {
    url = new URL(link, from);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.origin !== origin) return undefined;
  url.hash = "";
  return url;
}

/** A link worth following: same origin, not a download, not a session-ending or deleting path. */
function followable(link: string, from: URL, origin: string): URL | undefined {
  const url = sameOriginUrl(link, from, origin);
  if (url === undefined) return undefined;
  if (DOWNLOAD_EXTENSION.test(url.pathname) || STATE_CHANGING_PATH.test(url.pathname)) return undefined;
  return url;
}

/**
 * Reads the target app without changing it (X-07, X-08, X-09): opens the base URL, then follows only visible links
 * to the same origin, up to 8 pages. It never clicks a button, submits a form or types. Each page keeps a trimmed
 * accessibility snapshot of at most 6,000 characters. Never throws: any failure of the first page, or a
 * cancellation, ends as an empty map with `exploration: "failed"`.
 */
export async function exploreSite(options: ExploreOptions): Promise<ExplorationResult> {
  const { driver, signal } = options;
  const maxPages = Math.min(Math.max(options.maxPages ?? MAX_EXPLORED_PAGES, 1), MAX_EXPLORED_PAGES);

  let base: URL;
  try {
    base = new URL(options.baseUrl);
  } catch {
    return failed("The base URL is not valid.");
  }
  if (base.protocol !== "http:" && base.protocol !== "https:") return failed("Only http and https URLs can be explored.");
  base.hash = "";

  const pages: PageMapEntry[] = [];
  const visited = new Set<string>();
  const queue: URL[] = [base];
  const timeoutMs = STEP_TIMEOUT_MS;

  while (queue.length > 0 && pages.length < maxPages) {
    if (signal?.aborted) return failed(CANCELLED);
    const next = queue.shift();
    if (next === undefined || visited.has(pageKey(next))) continue;
    visited.add(pageKey(next));
    const isFirstPage = pages.length === 0;

    const opened = await guarded(() => driver.open(next.href, { timeoutMs }), { signal, timeoutMs: timeoutMs + 1000 });
    if (opened.kind === "aborted") return failed(CANCELLED);
    if (opened.kind !== "value" || !opened.value.ok) {
      if (isFirstPage) return failed("The base URL could not be opened.");
      continue;
    }

    const snapshot = await guarded(() => driver.snapshot(), { signal, timeoutMs });
    if (snapshot.kind === "aborted") return failed(CANCELLED);
    if (snapshot.kind !== "value") {
      if (isFirstPage) return failed("The first page could not be read.");
      continue;
    }

    // A redirect may land on another origin: that page is not part of the app and is never read.
    const landed = sameOriginUrl(snapshot.value.url, base, base.origin);
    if (landed === undefined || landed.href.length > MAX_URL_LENGTH) {
      if (isFirstPage) return failed("The base URL redirected outside its origin.");
      continue;
    }
    visited.add(pageKey(landed));
    pages.push({
      url: landed.href,
      title: snapshot.value.title.slice(0, MAX_TITLE_LENGTH),
      snapshot: snapshot.value.text.slice(0, MAX_SNAPSHOT_CHARS),
    });

    const links = await guarded(() => driver.visibleLinks(), { signal, timeoutMs });
    if (links.kind === "aborted") return failed(CANCELLED);
    if (links.kind !== "value") continue;
    for (const link of links.value) {
      const url = followable(link, landed, base.origin);
      if (url !== undefined && !visited.has(pageKey(url))) queue.push(url);
    }
  }

  return { exploration: "ok", pages };
}
