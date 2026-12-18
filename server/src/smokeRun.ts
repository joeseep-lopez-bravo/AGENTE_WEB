import type { ChatClient } from "@hackaton/qa-agent";
import { launchChromium, systemResolver } from "./browser/launchChromium.js";
import { parseAllowedHosts } from "./browser/hostGuard.js";
import { createServer } from "./createServer.js";
import { RunsService } from "./runs/runsService.js";
import { observePage, printObservation } from "./smokeObserve.js";
import { PRODUCT, decideLocal, startFixture } from "./smokeFixtures.js";

/**
 * `npm run smoke:run`: ONE real run against the practice site, headless, with the real Chromium adapter and no ICA,
 * then a look at the observation of two big public pages. A scripted decider (a fake model that reads the real
 * observation and answers like a person following the case) drives the adaptive loop, so the result proves the
 * adapter, the loop, the grounding rule and the trace, and not a real model. It needs network access and
 * `npx playwright install chromium`.
 */
const BASE_URL = "https://www.saucedemo.com/";
const TEST_DATA = [
  { name: "username", value: "standard_user" },
  { name: "password", value: "secret_sauce" },
];

const caseOf = (id: string, title: string, steps: string[], expectedResult: string) => ({
  id,
  title,
  sourceRefs: [{ kind: "story" }],
  technique: "acceptance_criteria_based",
  techniqueRationale: "Hand-written smoke case.",
  type: "positive",
  priority: "high",
  preconditions: [],
  testData: [],
  steps,
  expectedResult,
  missingInformation: [],
  assumptionIds: [],
  reviewStatus: "proposed",
});

const CASES = [
  caseOf(
    "TC-001",
    "Open the Sauce Labs Backpack product after logging in",
    ["Log in with the user name and the password", "Open the Sauce Labs Backpack product", "Check the product page"],
    "The Sauce Labs Backpack product page is shown",
  ),
  caseOf(
    "TC-002",
    "The welcome banner is shown after logging in",
    ["Log in with the user name and the password", "Look for the banner"],
    "The text Welcome back is shown",
  ),
  // A wandering agent (X-51): valid, harmless actions that never reach the second step. The drift guard must stop it.
  caseOf(
    "TC-003",
    "Wander around the shop after logging in",
    ["Log in with the user name and the password", "Open the Sauce Labs Backpack product", "Check the product page"],
    "The Sauce Labs Backpack product page is shown",
  ),
];

type Decision = Record<string, unknown>;
const act = (reason: string, step: Decision): Decision => ({ kind: "act", reason, step });
const login = (done: number): Decision | undefined =>
  [
    act("Escribo el usuario del caso.", { action: "fill", advances: 1, target: { role: "textbox", name: "Username" }, value: "{{username}}" }),
    act("Escribo la contraseña del caso.", { action: "fill", advances: 1, target: { role: "textbox", name: "Password" }, value: "{{password}}" }),
    act("Pulso Login para entrar.", { action: "click", advances: 1, target: { role: "button", name: "Login" } }),
  ][done];

/** Reads the real observation for a link or button by (part of) its name; several matches are shown as (xN). */
function findControl(observation: string, name: string): { role: string; name: string; index?: number } | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const line = new RegExp(`^- (link|button) "([^"]*${escaped}[^"]*)"(?: \\[[^\\]]*\\])*(?: \\(x(\\d+)\\))?$`, "m").exec(observation);
  if (line === null) return undefined;
  return { role: line[1]!, name: line[2]!, ...(line[3] === undefined ? {} : { index: 0 }) };
}

/** Six harmless, distinct clicks that all claim to work on step 1: the case never moves on. */
const WANDER = ["Open Menu", "Close Menu", "View details for Sauce Labs Bike Light", "Back to products", "View details for Sauce Labs Bolt T-Shirt", "Back to products"];

