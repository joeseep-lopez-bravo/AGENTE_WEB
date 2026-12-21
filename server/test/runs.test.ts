import { lstat, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONTRACT_VERSION, type ChatClient } from "@hackaton/qa-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseAllowedHosts, type HostResolver } from "../src/browser/hostGuard.js";
import type { BrowserLauncher } from "../src/browser/playwrightDriver.js";
import { RunsService } from "../src/runs/runsService.js";
import { FakeWorld, JPEG_BYTES, TimeoutError } from "./fakeBrowser.js";
import { buildTestApp, deferred, jsonHeaders, type TestApp } from "./helpers.js";

const BASE = "https://www.saucedemo.com/";
const SENTINEL = "Zq7-SENTINEL-value";

const testCase = (id: string) => ({
  id,
  title: `Case ${id}`,
  sourceRefs: [{ kind: "story" }],
  technique: "acceptance_criteria_based",
  techniqueRationale: "Covers the main flow.",
  type: "positive",
  priority: "high",
  preconditions: [],
  testData: [],
  steps: ["Open the login page", "Enter the user name and the password", "Press the login button"],
  expectedResult: "The products page is shown",
  missingInformation: [],
  assumptionIds: [],
  reviewStatus: "proposed",
});

const click = (advances: number, name: string) => ({ action: "click", advances, target: { role: "button", name } });
const checkVisible = { action: "expect_visible", advances: 3, target: { text: "Products" } };
const simplePlan = [click(1, "First"), click(2, "Second"), checkVisible];

/** What the fake pages list, so the agent's actions (First, Second, Login, the fields) are on the page. */
const PAGE_ARIA = ['- button "First"', '- button "Second"', '- button "Login"', '- textbox "Username"', '- textbox "Password"', '- heading "Products"'].join("\n");

/**
 * A fake ICA that decides like a scripted agent. The hand-written steps are the actions it takes, in order, and the
 * trailing `expect_*` steps are the checks it asks for when it is ready. The step it takes is chosen by how many
 * decisions the history already holds, so each case replays the same script. The expectation check (a judgement by
 * meaning) is answered "not met" unless a test says otherwise: nothing passes for free.
 */
function fakeIca(steps: unknown[] = simplePlan, semantic: (observation: string) => { met: boolean; evidence: string; reason: string } = () => ({ met: false, evidence: "", reason: "La página no muestra el resultado esperado." })) {
  const calls: unknown[] = [];
  const isCheck = (step: unknown) => typeof (step as { action?: unknown }).action === "string" && (step as { action: string }).action.startsWith("expect_");
  const actions = steps.filter((step) => !isCheck(step));
  const checks = steps.filter(isCheck);
  const client: ChatClient = {
    async chat(request) {
      calls.push(structuredClone({ ...request, signal: undefined }));
      const usage = { promptTokens: 5, completionTokens: 2, totalTokens: 7 };
      const user = request.messages.find((message) => message.role === "user")?.content ?? "";
      if ((request.messages[0]?.content ?? "").startsWith("You are a QA engineer verifying ONE expected result")) {
        const observation = /<page_observation>\n([\s\S]*?)\n<\/page_observation>/.exec(user)?.[1] ?? "";
        return { content: JSON.stringify(semantic(observation)), model: "fake-model", finishReason: "stop", usage };
      }
      const history = (JSON.parse(/<decide_input>\n([\s\S]*?)\n<\/decide_input>/.exec(user)?.[1] ?? "{}") as { history?: unknown[] }).history ?? [];
      const decision =
        history.length < actions.length
          ? { kind: "act", reason: `Avanzo con el paso ${history.length + 1}.`, step: actions[history.length] }
          : { kind: "ready_to_check", reason: "Ya puedo comprobar el resultado.", checks };
      return { content: JSON.stringify(decision), model: "fake-model", finishReason: "stop", usage };
    },
  };
  return { client, calls };
}

const runBody = (overrides: Record<string, unknown> = {}) => ({
  baseUrl: BASE,
  cases: [testCase("TC-001")],
  dataAuthorization: { classification: "synthetic" },
  headed: false,
  ...overrides,
});

interface Harness extends TestApp {
  readonly world: FakeWorld;
  readonly runs: RunsService;
  readonly tempRoot: string;
  readonly icaCalls: unknown[];
  post(body: unknown): ReturnType<TestApp["app"]["inject"]>;
  get(id: string): Promise<{ status: number; json: any }>;
  settle(id: string): Promise<any>;
}

let tempRoot: string;
const harnesses: Harness[] = [];

async function harness(
  options: { world?: FakeWorld; resolver?: HostResolver; hosts?: string; steps?: unknown[]; selectable?: string[]; launcher?: BrowserLauncher; tokenBudget?: number } = {},
): Promise<Harness> {
  const world = options.world ?? new FakeWorld({ [BASE]: { title: "Swag Labs", aria: PAGE_ARIA } });
  const ica = fakeIca(options.steps);
  const runs = new RunsService({
    // Most tests below were written for list mode: that stays their default. Open mode is asked for with `hosts: "*"`.
    allowed: parseAllowedHosts(options.hosts ?? "www.saucedemo.com"),
    resolver: options.resolver ?? (async () => ["93.184.216.34"]),
    launcher: options.launcher ?? world.launcher,
    agent: { client: ica.client, model: "fake-model", authorizedModels: [] },
    tempRoot,
    ...(options.tokenBudget === undefined ? {} : { tokenBudget: options.tokenBudget }),
  });
  const app = await buildTestApp({
    config: options.selectable === undefined ? {} : { selectableModels: options.selectable },
    options: { runs },
  });
  const post = (body: unknown) => app.app.inject({ method: "POST", url: "/api/runs", headers: jsonHeaders, payload: JSON.stringify(body) });
  const get = async (id: string) => {
    const reply = await app.app.inject({ method: "GET", url: `/api/runs/${id}` });
    return { status: reply.statusCode, json: JSON.parse(reply.body) };
  };
  const settle = async (id: string) => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const { json } = await get(id);
      if (json.status !== "running") return json;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("the run did not finish");
  };
  const built = { ...app, world, runs, tempRoot, icaCalls: ica.calls, post, get, settle } as Harness;
  harnesses.push(built);
  return built;
}

