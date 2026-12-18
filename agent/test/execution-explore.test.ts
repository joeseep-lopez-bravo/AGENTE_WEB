import { describe, expect, it } from "vitest";
import { exploreSite } from "../src/execution/index.js";
import { BASE_URL, fakeDriver } from "./execution-fixtures.js";

const origin = "https://app.example.test";

describe("exploreSite (X-07, X-08, X-09)", () => {
  it("follows only visible same-origin links and builds the page map", async () => {
    const { driver, log } = fakeDriver({
      pages: {
        [BASE_URL]: {
          title: "Home",
          text: '- link "Cart"',
          links: [
            `${origin}/cart`,
            "/about#team",
            "https://evil.example/phish",
            "https://sub.app.example.test/x",
            "http://app.example.test/insecure",
            "mailto:qa@example.test",
            "javascript:alert(1)",
            `${origin}/files/report.pdf`,
            `${origin}/logout`,
            `${origin}/cart`,
          ],
        },
        [`${origin}/cart`]: { title: "Cart", text: '- heading "Cart"' },
        [`${origin}/about`]: { title: "About", text: '- heading "About"' },
      },
    });

    const result = await exploreSite({ driver, baseUrl: BASE_URL });

    expect(result.exploration).toBe("ok");
    expect(result.pages.map((page) => page.url)).toEqual([BASE_URL, `${origin}/cart`, `${origin}/about`]);
    expect(result.pages[1]).toEqual({ url: `${origin}/cart`, title: "Cart", snapshot: '- heading "Cart"' });
    expect(log.opened).toEqual([BASE_URL, `${origin}/cart`, `${origin}/about`]);
  });

  it("never acts on the page: the only calls are open, snapshot and visibleLinks", async () => {
    const { driver, log } = fakeDriver({ pages: { [BASE_URL]: { links: [`${origin}/a`] } } });
    await exploreSite({ driver, baseUrl: BASE_URL });
    expect(log.performed).toHaveLength(0);
    expect(log.screenshots).toHaveLength(0);
  });

  it("stops at 8 pages even when the site has more, and never goes above 8 on request", async () => {
    const links = Array.from({ length: 12 }, (_, index) => `${origin}/p${index}`);
    const pages = { [BASE_URL]: { links }, ...Object.fromEntries(links.map((url) => [url, { text: "x" }])) };

    const { driver, log } = fakeDriver({ pages });
    const result = await exploreSite({ driver, baseUrl: BASE_URL });
    expect(result.pages).toHaveLength(8);
    expect(log.opened).toHaveLength(8);

    const wide = fakeDriver({ pages });
    expect((await exploreSite({ driver: wide.driver, baseUrl: BASE_URL, maxPages: 50 })).pages).toHaveLength(8);
    const narrow = fakeDriver({ pages });
    expect((await exploreSite({ driver: narrow.driver, baseUrl: BASE_URL, maxPages: 2 })).pages).toHaveLength(2);
  });

  it("trims each snapshot to 7000 characters", async () => {
    const { driver } = fakeDriver({ pages: { [BASE_URL]: { text: "x".repeat(9000) } } });
    const result = await exploreSite({ driver, baseUrl: BASE_URL });
    expect(result.pages[0]!.snapshot).toHaveLength(7000);
  });

  it("fails with an empty map when the first page cannot be opened, and never throws", async () => {
    const unreachable = fakeDriver({ openResult: () => ({ ok: false, kind: "error", observed: "net::ERR" }) });
    expect(await exploreSite({ driver: unreachable.driver, baseUrl: BASE_URL })).toMatchObject({ exploration: "failed", pages: [] });

    const blocked = fakeDriver({ openResult: () => ({ ok: false, kind: "blocked_navigation" }) });
    expect(await exploreSite({ driver: blocked.driver, baseUrl: BASE_URL })).toMatchObject({ exploration: "failed", pages: [] });

    const unreadable = fakeDriver({ snapshotThrows: true });
    expect(await exploreSite({ driver: unreadable.driver, baseUrl: BASE_URL })).toMatchObject({ exploration: "failed", pages: [] });

    expect(await exploreSite({ driver: unreachable.driver, baseUrl: "not a url" })).toMatchObject({ exploration: "failed", pages: [] });
    expect(await exploreSite({ driver: unreachable.driver, baseUrl: "ftp://app.example.test/" })).toMatchObject({ exploration: "failed" });
  });

  it("skips a later page that fails and keeps the ones it read", async () => {
    const { driver } = fakeDriver({
      pages: { [BASE_URL]: { links: [`${origin}/broken`, `${origin}/ok`] }, [`${origin}/ok`]: { text: "ok" } },
      openResult: (url) => (url.endsWith("/broken") ? { ok: false, kind: "error" } : undefined),
    });
    const result = await exploreSite({ driver, baseUrl: BASE_URL });
    expect(result.exploration).toBe("ok");
    expect(result.pages.map((page) => page.url)).toEqual([BASE_URL, `${origin}/ok`]);
  });

  it("does not read a page where a redirect lands outside the origin", async () => {
    const { driver } = fakeDriver({
      pages: { [BASE_URL]: { links: [`${origin}/go`] } },
      redirects: { [`${origin}/go`]: "https://evil.example/landing" },
    });
    const result = await exploreSite({ driver, baseUrl: BASE_URL });
    expect(result.pages.map((page) => page.url)).toEqual([BASE_URL]);
  });

  it("ends as failed with an empty map when it is cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const { driver, log } = fakeDriver({ pages: { [BASE_URL]: {} } });
    expect(await exploreSite({ driver, baseUrl: BASE_URL, signal: controller.signal })).toMatchObject({ exploration: "failed", pages: [] });
    expect(log.opened).toHaveLength(0);
  });
});
