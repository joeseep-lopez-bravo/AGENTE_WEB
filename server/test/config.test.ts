import { describe, expect, it } from "vitest";
import { ServerConfigError, loadServerConfig } from "../src/appConfig.js";
import { deriveServerTimeouts } from "../src/timeouts.js";
import { createLimiter } from "../src/concurrencyLimiter.js";

describe("loadServerConfig", () => {
  it("defaults to loopback, port 8787 and two concurrent reviews", () => {
    const settings = loadServerConfig({});
    expect(settings.host).toBe("127.0.0.1");
    expect(settings.port).toBe(8787);
    expect(settings.maxConcurrentReviews).toBe(2);
    expect(settings.logFailureDetail).toBe(false);
    expect(settings.webDistDir).toMatch(/web[\\/]dist$/);
  });

  it("turns the failure detail log on only for 1 or true", () => {
    expect(loadServerConfig({ LOG_FAILURE_DETAIL: "1" }).logFailureDetail).toBe(true);
    expect(loadServerConfig({ LOG_FAILURE_DETAIL: "TRUE" }).logFailureDetail).toBe(true);
    expect(loadServerConfig({ LOG_FAILURE_DETAIL: "yes" }).logFailureDetail).toBe(false);
  });

  it("reads HOST, PORT, WEB_DIST_DIR and MAX_CONCURRENT_REVIEWS", () => {
    const settings = loadServerConfig({
      HOST: "0.0.0.0",
      PORT: "9000",
      WEB_DIST_DIR: "/tmp/somewhere",
      MAX_CONCURRENT_REVIEWS: "5",
    });
    expect(settings).toMatchObject({ host: "0.0.0.0", port: 9000, webDistDir: "/tmp/somewhere", maxConcurrentReviews: 5 });
  });

  it.each([
    ["PORT", "abc"],
    ["PORT", "0"],
    ["PORT", "70000"],
    ["PORT", "80.5"],
    ["MAX_CONCURRENT_REVIEWS", "0"],
    ["MAX_CONCURRENT_REVIEWS", "-1"],
    ["MAX_CONCURRENT_REVIEWS", "x"],
  ])("rejects %s=%s with a clear message that does not echo the value", (name, value) => {
    const error = (() => {
      try {
        loadServerConfig({ [name]: value });
      } catch (thrown) {
        return thrown;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(ServerConfigError);
    expect((error as Error).message).toContain(name);
    expect((error as Error).message).not.toContain(`"${value}"`);
  });
});

describe("deriveServerTimeouts", () => {
  it("covers the worst case of the two-stage cases mode: seven ICA calls of the timeout plus a margin", () => {
    const timeouts = deriveServerTimeouts(180_000);
    for (const value of [timeouts.requestTimeout, timeouts.connectionTimeout, timeouts.keepAliveTimeout]) {
      expect(value).toBeGreaterThan(7 * 180_000);
    }
  });

  it("scales with a longer ICA timeout", () => {
    expect(deriveServerTimeouts(300_000).requestTimeout).toBeGreaterThan(7 * 300_000);
  });
});

describe("createLimiter", () => {
  it("hands out at most the configured number of slots and takes them back on release", () => {
    const limiter = createLimiter(2);
    const first = limiter.tryAcquire();
    const second = limiter.tryAcquire();
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(limiter.tryAcquire()).toBeNull();
    first?.();
    expect(limiter.tryAcquire()).not.toBeNull();
    expect(limiter.tryAcquire()).toBeNull();
  });

  it("ignores a second release of the same slot", () => {
    const limiter = createLimiter(1);
    const slot = limiter.tryAcquire();
    slot?.();
    slot?.();
    expect(limiter.tryAcquire()).not.toBeNull();
    expect(limiter.tryAcquire()).toBeNull();
  });
});