beforeEach(async () => {
  tempRoot = await mkdtemp(join(tmpdir(), "runs-test-"));
});
afterEach(async () => {
  for (const built of harnesses.splice(0)) await built.app.close();
  await rm(tempRoot, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const startRun = async (h: Harness, body: unknown = runBody()) => {
  const reply = await h.post(body);
  expect(reply.statusCode).toBe(202);
  return JSON.parse(reply.body).runId as string;
};

describe("POST /api/runs and GET /api/runs/:id (X-18)", () => {
  it("answers 202 with an unguessable id, runs in the background and ends with a verdict from the runner", async () => {
    const h = await harness();
    const reply = await h.post(runBody());
    expect(reply.statusCode).toBe(202);
    const accepted = JSON.parse(reply.body);
    expect(accepted).toEqual({ runId: expect.stringMatching(/^[a-f0-9]{32}$/), status: "running" });
    expect(reply.headers["cache-control"]).toBe("no-store");

    const done = await h.settle(accepted.runId);
    expect(done).toMatchObject({
      runId: accepted.runId,
      status: "completed",
      model: "fake-model",
      headed: false,
      progress: { totalCases: 1, exploration: "ok", pagesExplored: 1 },
      result: { status: "completed", reviewStatus: "proposed", totals: { passed: 1, failed: 0, blocked: 0 } },
    });
    expect(done.result.reviewNotice).toContain("pending human review");
    expect(done.progress.cases[0]).toMatchObject({ caseId: "TC-001", status: "passed" });
    expect(done.progress.cases[0].steps.map((step: { status: string }) => step.status)).toEqual(["ok", "ok", "ok"]);
    expect(done.progress.cases[0].steps[0]).toMatchObject({ index: 1, description: 'Click button "First"', reason: "Avanzo con el paso 1.", advances: 1 });
    expect(done.progress.cases[0].steps[1]).toMatchObject({ advances: 2 });
    expect(done.progress.cases[0]).toMatchObject({ reached: 2, totalSteps: 3 });
    expect(done.result).toMatchObject({ tokenBudget: 400_000, budgetExhausted: false, modelCalls: 3, usage: { totalTokens: 21 } });
    expect(typeof done.finishedAt).toBe("string");
    expect(h.world.launches).toEqual([{ headless: true }]);
    expect(h.world.browserCloses).toBe(1);
  });

  it("opens a visible browser by default and a headless one only when asked", async () => {
    const h = await harness();
    const { headed: _headed, ...withoutHeaded } = runBody();
    await h.settle(await startRun(h, withoutHeaded));
    await h.settle(await startRun(h, runBody({ headed: false })));
    expect(h.world.launches).toEqual([{ headless: false }, { headless: true }]);
  });

  it("a visible run uses the whole window and maximizes it; a headless one keeps 1280x800; a failing maximize never fails the run (X-66, AC-X42)", async () => {
    const h = await harness();
    const visible = await h.settle(await startRun(h, runBody({ headed: true })));
    const visibleContexts = h.world.contextOptions.length;
    const headless = await h.settle(await startRun(h, runBody({ headed: false })));
    expect(visible.result.totals).toEqual({ passed: 1, failed: 0, blocked: 0 });
    expect(headless.result.totals).toEqual({ passed: 1, failed: 0, blocked: 0 });
    const viewports = h.world.contextOptions.map((options) => options.viewport);
    expect(viewports.slice(0, visibleContexts).every((viewport) => viewport === null)).toBe(true);
    expect(viewports.slice(visibleContexts).every((viewport) => viewport?.width === 1280 && viewport.height === 800)).toBe(true);
    expect(viewports.length).toBeGreaterThan(visibleContexts);
    // Only the visible run asked the browser to maximize (once per window it opened); the headless one never opened a DevTools session.
    expect(h.world.cdpSessions).toBe(visibleContexts);
    expect(h.world.cdpCalls.map((call) => call.method).slice(0, 2)).toEqual(["Browser.getWindowForTarget", "Browser.setWindowBounds"]);

    const broken = await harness();
    broken.world.cdp = "throws";
    const done = await broken.settle(await startRun(broken, runBody({ headed: true })));
    expect(done).toMatchObject({ status: "completed", result: { totals: { passed: 1, failed: 0, blocked: 0 } } });
    expect(broken.world.contextOptions[0]!.viewport).toBeNull();
  });

  it("shows steps as the runner's events arrive while the run is still going (X-19)", async () => {
    const h = await harness();
    const gate = deferred<void>();
    h.world.onAction = async (_action, description) => {
      if (description.includes("Second")) await gate.promise;
    };
    const id = await startRun(h);

    let during: any;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      during = (await h.get(id)).json;
      if (during.progress.cases[0].steps[0]?.status === "ok" && during.progress.cases[0].steps[1] !== undefined) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(during.status).toBe("running");
    expect(during.result).toBeUndefined();
    expect(during.progress.cases[0].status).toBe("running");
    // The steps are the ones the agent decided so far: the second is on its way, the third does not exist yet.
    expect(during.progress.cases[0].steps.map((step: { status: string }) => step.status)).toEqual(["ok", "running"]);
    expect(during.progress.cases[0].steps[0]).toMatchObject({ index: 1, description: 'Click button "First"', reason: "Avanzo con el paso 1." });
    expect(during.progress.cases[0].steps[1]).toMatchObject({ index: 2, description: 'Click button "Second"', reason: "Avanzo con el paso 2." });

    gate.resolve();
    const done = await h.settle(id);
    expect(done.progress.cases[0].steps.map((step: { status: string }) => step.status)).toEqual(["ok", "ok", "ok"]);
  });

  it("refuses a second run while one is active, then accepts again when it ends (X-14)", async () => {
    const h = await harness();
    const gate = deferred<void>();
    h.world.onAction = async (_action, description) => {
      if (description.includes("Second")) await gate.promise;
    };
    const first = await startRun(h);
    const second = await h.post(runBody());
    expect(second.statusCode).toBe(409);
    expect(JSON.parse(second.body)).toMatchObject({
      status: "failed",
      contractVersion: CONTRACT_VERSION,
      error: { code: "input_invalid", retryable: true, message: expect.stringContaining("Ya hay una ejecución en curso") },
    });
    expect(h.world.launches).toHaveLength(1);

    gate.resolve();
    await h.settle(first);
    expect((await h.post(runBody())).statusCode).toBe(202);
  });

  it("answers 404 for a run that does not exist or an id that is not 128 bits of hex", async () => {
    const h = await harness();
    for (const id of ["0".repeat(32), "abc", "..", "%2e%2e", "g".repeat(32)]) {
      const reply = await h.app.inject({ method: "GET", url: `/api/runs/${id}` });
      expect(reply.statusCode, id).toBe(404);
      expect(JSON.parse(reply.body).error.message).toContain("no existe");
    }
    expect((await h.app.inject({ method: "DELETE", url: `/api/runs/${"0".repeat(32)}` })).statusCode).toBe(404);
  });

  it("keeps only the last 5 finished runs and deletes the folder of the oldest (X-20)", async () => {
    const h = await harness();
    const ids: string[] = [];
    for (let index = 0; index < 6; index += 1) {
      const id = await startRun(h);
      await h.settle(id);
      ids.push(id);
    }
    expect((await h.get(ids[0]!)).status).toBe(404);
    expect((await h.get(ids[5]!)).status).toBe(200);
    await vi.waitFor(async () => expect(await readdir(tempRoot)).not.toContain(ids[0]!));
    expect((await readdir(tempRoot)).sort()).toEqual(ids.slice(1).sort());
  });
});

describe("validation before anything is launched (AC-X3)", () => {
  it.each([
    ["a host that is not allowed", { baseUrl: "https://evil.example/" }, "no está permitido"],
    ["http for a public host", { baseUrl: "http://www.saucedemo.com/" }, "solo se puede visitar por https"],
    ["credentials in the URL", { baseUrl: "https://user:pw@www.saucedemo.com/" }, "usuario ni contraseña"],
    ["a file URL", { baseUrl: "file:///etc/passwd" }, "http o https"],
    ["a port that is not allowed", { baseUrl: "https://www.saucedemo.com:8443/" }, "puerto"],
    ["a model the server does not offer", { model: "other-model" }, "no está disponible"],
    ["more than 20 cases", { cases: Array.from({ length: 21 }, (_, index) => testCase(`TC-${String(index + 1).padStart(3, "0")}`)) }, "cases"],
    ["test data with a bad name", { testData: [{ name: "User Name", value: "x" }] }, "testData.0.name"],
    ["more than 30 test data entries", { testData: Array.from({ length: 31 }, (_, index) => ({ name: `n${index}`, value: "x" })) }, "testData"],
    ["a test data value above 200 characters", { testData: [{ name: "a", value: "x".repeat(201) }] }, "testData.0.value"],
    ["repeated test data names", { testData: [{ name: "a", value: "1" }, { name: "a", value: "2" }] }, "únicos"],
    ["a case that breaks the contract", { cases: [{ ...testCase("TC-001"), steps: [] }] }, "cases.0.steps"],
    ["repeated case ids", { cases: [testCase("TC-001"), testCase("TC-001")] }, "únicos"],
    ["a missing data authorization", { dataAuthorization: undefined }, "dataAuthorization"],
    ["no cases", { cases: [] }, "cases"],
  ])("answers 400 in Spanish for %s and never calls the launcher", async (_name, overrides, expected) => {
    const h = await harness();
    const reply = await h.post(runBody(overrides));
    expect(reply.statusCode).toBe(400);
    const body = JSON.parse(reply.body);
    expect(body).toMatchObject({ status: "failed", contractVersion: CONTRACT_VERSION, error: { code: "input_invalid", retryable: false } });
    expect(body.error.message).toContain(expected);
    expect(h.world.launches).toHaveLength(0);
    expect(h.icaCalls).toHaveLength(0);
  });

  it("accepts exactly 30 test data entries end to end (X-96, AC-X62)", async () => {
    const h = await harness();
    const entries = Array.from({ length: 30 }, (_, index) => ({ name: `dato_${index}`, value: `valor ${index}` }));
    const reply = await h.post(runBody({ testData: entries }));
    expect(reply.statusCode).toBe(202);
    const id = JSON.parse(reply.body).runId as string;
    await h.settle(id);
    expect(JSON.stringify((await h.get(id)).json)).not.toContain("valor 7");
  });

  it("names the allowed hosts and nothing else from the refused URL", async () => {
    const h = await harness({ hosts: "www.saucedemo.com, localhost:3000" });
    const reply = await h.post(runBody({ baseUrl: "https://evil.example/login?token=SECRET-QUERY" }));
    const { message } = JSON.parse(reply.body).error;
    expect(message).toBe("El sitio «evil.example» no está permitido para ejecutar pruebas. Sitios permitidos: www.saucedemo.com, localhost:3000.");
    expect(reply.body).not.toContain("SECRET-QUERY");
  });

  it("refuses an allowed name that resolves to a private address before launching (X-25)", async () => {
    const h = await harness({ resolver: async () => ["10.0.0.5"] });
    const reply = await h.post(runBody());
    expect(reply.statusCode).toBe(400);
    expect(JSON.parse(reply.body).error.message).toContain("dirección interna o privada");
    expect(h.world.launches).toHaveLength(0);
  });

  it("refuses a name that does not resolve", async () => {
    const h = await harness({ resolver: async () => { throw new Error("ENOTFOUND"); } });
    const reply = await h.post(runBody());
    expect(reply.statusCode).toBe(400);
    expect(h.world.launches).toHaveLength(0);
  });

  it("explains unknown fields in the existing Spanish style, without echoing their values", async () => {
    const h = await harness();
    const reply = await h.post(runBody({ surprise: SENTINEL }));
    expect(reply.statusCode).toBe(400);
    const { message } = JSON.parse(reply.body).error;
    expect(message).toContain("el servidor no reconoce estos campos");
    expect(message).toContain("surprise");
    expect(message).not.toContain(SENTINEL);
  });

  it("refuses an unknown field inside a case, naming only the path", async () => {
    const h = await harness();
    const reply = await h.post(runBody({ cases: [{ ...testCase("TC-001"), extra: SENTINEL }] }));
    const { message } = JSON.parse(reply.body).error;
    expect(message).toContain("en cases.0");
    expect(message).not.toContain(SENTINEL);
  });

  it("accepts an offered model and passes it to the agent", async () => {
    const h = await harness({ selectable: ["fake-model", "other-model"] });
    const id = await startRun(h, runBody({ model: "other-model" }));
    const done = await h.settle(id);
    expect(done.model).toBe("other-model");
    expect((h.icaCalls[0] as { model: string }).model).toBe("other-model");
  });

  it("applies the 256 KB body limit with the existing Spanish message", async () => {
    const h = await harness();
    const reply = await h.post(runBody({ cases: [{ ...testCase("TC-001"), title: "x".repeat(300_000) }] }));
    expect(reply.statusCode).toBe(413);
    expect(JSON.parse(reply.body).error.message).toContain("supera el tamaño máximo");
  });

  it("reports a browser that cannot start as a failed run with a Spanish instruction", async () => {
    const world = new FakeWorld({ [BASE]: {} });
    world.launchError = new Error("Executable doesn't exist at /secret/path");
    const h = await harness({ world });
    const done = await h.settle(await startRun(h));
    expect(done.status).toBe("failed");
    expect(done.error).toContain("npx playwright install chromium");
    expect(JSON.stringify(done)).not.toContain("/secret/path");
  });
});

describe("GET /api/runs/config", () => {
  it("list mode: lists the allowed hosts, the default and the limits for the interface", async () => {
    const h = await harness({ hosts: "www.saucedemo.com, localhost:3000" });
    const reply = await h.app.inject({ method: "GET", url: "/api/runs/config" });
    expect(reply.statusCode).toBe(200);
    expect(JSON.parse(reply.body)).toEqual({
      allowedHosts: ["www.saucedemo.com", "localhost:3000"],
      openMode: false,
      defaultHeaded: true,
      limits: { maxCases: 20, maxExecutions: 30, maxActionsPerCase: 25, stepTimeoutMs: 10_000, runTimeoutMs: 1_800_000, maxTestData: 30, tokenBudget: 400_000 },
    });
  });

  it("open mode: says so and lists only the explicit extras", async () => {
    const open = await harness({ hosts: "*" });
    expect(JSON.parse((await open.app.inject({ method: "GET", url: "/api/runs/config" })).body)).toMatchObject({ openMode: true, allowedHosts: [] });
    const withExtra = await harness({ hosts: "*,localhost" });
    expect(JSON.parse((await withExtra.app.inject({ method: "GET", url: "/api/runs/config" })).body)).toMatchObject({ openMode: true, allowedHosts: ["localhost"] });
  });
});

describe("open mode: POST /api/runs (X-24, X-25, X-26 revised)", () => {
  const PUBLIC_SITE = "https://shop.example.test/";
  const openWorld = () => new FakeWorld({ [PUBLIC_SITE]: { title: "Shop", aria: PAGE_ARIA } });
  const resolver: HostResolver = async (host) => (host === "internal.example.test" ? ["10.0.0.9"] : ["93.184.216.34"]);

  it("accepts any public https site the person types and runs it", async () => {
    const h = await harness({ hosts: "*", world: openWorld(), resolver });
    const id = await startRun(h, runBody({ baseUrl: PUBLIC_SITE }));
    const done = await h.settle(id);
    expect(done.status).toBe("completed");
    expect(h.world.launches).toHaveLength(1);
  });

  it.each([
    ["http", "http://shop.example.test/", "solo se puede visitar por https"],
    ["a private address after DNS", "https://internal.example.test/", "dirección interna o privada"],
    ["an IP literal that is loopback", "https://127.0.0.1/", "dirección interna o privada"],
    ["credentials in the URL", "https://user:SECRET-PW@shop.example.test/", "usuario ni contraseña"],
    ["a port that is not 443", "https://shop.example.test:8443/", "puerto"],
    ["localhost, which * alone never allows", "https://localhost/", "dirección interna o privada"],
  ])("answers 400 in Spanish, naming the reason, for %s, before any browser opens", async (_name, baseUrl, expected) => {
    const h = await harness({ hosts: "*", world: openWorld(), resolver: async (host) => (host === "localhost" ? ["127.0.0.1"] : resolver(host)) });
    const reply = await h.post(runBody({ baseUrl }));
    expect(reply.statusCode).toBe(400);
    const { message } = JSON.parse(reply.body).error;
    expect(message).toContain(expected);
    expect(reply.body).not.toContain("SECRET-PW");
    expect(h.world.launches).toHaveLength(0);
  });

  it("list mode keeps refusing other sites with the message that names the allowed hosts", async () => {
    const h = await harness({ hosts: "www.saucedemo.com", world: openWorld(), resolver });
    const reply = await h.post(runBody({ baseUrl: PUBLIC_SITE }));
    expect(reply.statusCode).toBe(400);
    expect(JSON.parse(reply.body).error.message).toContain("Sitios permitidos: www.saucedemo.com");
    expect(h.world.launches).toHaveLength(0);
  });
});

describe("the agent's loop through the routes (X-38 to X-46)", () => {
  it("stops an agent that wanders: valid actions that never reach a new case step end blocked with the drift reason and keep the trace (X-51)", async () => {
    const names = Array.from({ length: 12 }, (_, index) => `Wander ${index + 1}`);
    const world = new FakeWorld({ [BASE]: { title: "Swag Labs", aria: names.map((name) => `- button "${name}"`).join("\n") } });
    const h = await harness({ world, steps: names.map((name) => click(1, name)) });
    const done = await h.settle(await startRun(h));

    const [progress] = done.progress.cases;
    expect(progress).toMatchObject({ status: "blocked", reached: 1, totalSteps: 3 });
    // The first action reaches step 1; eight more reach nothing new and the guard stops the ninth turn.
    expect(progress.steps).toHaveLength(9);
    expect(progress.steps.every((step: { advances: number; status: string }) => step.advances === 1 && step.status === "ok")).toBe(true);
    expect(done.result.cases[0]).toMatchObject({ verdict: "blocked", reached: 1, totalSteps: 3, reason: expect.stringContaining("El agente no avanza hacia el caso") });
    expect(done.result.cases[0].trace).toHaveLength(9);
    expect(done.result.totals).toEqual({ passed: 0, failed: 0, blocked: 1 });
  });

  it("shows a refused check live, keeps it out of the verdict and ends the case blocked with what was tried last", async () => {
    // A check for step 3 when only step 1 was worked on: the runner refuses it before the browser is touched.
    const early = { action: "expect_visible", advances: 3, target: { text: "Free shipping" } };
    const h = await harness({ steps: [click(1, "First"), early] });
    const done = await h.settle(await startRun(h));

    const [progress] = done.progress.cases;
    expect(progress.status).toBe("blocked");
    expect(progress.steps.map((step: { status: string }) => step.status)).toEqual(["ok", "refused", "refused", "refused"]);
    expect(progress.steps[1]).toMatchObject({ observed: expect.stringContaining("case steps still not worked on"), reason: "Ya puedo comprobar el resultado." });
    expect(done.result.cases[0]).toMatchObject({ verdict: "blocked", reason: expect.stringContaining("Last tried: Expect text \"Free shipping\"") });
    expect(done.result.totals).toEqual({ passed: 0, failed: 0, blocked: 1 });
  });

  it("when the token budget ends, the running case and the rest are blocked, and the partial results and the tokens used are shown (X-44)", async () => {
    const h = await harness({ tokenBudget: 10 });
    const done = await h.settle(await startRun(h, runBody({ cases: [testCase("TC-001"), testCase("TC-002")] })));

    expect(done.status).toBe("completed");
    expect(done.result).toMatchObject({ budgetExhausted: true, tokenBudget: 10, usage: { totalTokens: 14 }, totals: { passed: 0, failed: 0, blocked: 2 } });
    expect(done.result.cases.map((item: { caseId: string }) => item.caseId)).toEqual(["TC-001", "TC-002"]);
    expect(done.result.cases[0].reason).toContain("token budget");
    expect(done.result.cases[0].trace).toHaveLength(1);
    expect(done.progress.cases.map((item: { status: string }) => item.status)).toEqual(["blocked", "blocked"]);
    expect(done.progress.cases[0].steps).toHaveLength(1);
    expect(h.icaCalls).toHaveLength(2);
  });

  it("exposes the budget the server was configured with", async () => {
    const h = await harness({ tokenBudget: 123_456 });
    const reply = await h.app.inject({ method: "GET", url: "/api/runs/config" });
    expect(JSON.parse(reply.body).limits).toMatchObject({ tokenBudget: 123_456, maxActionsPerCase: 25 });
  });
});

describe("DELETE /api/runs/:id (X-15, AC-X6)", () => {
  it("cancels, closes the browser within 5 s and returns the partial result", async () => {
    const h = await harness();
    h.world.onAction = (_action, description) => (description.includes("Second") ? new Promise<void>(() => undefined) : undefined);
    const id = await startRun(h, runBody({ cases: [testCase("TC-001"), testCase("TC-002")] }));
    await vi.waitFor(async () => expect((await h.get(id)).json.progress.cases[0].steps[0]?.status).toBe("ok"));

    const startedAt = performance.now();
    const reply = await h.app.inject({ method: "DELETE", url: `/api/runs/${id}` });
    expect(performance.now() - startedAt).toBeLessThan(5000);
    expect(reply.statusCode).toBe(200);
    const body = JSON.parse(reply.body);
    expect(body).toMatchObject({ runId: id, status: "cancelled", result: { status: "cancelled" } });
    expect(body.result.cases).toHaveLength(1);
    expect(body.result.cases[0]).toMatchObject({ caseId: "TC-001", verdict: "blocked" });
    expect(h.world.browserCloses).toBe(1);
    expect(h.world.contexts.every((context) => context.closed)).toBe(true);

    // A second cancel and a new run both work: the slot is free.
    expect((await h.app.inject({ method: "DELETE", url: `/api/runs/${id}` })).statusCode).toBe(200);
    h.world.onAction = undefined;
    expect((await h.post(runBody())).statusCode).toBe(202);
  });

  it("cancels while the browser is still launching, without waiting for it", async () => {
    const launch = deferred<void>();
    const world = new FakeWorld({ [BASE]: {} });
    const h = await harness({
      world,
      launcher: async (launchOptions) => {
        await launch.promise;
        return world.launcher(launchOptions);
      },
    });
    const id = await startRun(h);
    const reply = await h.app.inject({ method: "DELETE", url: `/api/runs/${id}` });
    expect(JSON.parse(reply.body).status).toBe("cancelled");
    expect(world.browserCloses).toBe(0);
    // When the late browser finally starts, it is closed at once.
    launch.resolve();
    await vi.waitFor(() => expect(world.browserCloses).toBe(1));
  });

  it("closing the server stops the active run, closes its browser and deletes the run folders", async () => {
    const h = await harness();
    h.world.onAction = () => new Promise<void>(() => undefined);
    await startRun(h);
    await vi.waitFor(() => expect(h.world.contexts.length).toBeGreaterThan(0));
    await h.app.close();
    expect(h.world.browserCloses).toBe(1);
    expect(await readdir(tempRoot)).toEqual([]);
  });
});

describe("GET /api/runs/:id/evidence/:file (X-12)", () => {
  async function failedRun() {
    const h = await harness();
    h.world.onAction = (action, description) => {
      if (action === "waitFor" && description === "text:Products") throw new TimeoutError();
    };
    // The person quoted "Products": those are their own words, so a check that does not hold is a real failure.
    const quoted = { ...testCase("TC-001"), expectedResult: 'The page shows "Products"' };
    const id = await startRun(h, runBody({ cases: [quoted] }));
    const done = await h.settle(id);
    return { h, id, done };
  }

  it("serves the image of a step as a JPEG that browsers must not sniff or cache", async () => {
    const { h, id, done } = await failedRun();
    const [caseResult] = done.result.cases;
    expect(caseResult).toMatchObject({ verdict: "failed", failure: { description: 'Expect text "Products" to be visible' } });
    const file = caseResult.failure.screenshot as string;
    expect(file).toMatch(/^TC-001-step-3-\d+\.jpg$/);

    const reply = await h.app.inject({ method: "GET", url: `/api/runs/${id}/evidence/${file}` });
    expect(reply.statusCode).toBe(200);
    expect(reply.headers["content-type"]).toBe("image/jpeg");
    expect(reply.headers["cache-control"]).toBe("no-store");
    expect(reply.headers["x-content-type-options"]).toBe("nosniff");
    expect(reply.rawPayload).toEqual(JPEG_BYTES);
  });

  it("every executed step of a run has an image that is served, in the progress and in the result (X-54, AC-X30)", async () => {
    const h = await harness();
    const id = await startRun(h);
    const done = await h.settle(id);
    expect(done.result.totals).toEqual({ passed: 1, failed: 0, blocked: 0 });

    const steps = done.progress.cases[0].steps as { index: number; status: string; screenshot?: string }[];
    expect(steps).toHaveLength(3);
    for (const step of steps) {
      expect(step.screenshot, `step ${step.index}`).toMatch(new RegExp(`^TC-001-step-${step.index}-\\d+\\.jpg$`));
      const reply = await h.app.inject({ method: "GET", url: `/api/runs/${id}/evidence/${step.screenshot}` });
      expect(reply.statusCode).toBe(200);
      expect(reply.rawPayload).toEqual(JPEG_BYTES);
    }
    expect(done.result.cases[0].trace.map((entry: { screenshot?: string }) => entry.screenshot)).toEqual(steps.map((step) => step.screenshot));
    expect(h.world.screenshotOptions).toHaveLength(3);
    expect(h.world.screenshotOptions.every((options) => options.type === "jpeg" && options.fullPage === false)).toBe(true);
    // A refused decision never ran, so it has no image: the invented check below is refused and leaves none.
    const refused = await harness({ steps: [click(1, "First"), { action: "expect_visible", advances: 3, target: { text: "Free shipping" } }] });
    const refusedDone = await refused.settle(await startRun(refused));
    const refusedSteps = refusedDone.progress.cases[0].steps as { status: string; screenshot?: string }[];
    expect(refusedSteps.filter((step) => step.status === "refused").length).toBeGreaterThan(0);
    expect(refusedSteps.filter((step) => step.status === "refused").every((step) => step.screenshot === undefined)).toBe(true);
    expect(refusedSteps.filter((step) => step.status !== "refused").every((step) => step.screenshot !== undefined)).toBe(true);
  });

  it("a page that cannot be captured leaves the step and the verdict as they were, without an image (X-55, AC-X31)", async () => {
    const h = await harness();
    h.world.screenshotError = new Error("Target closed");
    const done = await h.settle(await startRun(h));
    expect(done.result.totals).toEqual({ passed: 1, failed: 0, blocked: 0 });
    const steps = done.progress.cases[0].steps as { status: string; screenshot?: string }[];
    expect(steps.map((step) => step.status)).toEqual(["ok", "ok", "ok"]);
    expect(steps.every((step) => step.screenshot === undefined)).toBe(true);
  });

  it("deletes the folder of a run that leaves the 5 kept, and keeps the others with their images (X-56, AC-X32)", async () => {
    const h = await harness();
    const ids: string[] = [];
    for (let run = 0; run < 6; run += 1) {
      const id = await startRun(h);
      await h.settle(id);
      ids.push(id);
    }
    // Deleting happens right when the sixth finishes: the oldest is gone from memory and from the disk.
    await vi.waitFor(async () => expect(await readdir(tempRoot)).not.toContain(ids[0]));
    expect(await readdir(tempRoot)).toEqual(expect.arrayContaining(ids.slice(1)));
    expect((await h.get(ids[0]!)).status).toBe(404);
    const gone = await h.app.inject({ method: "GET", url: `/api/runs/${ids[0]}/evidence/TC-001-step-1-1.jpg` });
    expect(gone.statusCode).toBe(404);
    const kept = (await h.get(ids[5]!)).json.progress.cases[0].steps[0].screenshot as string;
    expect((await h.app.inject({ method: "GET", url: `/api/runs/${ids[5]}/evidence/${kept}` })).statusCode).toBe(200);
    expect((await readdir(join(tempRoot, ids[5]!))).length).toBe(3);
  });

  it.each([
    ["a parent directory", "..%2Fsecret.jpg"],
    ["a double parent directory", "..%2F..%2Fetc%2Fpasswd"],
    ["an encoded parent directory", "%2e%2e%2fsecret.jpg"],
    ["a double-encoded parent directory", "%252e%252e%252fsecret.jpg"],
    ["an absolute path", "%2Fetc%2Fpasswd"],
    ["a backslash path", "..%5Csecret.jpg"],
    ["a null byte", "evidence.jpg%00.txt"],
    ["a name that is not a jpg", "secret.txt"],
    ["a png name, which is no longer served", "secret.png"],
    ["a hidden file", ".hidden.jpg"],
    ["a double extension", "a.b.jpg"],
    ["the folder itself", "."],
    ["a very long name", `${"a".repeat(200)}.jpg`],
  ])("refuses %s", async (_name, file) => {
    const { h, id } = await failedRun();
    await writeFile(join(tempRoot, "secret.jpg"), "outside the run folder");
    await writeFile(join(tempRoot, "secret.png"), "outside the run folder");
    const reply = await h.app.inject({ method: "GET", url: `/api/runs/${id}/evidence/${file}` });
    expect([400, 404]).toContain(reply.statusCode);
    expect(reply.body).not.toContain("outside the run folder");
  });

  it("refuses a file that is a symbolic link out of the run folder, and a file of another run id", async () => {
    const { h, id } = await failedRun();
    const outside = join(tempRoot, "outside.jpg");
    await writeFile(outside, "outside the run folder");
    await symlink(outside, join(tempRoot, id, "link.jpg"));
    expect((await lstat(join(tempRoot, id, "link.jpg"))).isSymbolicLink()).toBe(true);
    const linked = await h.app.inject({ method: "GET", url: `/api/runs/${id}/evidence/link.jpg` });
    expect(linked.statusCode).toBe(404);

    const other = await h.app.inject({ method: "GET", url: `/api/runs/${"1".repeat(32)}/evidence/link.jpg` });
    expect(other.statusCode).toBe(404);
    const missing = await h.app.inject({ method: "GET", url: `/api/runs/${id}/evidence/nothing.jpg` });
    expect(missing.statusCode).toBe(404);
  });
});

describe("test data never leaks (X-27, AC-X5)", () => {
  it("keeps the values out of responses, logs, ICA requests and error text while the browser still receives them", async () => {
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(" ")));
    }
    const user = `${SENTINEL}-user`;
    const password = `${SENTINEL}-pass`;
    const steps = [
      { action: "fill", advances: 1, target: { label: "Username" }, value: "{{username}}" },
      { action: "fill", advances: 1, target: { label: "Password" }, value: "{{password}}" },
      click(2, "Login"),
      checkVisible,
    ];
    const h = await harness({ steps });
    // The browser fails with a message that carries the typed value, as a real driver error can.
    h.world.onAction = (action, _description, value) => {
      if (action === "fill" && value === password) throw new Error(`Cannot type ${value} here`);
    };

    const bodies: string[] = [];
    const postReply = await h.post(runBody({ testData: [{ name: "username", value: user }, { name: "password", value: password }] }));
    bodies.push(postReply.body);
    const id = JSON.parse(postReply.body).runId as string;
    bodies.push(JSON.stringify(await h.settle(id)));
    for (const url of [`/api/runs/${id}`, `/api/runs/config`, `/api/runs/${id}/evidence/missing.png`]) {
      bodies.push((await h.app.inject({ method: "GET", url })).body);
    }
    bodies.push((await h.app.inject({ method: "DELETE", url: `/api/runs/${id}` })).body);

    expect(h.world.filled).toContain(user);
    // The failed typing is a step of the trace, with the value redacted from what the browser said.
    const final = JSON.parse(bodies[1]!);
    const failedStep = final.result.cases[0].trace.find((entry: { status: string }) => entry.status === "failed");
    expect(failedStep).toMatchObject({ description: 'Fill label "Password" with "{{password}}"', observed: expect.stringContaining("[redacted]") });

    for (const [label, text] of [
      ["responses", bodies.join("\n")],
      ["access logs", JSON.stringify(h.logs)],
      ["console output", logged.join("\n")],
      ["ICA requests", JSON.stringify(h.icaCalls)],
    ] as const) {
      expect(text, label).not.toContain(SENTINEL);
    }
  });

  it("logs run routes by pattern, so a run id never reaches the log, and never logs a body", async () => {
    const h = await harness();
    const id = await startRun(h, runBody({ testData: [{ name: "token", value: SENTINEL }] }));
    await h.settle(id);
    await h.app.inject({ method: "GET", url: `/api/runs/${id}/evidence/x.png` });
    await h.app.inject({ method: "DELETE", url: `/api/runs/${id}` });

    const text = JSON.stringify(h.logs);
    expect(text).not.toContain(id);
    expect(text).not.toContain(SENTINEL);
    expect(h.logs.map((entry) => `${entry.method} ${entry.path} ${entry.statusCode}`)).toEqual(
      expect.arrayContaining(["POST /api/runs 202", "GET /api/runs/:id 200", "GET /api/runs/:id/evidence/:file 404", "DELETE /api/runs/:id 200"]),
    );
  });
});

