import type { ExecutionStep } from "../contract/index.js";

/**
 * The port between the agent and a real browser (X-10). The agent has no browser dependency: the local server
 * provides an adapter (Playwright today) and the tests provide a fake. The port is small on purpose.
 *
 * Contract for an adapter:
 * - One driver is one isolated browser context for one run: no stored cookies, no downloads, no permissions (X-17).
 * - Navigation to a host that is not allowed, including redirects, is aborted and reported as
 *   `blocked_navigation` (X-26). The runner also refuses cross-origin `goto` steps before calling the driver.
 * - Targets resolve with an exact, case-sensitive match: role+name = getByRole(role, { name, exact: true }),
 *   label = getByLabel(label, { exact: true }), text = getByText(text, { exact: true }). A name that ends with the
 *   truncation mark "…" (see `targetMatcher`) matches by prefix, and `target.index` picks one match: `.nth(index)`.
 * - `snapshot()` returns the observation the model reads: `buildObservation(ariaSnapshot, { url, title, clickables,
 *   overlay })`, at most 7,000 characters, with the search box and the navigation kept on large pages (X-43). The
 *   adapter waits for a page that is still loading (up to 5 s) before it reads (X-71) and collects, with a fixed
 *   script of its own, the visible elements that have no role but a short text or alt text (`clickables`, X-68) and
 *   whether a dialog or overlay covers the page (`overlay`). The observation never depends on the window size.
 * - `dismiss_overlay` (X-67): the adapter, not the model, tries in order Escape; a visible close control (close word in
 *   its name, label, alt, title or text) inside the top-most dialog or overlay; the same for elements whose class or
 *   id contains "close" or "dismiss"; a click on the backdrop. It never clicks something the deny-list of X-48
 *   matches, reports the strategy used in `observed`, and answers `target_not_found` when none worked. `scroll`
 *   moves one screen up or down.
 * - `expect_*` steps are decided by the driver and reported through the result, never thrown:
 *   expect_visible = the target is visible; expect_text = the target's text contains the expected text;
 *   expect_url = `urlMatches(step.url, currentUrl, baseUrl)`. A check without an `index` looks at the first match
 *   (`.first()`): a text shown in several places still holds. A check that does not hold is `check_failed`
 *   with `observed` (what the page showed). The runner turns those results into the verdict.
 * - A target that cannot be found for a non-check step is `target_not_found`. Never hang: respect `timeoutMs`.
 * - Methods must not throw for expected outcomes. If one throws anyway, the runner treats it as `error`.
 */

export type DriverFailureKind = "target_not_found" | "check_failed" | "blocked_navigation" | "error";

export type DriverResult =
  | {
      ok: true;
      /** What happened, short: the way `dismiss_overlay` closed the pop-up (X-67). The runner records it in the trace. */
      observed?: string;
    }
  | {
      ok: false;
      kind: DriverFailureKind;
      /** What the page showed or what went wrong, short. Never test data values. */
      observed?: string;
    };

/** The current page as the model reads it: the observation text (URL, title, dialogs, search, navigation, content). */
export interface DriverSnapshot {
  url: string;
  title: string;
  text: string;
  /** True when a modal dialog or overlay seems to cover the page (X-68). The text carries the same notice for the model. */
  overlay?: boolean;
  /**
   * The visible text of the page, one piece per line, at most 1,500 characters (the `innerText` of the body, so what a
   * person sees, not hidden elements). It is NOT part of the observation the model decides with (that one lists the
   * interactive elements and headings); it is only given to the expectation check, which needs the plain text a page
   * shows ("Products" is a `span` on many pages, not a heading). Optional: an adapter that cannot read it omits it.
   */
  pageText?: string;
}

export interface PerformOptions {
  /** The final value of a `fill` or `select` step: a literal, or the test data that replaced a placeholder. */
  value?: string;
  /** The step must end within this time (10 s). */
  timeoutMs: number;
}

export interface BrowserDriver {
  /** Navigates to an absolute URL. `blocked_navigation` when the host is not allowed, `error` when unreachable. */
  open(url: string, options: { timeoutMs: number }): Promise<DriverResult>;
  /** Clears cookies and storage and leaves the current page, so each case starts from a clean session. */
  reset(): Promise<void>;
  snapshot(): Promise<DriverSnapshot>;
  /** Absolute URLs of the links currently visible on the page. The runner filters by origin. */
  visibleLinks(): Promise<string[]>;
  /** Performs one step. For `fill` and `select` use `options.value` (resolved) and ignore `step.value` (a placeholder). */
  perform(step: ExecutionStep, options: PerformOptions): Promise<DriverResult>;
  /**
   * Saves an image of the visible viewport and returns its evidence id (a file name). The runner calls it after EVERY
   * executed step (X-54), skips it when the run was cancelled, and never lets it change the step's result: a throw or a
   * timeout just means the step has no image (X-55). Evidence stays local; no model sees it.
   */
  screenshot(label: string): Promise<string>;
  /** Closes the browser. Idempotent. */
  close(): Promise<void>;
}