/** What the fake model answers: it reads the real observation of the page and the history, like the real one would. */
function decide(caseId: string, history: number, observation: string): Decision {
  if (caseId === "TC-101" || caseId === "TC-102") return decideLocal(history);
  if (history < 3) return login(history)!;
  if (caseId === "TC-003") {
    const name = WANDER[history - 3];
    const control = name === undefined ? undefined : findControl(observation, name);
    if (control === undefined) return { kind: "cannot_continue", reason: `No encuentro «${name ?? "nada más"}» para seguir.` };
    return act(`Miro «${name}» sin acercarme al producto del caso.`, { action: "click", advances: 1, target: control });
  }
  if (caseId === "TC-002") {
    return {
      kind: "ready_to_check",
      reason: "Ya entré: compruebo el aviso de bienvenida.",
      checks: [{ action: "expect_text", advances: 2, target: { text: "Products" }, text: "Welcome back" }],
    };
  }
  if (history === 3) {
    // Reads the real list: the product may be a link or a button, and several matches are shown as (xN).
    const control = findControl(observation, "Sauce Labs Backpack");
    if (control === undefined) {
      return { kind: "cannot_continue", reason: "No veo el producto «Sauce Labs Backpack» en la página." };
    }
    return act("Abro el producto «Sauce Labs Backpack» del listado.", { action: "click", advances: 2, target: control });
  }
  return {
    kind: "ready_to_check",
    reason: "Estoy en la página del producto: compruebo que se muestra.",
    checks: [
      { action: "expect_visible", advances: 3, target: { text: "Sauce Labs Backpack" } },
      // Not in the case: the runner must refuse it (X-41).
      { action: "expect_visible", advances: 3, target: { text: "Add to cart" } },
    ],
  };
}

const modelRequests: string[] = [];
const observations: string[] = [];

