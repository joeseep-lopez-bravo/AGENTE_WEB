import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCases, type BrowserDriver, type RunCasesOptions, type TestCase } from "@hackaton/qa-agent";
import { createUrlGuard, parseAllowedHosts } from "../src/browser/hostGuard.js";
import { launchChromium } from "../src/browser/launchChromium.js";
import { createPlaywrightDriver } from "../src/browser/playwrightDriver.js";

/**
 * The "catálogo de productos" bug, end to end in a real Chromium on a local page that mimics SauceDemo (no external
 * network). The case expects, in Spanish prose, "Se muestra el catálogo de productos." The model proposes the literal
 * check that no page contains; the program must NOT wait for it, and must judge the expectation by meaning, accepting
 * only evidence that is really on the page. "Products" is a <span> there, as on the real site, not a heading.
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

const PRODUCTS = ["Sauce Labs Backpack", "Sauce Labs Bike Light", "Sauce Labs Bolt T-Shirt", "Sauce Labs Fleece Jacket", "Sauce Labs Onesie", "Test.allTheThings() T-Shirt (Red)"];
const INVENTORY = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Swag Labs</title></head><body>
<div class="header"><button id="menu" type="button">Open Menu</button><span class="app_logo">Swag Labs</span></div>
<span class="title">Products</span>
${PRODUCTS.map((name, index) => `<div class="item"><a href="#item-${index}">${name}</a><div>$${(9.99 + index).toFixed(2)}</div><button type="button">Add to cart</button></div>`).join("\n")}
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

const catalog: TestCase = {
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
  expectedResult: "Se muestra el catálogo de productos.",
  missingInformation: [],
  assumptionIds: [],
  reviewStatus: "proposed",
};
const quotedError: TestCase = { ...catalog, id: "TC-002", title: "Error con contraseña incorrecta", expectedResult: 'Aparece el mensaje "Epic sadface: Username and password do not match any user in this service"' };

const textbox = (name: string) => ({ role: "textbox", name });
/** The decisions a model would take on this page, in order. The last one asks to check with a literal nobody wrote on the page. */
function decisions(finalCheck: unknown) {
  return [
    { kind: "act", reason: "Escribo el usuario.", step: { action: "fill", advances: 1, target: textbox("Username"), value: "{{username}}" } },
    { kind: "act", reason: "Escribo la contraseña.", step: { action: "fill", advances: 2, target: textbox("Password"), value: "{{password}}" } },
    { kind: "act", reason: "Pulso Login.", step: { action: "click", advances: 3, target: { role: "button", name: "Login" } } },
    finalCheck,
  ];
}
const paraphrase = { kind: "ready_to_check", reason: "Compruebo el catálogo.", checks: [{ action: "expect_text", advances: 3, target: { text: "catálogo de productos" }, text: "catálogo de productos" }] };
const quotedCheck = {
  kind: "ready_to_check",
  reason: "Compruebo el mensaje.",
  checks: [{ action: "expect_text", advances: 3, target: { role: "heading", name: "Epic sadface: Username and password do not match any user in this service" }, text: "Epic sadface: Username and password do not match any user in this service" }],
};

