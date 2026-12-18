import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildTestApp, type TestApp } from "./helpers.js";

let root: string;
let distDir: string;
const open: TestApp[] = [];

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "qa-server-static-"));
  distDir = join(root, "dist");
  mkdirSync(join(distDir, "assets"), { recursive: true });
  writeFileSync(join(distDir, "index.html"), "<!doctype html><title>Agente QA</title><div id=root></div>");
  writeFileSync(join(distDir, "assets", "app.js"), "console.log('app');");
  // Outside the served directory: must never be reachable.
  writeFileSync(join(root, "secret.txt"), "TOP-SECRET");
});

afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(async () => {
  await Promise.all(open.splice(0).map(({ app }) => app.close()));
});

async function buildWithStatic(webDistDir: string | null = distDir): Promise<TestApp> {
  const testApp = await buildTestApp({ config: { webDistDir } });
  open.push(testApp);
  return testApp;
}

describe("static web build", () => {
  it("serves index.html at the root with the security headers", async () => {
    const { app } = await buildWithStatic();
    const reply = await app.inject({ method: "GET", url: "/" });
    expect(reply.statusCode).toBe(200);
    expect(reply.headers["content-type"]).toMatch(/^text\/html/);
    expect(reply.body).toContain("Agente QA");
    expect(reply.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(reply.headers["x-content-type-options"]).toBe("nosniff");
    expect(reply.headers["referrer-policy"]).toBe("no-referrer");
  });

  it("serves built assets", async () => {
    const { app } = await buildWithStatic();
    const reply = await app.inject({ method: "GET", url: "/assets/app.js" });
    expect(reply.statusCode).toBe(200);
    expect(reply.headers["content-type"]).toMatch(/javascript/);
    expect(reply.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("falls back to index.html for a client-side route", async () => {
    const { app } = await buildWithStatic();
    const reply = await app.inject({ method: "GET", url: "/revision/123" });
    expect(reply.statusCode).toBe(200);
    expect(reply.body).toContain("Agente QA");
  });

  it("answers 404 for a missing asset instead of index.html", async () => {
    const { app } = await buildWithStatic();
    const reply = await app.inject({ method: "GET", url: "/assets/missing.js" });
    expect(reply.statusCode).toBe(404);
    expect(reply.body).not.toContain("Agente QA");
  });

  it.each(["/../secret.txt", "/%2e%2e/secret.txt", "/assets/../../secret.txt", "/..%2fsecret.txt"])(
    "does not serve files outside the build directory (%s)",
    async (url) => {
      const { app } = await buildWithStatic();
      const reply = await app.inject({ method: "GET", url });
      expect(reply.body).not.toContain("TOP-SECRET");
    },
  );

  it("never answers an unknown API route with the SPA page", async () => {
    const { app } = await buildWithStatic();
    const reply = await app.inject({ method: "GET", url: "/api/unknown" });
    expect(reply.statusCode).toBe(404);
    expect(reply.headers["content-type"]).toMatch(/^application\/json/);
  });

  it("does not answer other methods on a static path", async () => {
    const { app } = await buildWithStatic();
    const reply = await app.inject({ method: "POST", url: "/", headers: { "content-type": "application/json" }, payload: "{}" });
    expect(reply.statusCode).toBe(404);
  });

  it("serves only the API when there is no web build", async () => {
    const { app } = await buildWithStatic(null);
    expect((await app.inject({ method: "GET", url: "/" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/health" })).statusCode).toBe(200);
  });
});
