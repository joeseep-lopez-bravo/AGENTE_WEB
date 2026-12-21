import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { linkTestData, runCases, type BrowserDriver, type RunCasesOptions, type TestCase } from "@hackaton/qa-agent";
import { createUrlGuard, parseAllowedHosts } from "../src/browser/hostGuard.js";
import { launchChromium } from "../src/browser/launchChromium.js";
import { createPlaywrightDriver } from "../src/browser/playwrightDriver.js";

/**
 * A case whose steps name their data ({{usuario}}, {{contrasena}}), against a local login page in a real Chromium (no
 * external network): the values of the panel go in by name and the case passes; a name the panel lacks is reported before
 * anything opens. The case is first written the old way (literals) and linked by the code, like a generated one.
 */

const LOGIN = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Swag Labs</title></head><body>
<form id="f">
  <input id="user-name" type="text" placeholder="Username" autocomplete="off">
  <input id="password" type="password" placeholder="Password" autocomplete="off">
  <input id="login-button" type="submit" value="Login">
</form>
<div id="err"></div>
<script>
  document.getElementById("f").addEventListener("submit", (event) => {
    event.preventDefault();
    if (document.getElementById("user-name").value === "standard_user" && document.getElementById("password").value === "secret_sauce") { location.href = "/inventory.html"; return; }
    document.getElementById("err").innerHTML = "<h3>Epic sadface: Username and password do not match any user in this service</h3>";
  });
</script></body></html>`;
const INVENTORY = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Swag Labs</title></head><body><span class="title">Products</span><a href="#x">Sauce Labs Backpack</a></body></html>`;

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

const CONTEXT = "Cuenta de prueba: standard_user con la contraseña secret_sauce.";
const generatedTheOldWay: TestCase = {
  id: "TC-001",
  title: "Acceso al catálogo mediante inicio de sesión",
  sourceRefs: [{ kind: "story" }],
  technique: "acceptance_criteria_based",
  techniqueRationale: "Flujo principal.",
  type: "positive",
  priority: "high",
  preconditions: [],
  testData: ["Usuario: standard_user", "Contraseña: secret_sauce"],
  steps: ["Introducir standard_user en Username", "Introducir secret_sauce en Password", "Pulsar Login"],
  expectedResult: 'Se muestra "Products"',
  missingInformation: [],
  assumptionIds: [],
  reviewStatus: "proposed",
};

const textbox = (name: string) => ({ role: "textbox", name });
const decisions = [
  { kind: "act", reason: "Escribo el usuario.", step: { action: "fill", advances: 1, target: textbox("Username"), value: "{{usuario}}" } },
  { kind: "act", reason: "Escribo la contraseña.", step: { action: "fill", advances: 2, target: textbox("Password"), value: "{{contrasena}}" } },
  { kind: "act", reason: "Pulso Login.", step: { action: "click", advances: 3, target: { role: "button", name: "Login" } } },
  { kind: "ready_to_check", reason: "Compruebo el catálogo.", checks: [{ action: "expect_visible", advances: 3, target: { text: "Products" } }] },
];

describe.skipIf(!available)("test data by name in a real browser (SauceDemo-like page)", () => {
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
    dir = await mkdtemp(join(tmpdir(), "named-data-"));
  }, 60_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });

  const newDriver = async (): Promise<BrowserDriver> =>
    createPlaywrightDriver({
      browser: await launchChromium({ headless: true }),
      guard: createUrlGuard(parseAllowedHosts(`127.0.0.1:${port}`), async () => ["127.0.0.1"]),
      baseUrl,
      evidenceDir: dir,
    });

  const model = () => {
    const requests: string[] = [];
    const client: RunCasesOptions["deps"]["client"] = {
      async chat(call) {
        requests.push(JSON.stringify(call.messages));
        const user = call.messages.find((message) => message.role === "user")?.content ?? "";
        const history = (JSON.parse(/<decide_input>\n([\s\S]*?)\n<\/decide_input>/.exec(user)?.[1] ?? "{}") as { history?: unknown[] }).history ?? [];
        return { content: JSON.stringify(decisions[Math.min(history.length, decisions.length - 1)]), model: "claude-sonnet-5-5", finishReason: "stop", usage: { promptTokens: 7, completionTokens: 3, totalTokens: 10 } };
      },
    };
    return { client, requests };
  };

  const run = async (testCase: TestCase, testData: Record<string, string>, client: RunCasesOptions["deps"]["client"]) =>
    runCases({
      cases: [testCase],
      driver: await newDriver(),
      deps: { client, model: "claude-sonnet-5-5", authorizedModels: [] },
      baseUrl,
      dataAuthorization: { classification: "synthetic" },
      testData,
      limits: { stepTimeoutMs: 10_000 },
    });

  it("the code links the literals to names, and the panel data run the case to a pass", async () => {
    const linked = linkTestData([generatedTheOldWay], { language: "es", corpus: CONTEXT }).cases[0]!;
    expect(linked.steps).toEqual(["Introducir {{usuario}} en Username", "Introducir {{contrasena}} en Password", "Pulsar Login"]);
    expect(linked.testData).toEqual(["usuario: standard_user", "contrasena: secret_sauce"]);
    const { client, requests } = model();
    const result = await run(linked, { usuario: "standard_user", contrasena: "secret_sauce" }, client);
    const item = result.cases[0]!;
    console.log(`verdict: ${item.verdict}\n${item.trace.map((entry) => `${entry.index}. ${entry.description} -> ${entry.status}`).join("\n")}`);
    expect(item.verdict).toBe("passed");
    expect(item.trace.map((entry) => entry.description)).toEqual(['Fill textbox "Username" with "{{usuario}}"', 'Fill textbox "Password" with "{{contrasena}}"', 'Click button "Login"', 'Expect text "Products" to be visible']);
    // The model read the names in the steps; the values went to the browser only.
    expect(requests.join("")).toContain("{{contrasena}}");
    expect(requests.join("")).not.toContain("secret_sauce");
    expect(JSON.stringify(result)).not.toContain("secret_sauce");
  }, 90_000);

  it("a name the panel does not have is reported before the browser opens, naming it", async () => {
    const linked = linkTestData([generatedTheOldWay], { language: "es", corpus: CONTEXT }).cases[0]!;
    const { client, requests } = model();
    const result = await run(linked, { usuario: "standard_user" }, client);
    const item = result.cases[0]!;
    console.log(`verdict: ${item.verdict}\nreason: ${item.reason}`);
    expect(item.verdict).toBe("blocked");
    expect(item.reason).toContain("{{contrasena}}");
    expect(item.trace).toEqual([]);
    expect(requests).toHaveLength(0);
  }, 90_000);
});