const fakeModel: ChatClient = {
  async chat(request) {
    const user = request.messages.find((message) => message.role === "user")?.content ?? "";
    modelRequests.push(user);
    const input = JSON.parse(/<decide_input>\n([\s\S]*?)\n<\/decide_input>/.exec(user)?.[1] ?? "{}") as { case?: { id?: string }; history?: unknown[] };
    const observation = /<page_observation>\n([\s\S]*?)\n<\/page_observation>/.exec(user)?.[1] ?? "";
    observations.push(observation);
    const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    return { content: JSON.stringify(decide(input.case?.id ?? "", input.history?.length ?? 0, observation)), model: "fake-model", finishReason: "stop", usage };
  },
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type App = Awaited<ReturnType<typeof createServer>>;

/** The real server with the real Chromium adapter and the scripted model. */
async function startApp(policy: ReturnType<typeof parseAllowedHosts>): Promise<App> {
  const runs = new RunsService({
    allowed: policy,
    resolver: systemResolver,
    launcher: launchChromium,
    agent: { client: fakeModel, model: "fake-model", authorizedModels: [] },
  });
  const unused = async () => {
    throw new Error("not used by the smoke run");
  };
  return createServer({
    review: unused as never,
    improve: unused as never,
    verify: unused as never,
    runs,
    config: { model: "fake-model", selectableModels: ["fake-model"], icaTimeoutMs: 180_000, maxConcurrentReviews: 1, webDistDir: null },
    accessLog: () => undefined,
  });
}

/* eslint-disable @typescript-eslint/no-explicit-any */
async function waitForRun(app: App, runId: string): Promise<any> {
  let snapshot: any;
  for (let attempt = 0; attempt < 600; attempt += 1) {
    snapshot = JSON.parse((await app.inject({ method: "GET", url: `/api/runs/${runId}` })).body);
    if (snapshot.status !== "running") break;
    await sleep(500);
  }
  return snapshot;
}

function printCaseResult(result: any): void {
  console.log(`\n${result.caseId} ${result.title}: ${result.verdict} in ${result.durationMs} ms (reached ${result.reached} of ${result.totalSteps} case steps)`);
  for (const entry of result.trace) {
    console.log(`  ${entry.index}. [${entry.status}] (${entry.advances === "obstacle" ? "obstacle" : `case step ${entry.advances}`}) ${entry.description}\n       reason: ${entry.reason}${entry.observed === undefined ? "" : `\n       observed: ${entry.observed}`}`);
  }
  if (result.failure !== undefined) console.log(`  failed at step ${result.failure.stepIndex}: expected "${result.failure.expected}", observed "${result.failure.observed}"`);
  if (result.reason !== undefined) console.log(`  reason: ${result.reason}`);
}

async function main(): Promise<boolean> {
  // The setting is read like the server does: open mode by default, a list with QA_AGENT_EXEC_ALLOWED_HOSTS.
  const policy = parseAllowedHosts(process.env["QA_AGENT_EXEC_ALLOWED_HOSTS"]);
  console.log(`Host mode: ${policy.open ? "open (any public https site)" : "list"}${policy.hosts.length === 0 ? "" : `, listed: ${policy.hosts.map((entry) => entry.host).join(", ")}`}.`);
  const app = await startApp(policy);

  try {
    const startedAt = Date.now();
    const accepted = await app.inject({
      method: "POST",
      url: "/api/runs",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ baseUrl: BASE_URL, cases: CASES, testData: TEST_DATA, dataAuthorization: { classification: "synthetic" }, headed: false }),
    });
    if (accepted.statusCode !== 202) {
      console.log(`POST /api/runs answered ${accepted.statusCode}: ${accepted.body}`);
      return false;
    }
    const { runId } = JSON.parse(accepted.body) as { runId: string };

    const snapshot = await waitForRun(app, runId);
    console.log(`Run ${snapshot.status} in ${Date.now() - startedAt} ms. Exploration: ${snapshot.progress.exploration} (${snapshot.progress.pagesExplored} page(s)). Model calls: ${snapshot.result?.modelCalls}.`);
    if (snapshot.error !== undefined) console.log(`Error: ${snapshot.error}`);

    for (const result of snapshot.result?.cases ?? []) printCaseResult(result);
    const byId = (id: string) => snapshot.result?.cases.find((item: { caseId: string }) => item.caseId === id);
    const first = byId("TC-001");
    const wander = byId("TC-003");
    const okActions = (first?.trace ?? []).filter((entry: { status: string; action: string }) => entry.status === "ok" && !entry.action.startsWith("expect_")).length;

    const checks: Array<[string, boolean]> = [["the run completed", snapshot.status === "completed"]];
    checks.push(["TC-001 passed after at least 3 decided actions (login, then open a product)", first?.verdict === "passed" && okActions >= 4]);
    checks.push(["TC-001 reached step 2 by actions and the check covered step 3", first?.reached === 2 && first?.totalSteps === 3]);
    checks.push(["TC-001: the check that is not in the case was refused and did not count", (first?.trace ?? []).some((entry: { status: string }) => entry.status === "refused")]);
    checks.push(["TC-002 failed because a check did not hold", byId("TC-002")?.verdict === "failed"]);
    checks.push([
      "TC-003 (wandering) was stopped by the drift guard, kept its trace and never ran a check",
      wander?.verdict === "blocked" &&
        String(wander?.reason).includes("El agente no avanza hacia el caso") &&
        wander.trace.length >= 9 &&
        wander.reached === 1 &&
        !wander.trace.some((entry: { action: string }) => entry.action.startsWith("expect_")),
    ]);

    // X-54: every EXECUTED step of every case (ok or failed, wandering case included) has an image that is served; a
    // refused decision has none. The id comes from the live progress too.
    const isJpeg = (bytes: Buffer) => bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    const progressSteps = (snapshot.progress.cases as Array<{ caseId: string; steps: Array<{ index: number; status: string; screenshot?: string }> }>).flatMap((item) =>
      item.steps.map((step) => ({ caseId: item.caseId, ...step })),
    );
    let images = 0;
    let bytes = 0;
    let missing = 0;
    let notServed = 0;
    let refusedWithImage = 0;
    const perCase = new Map<string, { steps: number; kb: number }>();
    for (const step of progressSteps) {
      if (step.status === "refused") {
        if (step.screenshot !== undefined) refusedWithImage += 1;
        continue;
      }
      const tally = perCase.get(step.caseId) ?? { steps: 0, kb: 0 };
      tally.steps += 1;
      perCase.set(step.caseId, tally);
      if (step.screenshot === undefined) {
        missing += 1;
        continue;
      }
      const evidence = await app.inject({ method: "GET", url: `/api/runs/${runId}/evidence/${step.screenshot}` });
      if (evidence.statusCode === 200 && isJpeg(evidence.rawPayload) && evidence.headers["content-type"] === "image/jpeg") {
        images += 1;
        bytes += evidence.rawPayload.length;
        tally.kb += evidence.rawPayload.length / 1024;
      } else {
        notServed += 1;
      }
    }
    console.log(`\nImages after executed steps: ${images} served with HTTP 200 as JPEG, ${(bytes / 1024).toFixed(0)} KB in total (${(bytes / 1024 / Math.max(1, images)).toFixed(0)} KB each).`);
    for (const [caseId, tally] of perCase) console.log(`  ${caseId}: ${tally.steps} executed steps, ${tally.kb.toFixed(0)} KB`);
    checks.push(["every executed step has an image served with HTTP 200 as a JPEG", images > 0 && missing === 0 && notServed === 0]);
    checks.push(["a refused decision has no image", refusedWithImage === 0]);
    checks.push(["the wandering case (TC-003) has an image for each of its executed steps", (perCase.get("TC-003")?.steps ?? 0) >= 9 && (perCase.get("TC-003")?.kb ?? 0) > 0]);
    const failedImage: string | undefined = byId("TC-002")?.failure?.screenshot;
    checks.push(["the failure of TC-002 points at the image of its failing step", failedImage !== undefined && failedImage === byId("TC-002")?.trace.at(-1)?.screenshot]);

    const inventory = observations.find((text) => text.includes("Sauce Labs Backpack")) ?? "";
    console.log(`\nObservation of the product list (${inventory.length} characters, first 14 lines):\n${inventory.split("\n").slice(0, 14).join("\n")}`);
    checks.push(["the model read real observations (login page and product list)", observations.some((text) => text.includes('textbox "Username"')) && inventory !== ""]);
    checks.push(["exploration told the model which pages exist", modelRequests.some((request) => request.includes('"siteMap"'))]);
    checks.push(["no test data value reached the model", !modelRequests.join("\n").includes("secret_sauce") && !modelRequests.join("\n").includes("standard_user")]);
    checks.push(["no test data value is in the response", !JSON.stringify(snapshot).includes("secret_sauce")]);

    for (const [label, ok] of checks) console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
    return checks.every(([, ok]) => ok);
  } finally {
    await app.close();
  }
}