describe("test data referenced by name in the steps ({{usuario}})", () => {
  const namedCase = (id = "TC-001") => ({
    ...testCase(id),
    steps: ["Introduce {{usuario}} en Username", "Introduce {{contrasena}} en Password", "Pulsa Login"],
    testData: ["usuario: standard_user", "contrasena: <valor de contrasena>"],
  });
  const steps = [
    { action: "fill", advances: 1, target: { label: "Username" }, value: "{{usuario}}" },
    { action: "fill", advances: 2, target: { label: "Password" }, value: "{{contrasena}}" },
    click(3, "Login"),
    { action: "expect_visible", advances: 3, target: { text: "Products" } },
  ];

  it("runs the case: each name is replaced by the value of the run, in the browser only", async () => {
    const h = await harness({ steps });
    const user = `${SENTINEL}-usuario`;
    const pass = `${SENTINEL}-contrasena`;
    const id = await startRun(h, runBody({ cases: [namedCase()], testData: [{ name: "usuario", value: user }, { name: "contrasena", value: pass }] }));
    const done = await h.settle(id);
    expect(done.result.cases[0].verdict).toBe("passed");
    expect(h.world.filled).toEqual([user, pass]);
    expect(JSON.stringify(done)).not.toContain(SENTINEL);
    expect(JSON.stringify(h.icaCalls)).not.toContain(SENTINEL);
    // The model reads the names in the steps, so it has nothing to guess.
    expect(JSON.stringify(h.icaCalls)).toContain("{{usuario}}");
  });

  it("a name with no value in the run ends the case blocked, naming it, before the browser acts and without asking the model", async () => {
    const h = await harness({ steps });
    const id = await startRun(h, runBody({ cases: [namedCase()], testData: [{ name: "usuario", value: "standard_user" }] }));
    const done = await h.settle(id);
    expect(done.result.cases[0]).toMatchObject({ verdict: "blocked", reason: expect.stringContaining("{{contrasena}}") });
    expect(done.result.cases[0].reason).not.toContain("{{usuario}}");
    expect(done.progress.cases[0].status).toBe("blocked");
    expect(h.icaCalls).toHaveLength(0);
    expect(h.world.filled).toEqual([]);
  });

  it("accepts the names the agent writes (lowercase snake_case, up to 32) and refuses a datum whose name is not one", async () => {
    const h = await harness({ steps });
    const ok = await h.post(runBody({ cases: [namedCase()], testData: [{ name: "usuario_tc_004", value: "x-value" }] }));
    expect(ok.statusCode).toBe(202);
    await h.settle(JSON.parse(ok.body).runId as string);
    const bad = await h.post(runBody({ cases: [namedCase("TC-002")], testData: [{ name: "Usuario TC", value: "x" }] }));
    expect(bad.statusCode).toBe(400);
  });
});