describe.skipIf(!available)("the expectation judged by meaning, in a real browser (SauceDemo-like pages)", () => {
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
    dir = await mkdtemp(join(tmpdir(), "semantic-check-"));
  }, 60_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => (server === undefined ? resolve() : server.close(() => resolve())));
    await rm(dir, { recursive: true, force: true });
  });

  /** One browser and driver per run: `runCases` closes the driver it is given, and the driver closes its browser. */
  const newDriver = async (): Promise<BrowserDriver> =>
    createPlaywrightDriver({
      browser: await launchChromium({ headless: true }),
      guard: createUrlGuard(parseAllowedHosts(`127.0.0.1:${port}`), async () => ["127.0.0.1"]),
      baseUrl,
      evidenceDir: dir,
    });

  /** A fake model: the scripted decisions, and a judge that reads the page it is given and quotes it. */
  function model(finalCheck: unknown) {
    const verifyCalls: string[] = [];
    let decision = 0;
    const client: RunCasesOptions["deps"]["client"] = {
      async chat(call) {
        const usage = { promptTokens: 7, completionTokens: 3, totalTokens: 10 };
        if ((call.messages[0]?.content ?? "").startsWith("You are a QA engineer verifying ONE expected result")) {
          const observation = /<page_observation>\n([\s\S]*?)\n<\/page_observation>/.exec(call.messages[1]?.content ?? "")?.[1] ?? "";
          verifyCalls.push(observation);
          const error = /- (?:heading|"?)[^\n]*"(Epic sadface[^"\n]*)"/.exec(observation)?.[1];
          const reply = observation.includes('- "Products"') && observation.includes("inventory.html")
            ? { met: true, evidence: "Products", reason: 'La página muestra "Products" y la lista de productos.' }
            : { met: false, evidence: "", reason: error === undefined ? "La página no muestra el catálogo." : `La página sigue en el inicio de sesión y muestra "${error}".` };
          return { content: JSON.stringify(reply), model: "claude-sonnet-5-5", finishReason: "stop", usage };
        }
        const next = decisions(finalCheck)[Math.min(decision, 3)];
        decision += 1;
        return { content: JSON.stringify(next), model: "claude-sonnet-5-5", finishReason: "stop", usage };
      },
    };
    return { client, verifyCalls };
  }

  const run = async (testCase: TestCase, client: RunCasesOptions["deps"]["client"], password: string) =>
    runCases({
      cases: [testCase],
      driver: await newDriver(),
      deps: { client, model: "claude-sonnet-5-5", authorizedModels: [] },
      baseUrl,
      dataAuthorization: { classification: "synthetic" },
      testData: { username: "standard_user", password },
      limits: { stepTimeoutMs: 10_000 },
    });

  const show = (title: string, result: Awaited<ReturnType<typeof run>>) => {
    const item = result.cases[0]!;
    const lines = item.trace.map((entry) => `${entry.index}. ${entry.description} -> ${entry.status}${entry.verifiedBy === undefined ? "" : ` [${entry.verifiedBy}${entry.evidence ? `: ${entry.evidence}` : ""}]`}${entry.interpretation ? ` | ${entry.interpretation}` : ""}`);
    console.log(`${title}\n${lines.join("\n")}\nverdict: ${item.verdict} (${item.durationMs} ms)${item.failure ? `\nfailure.observed: ${item.failure.observed}` : ""}`);
  };

  it("TC-001: the paraphrase is not searched (no 10 s wait); the judge finds 'Products' and the case passes by interpretation", async () => {
    const { client, verifyCalls } = model(paraphrase);
    const result = await run(catalog, client, "secret_sauce");
    show("POSITIVE (inventory page)", result);
    const item = result.cases[0]!;
    expect(item.verdict).toBe("passed");
    const last = item.trace.at(-1)!;
    expect(last).toMatchObject({ action: "expect_text", status: "ok", verifiedBy: "semantic", evidence: "Products" });
    // The span "Products" is not in the observation of controls: it came from the page text the judge was given.
    expect(verifyCalls).toHaveLength(1);
    expect(verifyCalls[0]).toContain("PAGE TEXT");
    expect(verifyCalls[0]).not.toContain("secret_sauce");
    // Fail fast: the literal "catálogo de productos" never waited its 10 s.
    expect(item.durationMs).toBeLessThan(8000);
  }, 60_000);

  it("the same case on the login page with an error banner fails with a real reason, not 'did not hold within the time limit'", async () => {
    const { client } = model(paraphrase);
    const result = await run(catalog, client, "wrong_password");
    show("NEGATIVE (login page with error banner)", result);
    const item = result.cases[0]!;
    expect(item.verdict).toBe("failed");
    expect(item.failure!.expected).toBe("Se muestra el catálogo de productos.");
    expect(item.failure!.observed).toContain("Epic sadface: Username and password do not match any user in this service");
    expect(item.failure!.observed).not.toContain("did not hold within the time limit");
    expect(item.trace.at(-1)).toMatchObject({ status: "failed", verifiedBy: "semantic", evidence: "" });
  }, 60_000);

  it("a message the case quotes stays a literal check in the real browser, with no judgement", async () => {
    const { client, verifyCalls } = model(quotedCheck);
    const result = await run(quotedError, client, "wrong_password");
    show("LITERAL (quoted error message)", result);
    const item = result.cases[0]!;
    expect(item.verdict).toBe("passed");
    expect(item.trace.at(-1)).toMatchObject({ verifiedBy: "literal", status: "ok" });
    expect(verifyCalls).toHaveLength(0);
  }, 60_000);

  it("a quoted message that is NOT shown fails literally, even though a judge that agrees to anything exists", async () => {
    const { client, verifyCalls } = model(quotedCheck);
    // The right password logs in, so the quoted error never appears.
    const result = await run(quotedError, client, "secret_sauce");
    show("LITERAL MISS (quoted message not on the page)", result);
    const item = result.cases[0]!;
    expect(item.verdict).toBe("failed");
    expect(item.trace.at(-1)).toMatchObject({ verifiedBy: "literal", status: "failed" });
    expect(item.failure!.observed).toContain("The page shows: URL");
    expect(verifyCalls).toHaveLength(0);
  }, 60_000);
});
