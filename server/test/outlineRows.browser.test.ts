import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deriveFromGherkin, runCases, type BrowserDriver, type GherkinCase, type RunCasesOptions, type RunEvent, type TestCase } from "@hackaton/qa-agent";
import { createUrlGuard, parseAllowedHosts } from "../src/browser/hostGuard.js";
import { launchChromium } from "../src/browser/launchChromium.js";
import { createPlaywrightDriver } from "../src/browser/playwrightDriver.js";

/**
 * A Scenario Outline in a real Chromium, on a local login page whose behaviour depends on the credentials (no external
 * network). Three rows: a valid login whose expectation is "Products", an invalid login whose expectation is the error
 * message, and a row with an empty password, which must be blocked without opening the browser (G-14, AC-G9).
 */

const LOGIN = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Swag Labs</title></head><body>
<div class="login_logo">Swag Labs</div>
<form id="f">
  <input id="user-name" type="text" placeholder="Username" autocomplete="off">
  <input id="password" type="password" placeholder="Password" autocomplete="off">
  <input id="login-button" type="submit" value="Login">
</form>
<div id="err"></div>
<script>
  document.getElementById("f").addEventListener("submit", (event) => {
    event.preventDefault();
    const user = document.getElementById("user-name").value;
    const pass = document.getElementById("password").value;
    if (user === "standard_user" && pass === "secret_sauce") { location.href = "/inventory.html"; return; }
    document.getElementById("err").innerHTML = "<h3>Epic sadface: Username and password do not match any user in this service</h3>";
  });
</script></body></html>`;
const INVENTORY = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Swag Labs</title></head><body>
<div class="header"><button id="menu" type="button">Open Menu</button><span class="app_logo">Swag Labs</span></div>
<span class="title">Products</span>
<div class="item"><a href="#item-0">Sauce Labs Backpack</a><button type="button">Add to cart</button></div>
</body></html>`;

async function chromiumAvailable(): Promise<boolean> {
  try {
    const browser = await launchChromium({ headless: true });
    await browser.close();
    return true;
  } catch {
    return false;
  }
}
const available = await chromiumAvailable();

const ERROR = "Epic sadface: Username and password do not match any user in this service";
const gherkin: GherkinCase = {
  given: ["la página de inicio de sesión está abierta"],
  when: ["el usuario inicia sesión con <usuario> y <clave>"],
  then: ['la página muestra "<mensaje>"'],
  examples: {
    columns: ["usuario", "clave", "mensaje"],
    rows: [
      ["standard_user", "secret_sauce", "Products"],
      ["standard_user", "contraseña_equivocada", ERROR],
      ["standard_user", "", "Products"],
    ],
  },
};
const outline: TestCase = {
  id: "TC-001",
  title: "Inicio de sesión con varias cuentas",
  sourceRefs: [{ kind: "story" }],
  technique: "decision_table",
  techniqueRationale: "Cada fila es una combinación de datos.",
  type: "positive",
  priority: "high",
  ...deriveFromGherkin(gherkin),
  missingInformation: [],
  assumptionIds: [],
  reviewStatus: "proposed",
  gherkin,
};

const textbox = (name: string) => ({ role: "textbox", name });
/** What a model would do on this page: type, type, press Login, then ask to check something it cannot know (the table holds it). */
const decisions = [
  { kind: "act", reason: "Escribo el usuario.", step: { action: "fill", advances: 1, target: textbox("Username"), value: "{{usuario}}" } },
  { kind: "act", reason: "Escribo la clave.", step: { action: "fill", advances: 1, target: textbox("Password"), value: "{{clave}}" } },
  { kind: "act", reason: "Pulso Login.", step: { action: "click", advances: 1, target: { role: "button", name: "Login" } } },
  { kind: "ready_to_check", reason: "Compruebo el resultado.", checks: [{ action: "expect_text", advances: 1, target: { text: "Elemento inexistente" }, text: "Elemento inexistente" }] },
];