/**
 * The persistence scenarios (X-67..X-72), in a real browser against two local stores (127.0.0.1, no network): a promo
 * pop-up whose "×" is a plain div. The scripted model gives up once and must be refused; then it dismisses the overlay.
 * One store sells the product (the case passes); the other does not (the check fails honestly: `failed`, not `blocked`).
 */
async function runLocalScenarios(): Promise<boolean> {
  const selling = await startFixture([PRODUCT, "Ron Medellín"]);
  const missing = await startFixture(["Ron Medellín", "Vino Tinto Reserva"]);
  // One explicit localhost entry per port: each store gets its own server, like an operator would configure it.
  const app = await startApp(parseAllowedHosts(`*,${selling.host}`));
  const missingApp = await startApp(parseAllowedHosts(`*,${missing.host}`));
  const checks: Array<[string, boolean]> = [];
  try {
    const localCase = (id: string) =>
      caseOf(id, `Search the product ${PRODUCT} in the store`, [`Search for the product ${PRODUCT} in the search box`, `Check that the results list shows the product ${PRODUCT}`], `The results list shows the product ${PRODUCT}`);
    const run = async (target: App, baseUrl: string, id: string) => {
      const accepted = await target.inject({
        method: "POST",
        url: "/api/runs",
        headers: { "content-type": "application/json" },
        payload: JSON.stringify({ baseUrl, cases: [localCase(id)], testData: [], dataAuthorization: { classification: "synthetic" }, headed: false }),
      });
      if (accepted.statusCode !== 202) throw new Error(`POST /api/runs answered ${accepted.statusCode}: ${accepted.body}`);
      return { runId: (JSON.parse(accepted.body) as { runId: string }).runId };
    };

    console.log("\n=== Persistence scenarios on local stores ===");
    const first = await run(app, selling.url, "TC-101");
    const incident = await waitForRun(app, first.runId);
    const incidentCase = incident.result?.cases[0];
    console.log(`\nIncident (pop-up with a "×" that has no role) on ${selling.url}: run ${incident.status}`);
    if (incidentCase !== undefined) printCaseResult(incidentCase);
    const trace: Array<{ action: string; status: string; observed?: string; screenshot?: string }> = incidentCase?.trace ?? [];
    checks.push(["incident: the click by role on the × failed", trace[0]?.action === "click" && trace[0]?.status === "failed"]);
    checks.push(["incident: Escape ran and changed nothing, so the give-up that followed was REFUSED with a note", trace[1]?.action === "press" && trace[2]?.action === "give_up" && trace[2]?.status === "refused"]);
    checks.push(["incident: dismiss_overlay closed the pop-up and said which strategy it used", trace[3]?.action === "dismiss_overlay" && trace[3]?.status === "ok" && String(trace[3]?.observed).includes("Strategy used")]);
    checks.push(["incident: the agent went on, searched and the case PASSED", incidentCase?.verdict === "passed" && incidentCase?.reached >= 1]);
    checks.push(["incident: the model was told, in its history, that it wanted to give up", modelRequests.some((request) => request.includes("(wanted to give up)"))]);
    checks.push(["incident: the model read the overlay notice and the clickable × in the observation", observations.some((text) => text.includes("CLICKABLE") && text.includes('text "×"'))]);

    const second = await run(missingApp, missing.url, "TC-102");
    const absent = await waitForRun(missingApp, second.runId);
    const absentCase = absent.result?.cases[0];
    console.log(`\nMissing product on ${missing.url}: run ${absent.status}`);
    if (absentCase !== undefined) printCaseResult(absentCase);
    checks.push(["missing product: the case ended FAILED (not blocked), the check said what it did not find", absentCase?.verdict === "failed" && absentCase?.failure !== undefined]);
    checks.push(["missing product: the pop-up was still dismissed on the way", (absentCase?.trace ?? []).some((entry: { action: string; status: string }) => entry.action === "dismiss_overlay" && entry.status === "ok")]);

    const countImages = async (target: App, runId: string, entries: Array<{ status: string; screenshot?: string }>) => {
      let executed = 0;
      let served = 0;
      for (const item of entries) {
        if (item.status === "refused") continue;
        executed += 1;
        if (item.screenshot === undefined) continue;
        if ((await target.inject({ method: "GET", url: `/api/runs/${runId}/evidence/${item.screenshot}` })).statusCode === 200) served += 1;
      }
      return { executed, served };
    };
    const one = await countImages(app, first.runId, incidentCase?.trace ?? []);
    const two = await countImages(missingApp, second.runId, absentCase?.trace ?? []);
    console.log(`Images after executed steps (local scenarios): ${one.served + two.served} of ${one.executed + two.executed} served with HTTP 200.`);
    checks.push(["local scenarios: every executed step has an image served with HTTP 200", one.executed + two.executed > 0 && one.served === one.executed && two.served === two.executed]);
    checks.push(["local scenarios: no refused decision carries an image", [...(incidentCase?.trace ?? [])].every((item: { status: string; screenshot?: string }) => item.status !== "refused" || item.screenshot === undefined)]);
  } finally {
    await app.close();
    await missingApp.close();
    await selling.close();
    await missing.close();
  }
  for (const [label, ok] of checks) console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
  return checks.every(([, ok]) => ok);
}

/** The second real check: what the model would read on two big public pages. Informative: a site may block a robot. */
async function observeBigPages(): Promise<boolean> {
  let wikipediaOk = false;
  for (const url of ["https://en.wikipedia.org/wiki/Main_Page", "https://www.amazon.com/"]) {
    try {
      const report = await observePage(url);
      printObservation(report);
      if (url.includes("wikipedia")) wikipediaOk = report.opened && report.hasSearchBox && report.navigationLinks >= 3 && report.chars <= 7000;
    } catch (error) {
      console.log(`\n--- ${url}\nCould not run: ${error instanceof Error ? error.message.split("\n")[0] : "unknown error"}`);
    }
  }
  console.log(`${wikipediaOk ? "PASS" : "FAIL"}  the observation of a large page keeps the search box and the navigation within 7000 characters (Wikipedia)`);
  return wikipediaOk;
}

main()
  .then(async (ok) => {
    const local = await runLocalScenarios();
    const observed = await observeBigPages();
    process.exitCode = ok && local && observed ? 0 : 1;
  })
  .catch((error: unknown) => {
    console.error(`Smoke run could not run: ${error instanceof Error ? `${error.name}: ${error.message.split("\n")[0]}` : "unknown error"}.`);
    process.exitCode = 1;
  });