describe("a Scenario Outline through the routes (G-14, AC-G9)", () => {
  const rowValues = [
    [`${SENTINEL}-u1`, `${SENTINEL}-p1`],
    [`${SENTINEL}-u2`, `${SENTINEL}-p2`],
    [`${SENTINEL}-u3`, ""],
  ];
  const outlineCase = (id: string, rows: string[][] = rowValues) => ({
    ...testCase(id),
    steps: ["el usuario inicia sesión con {{usuario}} y {{clave}}"],
    expectedResult: 'la página muestra "Products".',
    gherkin: {
      given: [],
      when: ["el usuario inicia sesión con <usuario> y <clave>"],
      then: ['la página muestra "Products"'],
      examples: { columns: ["usuario", "clave"], rows },
    },
  });
  const steps = [
    { action: "fill", advances: 1, target: { label: "Username" }, value: "{{usuario}}" },
    { action: "fill", advances: 1, target: { label: "Password" }, value: "{{clave}}" },
    click(1, "Login"),
    { action: "expect_visible", advances: 1, target: { text: "Products" } },
  ];

  it("runs it once per row with that row's values, blocks the row with an empty cell, and shows each row's progress", async () => {
    const h = await harness({ steps });
    const done = await h.settle(await startRun(h, runBody({ cases: [outlineCase("TC-001")] })));

    expect(done.status).toBe("completed");
    const [progress] = done.progress.cases;
    expect(progress.rows.map((row: { index: number; total: number; status: string }) => [row.index, row.total, row.status])).toEqual([
      [1, 3, "passed"],
      [2, 3, "passed"],
      [3, 3, "blocked"],
    ]);
    expect(progress.rows[0].steps.map((step: { action: string }) => step.action)).toEqual(["fill", "fill", "click", "expect_visible"]);
    expect(progress.rows[2].result.reason).toBe("falta el dato clave");
    expect(done.result.cases[0]).toMatchObject({ verdict: "blocked", reason: "Ejemplo 3 de 3: falta el dato clave" });
    expect(done.result.cases[0].rows).toHaveLength(3);
    expect(done.result.totals).toEqual({ passed: 0, failed: 0, blocked: 1 });
    // The browser typed each row's own values; the blocked row typed nothing.
    expect(h.world.filled).toEqual([...rowValues[0]!, ...rowValues[1]!]);
  });

  it("keeps every cell out of responses, logs and ICA requests", async () => {
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(" ")));
    }
    const h = await harness({ steps });
    h.world.onAction = (action, _description, value) => {
      if (action === "fill" && value === rowValues[1]![1]) throw new Error(`Cannot type ${value} here`);
    };
    const reply = await h.post(runBody({ cases: [outlineCase("TC-001")] }));
    const id = JSON.parse(reply.body).runId as string;
    const bodies = [reply.body, JSON.stringify(await h.settle(id)), (await h.app.inject({ method: "GET", url: `/api/runs/${id}` })).body];

    const failedStep = JSON.parse(bodies[1]!).result.cases[0].rows[1].trace.find((entry: { status: string }) => entry.status === "failed");
    expect(failedStep.observed).toContain("[redacted]");
    for (const [label, text] of [
      ["responses", bodies.join("\n")],
      ["access logs", JSON.stringify(h.logs)],
      ["console output", logged.join("\n")],
      ["ICA requests", JSON.stringify(h.icaCalls)],
    ] as const) {
      expect(text, label).not.toContain(SENTINEL);
    }
  });

  it("counts every row toward a limit of 30 executions and answers 400 in Spanish, before anything is launched", async () => {
    const h = await harness({ steps });
    const many = (id: string) => outlineCase(id, Array.from({ length: 8 }, (_, index) => [`u${index}`, `p${index}`]));
    const reply = await h.post(runBody({ cases: [many("TC-001"), many("TC-002"), many("TC-003"), many("TC-004")] }));
    expect(reply.statusCode).toBe(400);
    expect(JSON.parse(reply.body).error.message).toContain("como máximo 30 ejecuciones");
    expect(JSON.parse(reply.body).error.message).toContain("32");
    expect(h.world.launches).toHaveLength(0);
    const config = JSON.parse((await h.app.inject({ method: "GET", url: "/api/runs/config" })).body);
    expect(config.limits.maxExecutions).toBe(30);
  });

  it("starts every outline row as pending, so the live view can list 'Ejemplo 1 de 3' before the run reaches it", async () => {
    const h = await harness({ steps });
    const id = await startRun(h, runBody({ cases: [outlineCase("TC-001", [["a", "b"], ["c", "d"]])] }));
    const first = await h.get(id);
    expect(first.json.progress.cases[0].rows).toHaveLength(2);
    await h.settle(id);
  });
});

describe("the server without execution configured", () => {
  it("has no run routes", async () => {
    const { app } = await buildTestApp();
    const reply = await app.inject({ method: "POST", url: "/api/runs", headers: jsonHeaders, payload: "{}" });
    expect(reply.statusCode).toBe(404);
    await app.close();
  });
});