describe.skipIf(!available)("a Scenario Outline in a real browser (SauceDemo-like pages)", () => {
  let server: Server;
  let baseUrl = "";
  let dir = "";
  let port = 0;

  beforeAll(async () => {
    server = createServer((request, response) => {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(request.url?.startsWith("/inventory.html") ? INVENTORY : LOGIN);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}/`;
    dir = await mkdtemp(join(tmpdir(), "outline-rows-"));
  }, 60_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => (server === undefined ? resolve() : server.close(() => resolve())));
    await rm(dir, { recursive: true, force: true });
  });

  const newDriver = async (): Promise<BrowserDriver> =>
    createPlaywrightDriver({
      browser: await launchChromium({ headless: true }),
      guard: createUrlGuard(parseAllowedHosts(`127.0.0.1:${port}`), async () => ["127.0.0.1"]),
      baseUrl,
      evidenceDir: dir,
    });

  function model() {
    const requests: string[] = [];
    const client: RunCasesOptions["deps"]["client"] = {
      async chat(call) {
        requests.push(JSON.stringify(call.messages));
        const user = call.messages.find((message) => message.role === "user")?.content ?? "";
        const history = (JSON.parse(/<decide_input>\n([\s\S]*?)\n<\/decide_input>/.exec(user)?.[1] ?? "{}") as { history?: unknown[] }).history ?? [];
        const next = decisions[Math.min(history.length, decisions.length - 1)];
        return { content: JSON.stringify(next), model: "claude-sonnet-5-5", finishReason: "stop", usage: { promptTokens: 7, completionTokens: 3, totalTokens: 10 } };
      },
    };
    return { client, requests };
  }

  it("row 1 passes on the inventory, row 2 passes because the error message IS its expectation, row 3 is blocked without running", async () => {
    const { client, requests } = model();
    const events: RunEvent[] = [];
    const result = await runCases({
      cases: [outline],
      driver: await newDriver(),
      deps: { client, model: "claude-sonnet-5-5", authorizedModels: [] },
      baseUrl,
      dataAuthorization: { classification: "synthetic" },
      onEvent: (event) => void events.push(event),
      limits: { stepTimeoutMs: 10_000 },
    });

    const item = result.cases[0]!;
    const lines = item.rows!.map((row) => `Ejemplo ${row.index} de ${row.total}: ${row.verdict}${row.reason === undefined ? "" : ` (${row.reason})`} | ${row.trace.map((entry) => `${entry.action}:${entry.status}${entry.verifiedBy === undefined ? "" : `[${entry.verifiedBy}]`}`).join(" ")}`);
    console.log(`${lines.join("\n")}\ncase verdict: ${item.verdict} - ${item.reason ?? ""}`);

    expect(item.rows!.map((row) => row.verdict)).toEqual(["passed", "passed", "blocked"]);
    expect(item.rows![2]).toMatchObject({ reason: "falta el dato clave", trace: [] });
    expect(item.verdict).toBe("blocked");
    expect(item.reason).toBe("Ejemplo 3 de 3: falta el dato clave");
    // Row 1 looked for "Products" and row 2 for the error text, both literally, in the real page.
    const checked = (index: number) => item.rows![index]!.trace.filter((entry) => entry.step?.action === "expect_visible" && entry.status === "ok").map((entry) => entry.description);
    expect(checked(0)).toEqual(['Expect text "Products" to be visible']);
    expect(checked(1)).toEqual([`Expect text "${ERROR}" to be visible`]);
    // The values reached the browser and nowhere else.
    for (const value of ["secret_sauce", "contraseña_equivocada"]) {
      expect(JSON.stringify(requests)).not.toContain(value);
      expect(JSON.stringify(events)).not.toContain(value);
      expect(JSON.stringify(result)).not.toContain(value);
    }
    expect(events.filter((event) => event.type === "row_started")).toHaveLength(3);
  }, 90_000);

  it("a wrong expectation on a row fails the whole case, with the page that was really shown", async () => {
    const wrong: TestCase = { ...outline, gherkin: { ...gherkin, examples: { columns: gherkin.examples!.columns, rows: [["standard_user", "contraseña_equivocada", "Products"]] } } };
    const { client } = model();
    const result = await runCases({
      cases: [wrong],
      driver: await newDriver(),
      deps: { client, model: "claude-sonnet-5-5", authorizedModels: [] },
      baseUrl,
      dataAuthorization: { classification: "synthetic" },
      limits: { stepTimeoutMs: 10_000 },
    });
    const item = result.cases[0]!;
    expect(item.verdict).toBe("failed");
    expect(item.rows![0]!.failure!.observed).toContain(ERROR);
  }, 90_000);
});
