import { describe, expect, it } from "vitest";
import { RunEventSchema, RunResultSchema, type RunEvent } from "../src/contract/index.js";
import { RunInputError, runCases, type RunCasesOptions } from "../src/execution/index.js";
import { BOT_WALL_NOTICE } from "../src/execution/observation.js";
import {
  BASE_URL,
  TOKENS_PER_CALL,
  act,
  cannotContinue,
  decisionReply,
  deps,
  fakeDriver,
  makeCase,
  readyToCheck,
  routedClient,
  scriptedClient,
  userContent,
  type FakeDecision,
  type FakeDriverOptions,
} from "./execution-fixtures.js";

const SEARCH = `${BASE_URL}s?k=headphones`;
const PRODUCT = `${BASE_URL}p/headphones`;
const SENTINEL = "Zq7-SENTINEL-secret-value";

const headphones = makeCase("TC-001", {
  title: "Open the Wireless Headphones product",
  steps: ["Search for headphones", "Open the Wireless Headphones product"],
  expectedResult: "The Wireless Headphones product page is shown",
});

/** A case with one step, for tests that ask to check right away. */
const oneStep = (id = "TC-001") =>
  makeCase(id, { title: "Open the Wireless Headphones product", steps: ["Open the Wireless Headphones product"], expectedResult: "The Wireless Headphones product page is shown" });

const home = `URL: ${BASE_URL}\nTITLE: Shop\nSEARCH:\n- searchbox "Search the store"\nNAVIGATION:\n- link "Today's deals"\nCONTENT:\n- link "Help"\n- link "About us"\n- link "Contact"`;
const results = `URL: ${SEARCH}\nTITLE: Results\nCONTENT:\n- link "Wireless Headphones"\n- link "Wired Earbuds"`;
const product = `URL: ${PRODUCT}\nTITLE: Wireless Headphones\nHEADINGS:\n- heading "Wireless Headphones"`;

/** A tiny shop: search, results, product. The checks hold only on the product page. */
function shop(extra: FakeDriverOptions = {}) {
  return fakeDriver({
    pages: { [BASE_URL]: { text: home }, [SEARCH]: { text: results }, [PRODUCT]: { text: product } },
    perform: (step, options, call, control) => {
      if (step.action === "press") control.goTo(SEARCH);
      if (step.action === "click" && "target" in step && "name" in step.target && step.target.name === "Wireless Headphones") control.goTo(PRODUCT);
      if (step.action.startsWith("expect_") && control.current !== PRODUCT) return { ok: false, kind: "check_failed", observed: "The page shows something else." };
      return extra.perform?.(step, options, call, control) ?? { ok: true };
    },
  });
}

const searchSteps: FakeDecision[] = [
  act({ action: "fill", advances: 1, target: { role: "searchbox", name: "Search the store" }, value: "headphones" }, "Escribo la búsqueda para llegar al producto."),
  act({ action: "press", advances: 1, key: "Enter" }, "Envío la búsqueda."),
  act({ action: "click", advances: 2, target: { role: "link", name: "Wireless Headphones" } }, "Abro el producto de los resultados."),
];
const checkProduct = readyToCheck([{ action: "expect_text", advances: 2, target: { role: "heading", name: "Wireless Headphones" }, text: "Wireless Headphones" }]);

function options(driver: ReturnType<typeof fakeDriver>["driver"], client: ReturnType<typeof routedClient>["client"], extra: Partial<RunCasesOptions> = {}): RunCasesOptions {
  return { cases: [headphones], driver, deps: deps(client), baseUrl: BASE_URL, dataAuthorization: { classification: "synthetic" }, ...extra };
}

function collect() {
  const events: RunEvent[] = [];
  return { events, onEvent: (event: RunEvent) => void events.push(event) };
}

/** The JSON a decision call sent: the case, the progress, the history. */
function inputOf(call: Parameters<typeof userContent>[0]) {
  return JSON.parse(/<decide_input>\n([\s\S]*?)\n<\/decide_input>/.exec(userContent(call))![1]!) as {
    progress: { done: number[]; current: number | null; next: number | null; total: number; obstaclesUsed: number };
    history: { action: string; advances?: number | string; outcome: string; observed?: string }[];
    case: { steps: { number: number; text: string }[]; expectedResult: string | null };
  };
}

describe("runCases: the adaptive loop (X-38, X-39, AC-X18)", () => {
  it("reaches a goal that is not on the start page by deciding from what it sees, and shows each decision live", async () => {
    const { driver, log } = shop();
    const { client, calls } = scriptedClient([...searchSteps, checkProduct]);
    const { events, onEvent } = collect();
    const result = await runCases(options(driver, client, { onEvent }));

    expect(RunResultSchema.safeParse(result).success).toBe(true);
    expect(result.cases[0]).toMatchObject({ verdict: "passed", reached: 2, totalSteps: 2 });
    expect(result.totals).toEqual({ passed: 1, failed: 0, blocked: 0 });
    expect(result.cases[0]!.trace.map((entry) => `${entry.action}:${entry.advances}:${entry.status}`)).toEqual(["fill:1:ok", "press:1:ok", "click:2:ok", "expect_text:2:ok"]);
    expect(result.cases[0]!.trace[0]!.reason).toBe("Escribo la búsqueda para llegar al producto.");
    expect(log.performed.map((item) => item.step.action)).toEqual(["fill", "press", "click", "expect_text"]);

    // Every decision saw the page the previous action left: home, then results, then the product.
    expect(userContent(calls[0]!)).toContain('searchbox "Search the store"');
    expect(userContent(calls[2]!)).toContain('link "Wireless Headphones"');
    expect(userContent(calls[3]!)).toContain('heading "Wireless Headphones"');
    // And the history grows, so the model does not repeat itself.
    expect(userContent(calls[3]!)).toContain("Click link");
    expect(inputOf(calls[0]!).history).toEqual([]);

    // Live events: started with the reason and what it advances, then finished with the status; the stream parses against the contract.
    expect(events.every((event) => RunEventSchema.safeParse(event).success)).toBe(true);
    const started = events.filter((event) => event.type === "step_started");
    expect(started).toHaveLength(4);
    expect(started[0]).toMatchObject({ caseId: "TC-001", index: 1, advances: 1, reason: "Escribo la búsqueda para llegar al producto." });
    expect(events.map((event) => event.type).slice(0, 5)).toEqual(["run_started", "case_started", "case_progress", "step_started", "step_finished"]);
    expect(events.filter((event) => event.type === "case_progress")).toEqual([
      { type: "case_progress", caseId: "TC-001", reached: 0, total: 2 },
      { type: "case_progress", caseId: "TC-001", reached: 1, total: 2 },
      { type: "case_progress", caseId: "TC-001", reached: 2, total: 2 },
    ]);
    expect(result.modelCalls).toBe(4);
    expect(result.usage?.totalTokens).toBe(4 * TOKENS_PER_CALL);
  });

  it("the verdict comes from the driver, not from the model: a model that says it passed changes nothing (X-10)", async () => {
    const { driver } = shop();
    const { client } = routedClient(() =>
      JSON.stringify({ kind: "ready_to_check", reason: "Todo pasó, el caso está aprobado.", checks: [{ action: "expect_text", advances: 1, target: { text: "Wireless Headphones" }, text: "Wireless Headphones" }] }),
    );
    const result = await runCases(options(driver, client, { cases: [oneStep()] }));
    // The page is still the home page, so the driver says the check does not hold.
    expect(result.cases[0]).toMatchObject({ verdict: "failed" });
    expect(result.cases[0]!.failure).toMatchObject({ observed: "The page shows something else.", screenshot: "TC-001-step-1.png" });
  });

  it("failed means it got to the place and a check did not hold; it carries what was expected and seen (X-12, X-42)", async () => {
    const { driver } = shop({ perform: (step) => (step.action === "expect_text" ? { ok: false, kind: "check_failed", observed: "The heading says Wired Earbuds." } : { ok: true }) });
    const { client } = scriptedClient([...searchSteps, checkProduct]);
    const result = await runCases(options(driver, client));
    const failed = result.cases[0]!;
    expect(failed.verdict).toBe("failed");
    expect(failed.failure).toMatchObject({ stepIndex: 4, caseStep: 2, description: expect.stringContaining("Wireless Headphones"), observed: "The heading says Wired Earbuds.", screenshot: "TC-001-step-4.png" });
    expect(failed.trace[3]).toMatchObject({ status: "failed", screenshot: "TC-001-step-4.png" });
  });

  it("closes a blocking dialog with the closed actions, as an obstacle, and goes on (X-47, AC-X20)", async () => {
    const withBanner = `${home}\nDIALOG (blocks the page until it is closed):\n- button "Descartar"`;
    let dismissed = false;
    const { driver, log } = fakeDriver({
      pages: { [BASE_URL]: { text: home }, [PRODUCT]: { text: product } },
      snapshotText: () => (dismissed ? home : withBanner),
      perform: (step, _o, _c, control) => {
        if (step.action === "click" && "name" in step.target && step.target.name === "Descartar") dismissed = true;
        if (step.action === "click" && "name" in step.target && step.target.name === "Help") control.goTo(PRODUCT);
        return { ok: true };
      },
    });
    const { client, calls } = scriptedClient([
      act({ action: "click", advances: "obstacle", target: { role: "button", name: "Descartar" } }, "Cierro el aviso que tapa la página."),
      act({ action: "click", advances: 1, target: { role: "link", name: "Help" } }, "Sigo."),
      checkProduct,
    ]);
    const result = await runCases(options(driver, client));
    expect(userContent(calls[0]!)).toContain("DIALOG (blocks the page until it is closed)");
    expect(log.performed[0]!.step).toMatchObject({ action: "click", advances: "obstacle", target: { name: "Descartar" } });
    expect(result.cases[0]!.verdict).toBe("passed");
    expect(result.cases[0]!.trace[0]).toMatchObject({ advances: "obstacle", status: "ok" });
    expect(userContent(calls[1]!)).not.toContain("DIALOG");
    // An obstacle does not move the case: the next call still says no step was reached, and counts the obstacle.
    expect(inputOf(calls[1]!).progress).toEqual({ done: [], current: null, next: 1, total: 2, obstaclesUsed: 1 });
  });

  it("passes an index to the driver and keeps it in the trace", async () => {
    const { driver, log } = shop();
    const { client } = scriptedClient([
      act({ action: "click", advances: 1, target: { role: "link", name: "Help", index: 2 } }, "Elijo la tercera coincidencia."),
      cannotContinue("Listo."),
    ]);
    const result = await runCases(options(driver, client));
    expect(log.performed[0]!.step).toMatchObject({ target: { role: "link", name: "Help", index: 2 } });
    expect(result.cases[0]!.trace[0]!.description).toBe('Click link "Help" #2');
  });

  it("starts each case from a clean session on the base page, and tells the model about the explored pages once", async () => {
    const { driver, log } = shop();
    const { client, calls } = scriptedClient([cannotContinue("No hay camino.")]);
    await runCases(options(driver, client, { cases: [headphones, makeCase("TC-002")], pageMap: { exploration: "ok", pages: [{ url: BASE_URL, title: "Shop", snapshot: "x" }] } }));
    expect(log.resets).toBe(2);
    expect(userContent(calls[0]!)).toContain('"siteMap":[{"url":"https://app.example.test/","title":"Shop"}]');
  });
});

describe("runCases: the agent stays on the case (X-49 to X-53, AC-X25 to AC-X29)", () => {
  const lists = (names: string[]) => ({ pages: { [BASE_URL]: { text: `URL: ${BASE_URL}\nCONTENT:\n${names.map((name) => `- button "${name}"`).join("\n")}\n- link "Help"\n- link "About us"` } } });
  const obstacle = (name: string) => act({ action: "click", advances: "obstacle", target: { role: "button", name } }, `Cierro «${name}».`);
  const onStep = (advances: number, name: string) => act({ action: "click", advances, target: { role: "button", name } }, `Trabajo el paso ${advances}.`);

  it("tells the agent where the case stands in every call, kept by the runner and updated as steps are reached (X-50, X-53)", async () => {
    const { driver } = shop();
    const { client, calls } = scriptedClient([...searchSteps, checkProduct]);
    await runCases(options(driver, client));
    expect(calls.map((call) => inputOf(call).progress)).toEqual([
      { done: [], current: null, next: 1, total: 2, obstaclesUsed: 0 },
      { done: [], current: 1, next: 2, total: 2, obstaclesUsed: 0 },
      { done: [], current: 1, next: 2, total: 2, obstaclesUsed: 0 },
      { done: [1], current: 2, next: null, total: 2, obstaclesUsed: 0 },
    ]);
    // The whole case is in every call, and so is what each action was for.
    expect(inputOf(calls[3]!).case.steps).toHaveLength(2);
    expect(inputOf(calls[3]!).case.expectedResult).toBe("The Wireless Headphones product page is shown");
    expect(inputOf(calls[3]!).history.map((entry) => entry.advances)).toEqual([1, 1, 2]);
  });

  it("allows 6 obstacle actions in a row and refuses the 7th, with the reason, and the agent is told (AC-X25, X-70)", async () => {
    const names = ["Close A", "Close B", "Close C", "Close D", "Close E", "Close F", "Close G"];
    const { driver, log } = fakeDriver(lists(names));
    const { client, calls } = scriptedClient([...names.map((name) => obstacle(name)), cannotContinue("Demasiados avisos.")]);
    const result = await runCases(options(driver, client));
    expect(log.performed).toHaveLength(6);
    expect(result.cases[0]!.trace.slice(0, 7).map((entry) => entry.status)).toEqual(["ok", "ok", "ok", "ok", "ok", "ok", "refused"]);
    expect(result.cases[0]!.trace[6]!.observed).toContain("6 obstacle actions in a row");
    expect(inputOf(calls[7]!).history.at(-1)).toMatchObject({ outcome: "failed", observed: expect.stringContaining("6 obstacle actions in a row") });
    expect(inputOf(calls[7]!).progress.obstaclesUsed).toBe(6);
  });

  it("allows 10 obstacle actions in a case in total and refuses the 11th, even when steps of the case come between them", async () => {
    const names = ["Close A", "Close B", "Close C", "Close D", "Close E", "Close F", "Close G", "Close H", "Close I", "Close J", "Close K", "Step 1", "Step 2", "Step 3"];
    const { driver, log } = fakeDriver(lists(names));
    const { client } = scriptedClient([
      ...["Close A", "Close B", "Close C", "Close D", "Close E", "Close F"].map((name) => obstacle(name)),
      onStep(1, "Step 1"),
      ...["Close G", "Close H", "Close I", "Close J"].map((name) => obstacle(name)),
      onStep(2, "Step 2"),
      obstacle("Close K"),
      cannotContinue("Sigue habiendo avisos."),
    ]);
    const result = await runCases(options(driver, client, { cases: [makeCase("TC-001", { steps: ["One", "Two", "Three", "Four", "Five"] })] }));
    const trace = result.cases[0]!.trace;
    expect(log.performed.filter((item) => item.step.advances === "obstacle")).toHaveLength(10);
    const refused = trace.find((entry) => entry.status === "refused" && entry.advances === "obstacle");
    expect(refused).toMatchObject({ observed: expect.stringContaining("10 obstacle actions of this case") });
    expect(result.cases[0]!.reason).toContain("El agente no pudo continuar");
  });

  it("an obstacle can only be a click, a key press or dismiss_overlay", async () => {
    const { driver, log } = fakeDriver({ pages: { [BASE_URL]: { text: `URL: ${BASE_URL}\n- textbox "Search"` } } });
    const { client } = scriptedClient([act({ action: "fill", advances: "obstacle", target: { role: "textbox", name: "Search" }, value: "x" }), cannotContinue("No sigo.")]);
    const result = await runCases(options(driver, client));
    expect(log.performed).toEqual([]);
    expect(result.cases[0]!.trace[0]).toMatchObject({ status: "refused", observed: expect.stringContaining("only be a click, a key press or dismiss_overlay") });
  });

  it("refuses an action that skips ahead, saying where the case is, and the agent is told (AC-X26)", async () => {
    const { driver, log } = fakeDriver(lists(["Step 1", "Step 2", "Step 3"]));
    const { client, calls } = scriptedClient([onStep(3, "Step 3"), onStep(1, "Step 1"), cannotContinue("Listo.")]);
    const result = await runCases(options(driver, client, { cases: [makeCase("TC-001", { steps: ["First thing", "Second thing", "Third thing"] })] }));
    expect(result.cases[0]!.trace[0]).toMatchObject({ status: "refused", advances: 3 });
    expect(result.cases[0]!.trace[0]!.observed).toContain('works on case step 3 ("Third thing"), but no step has been reached yet and the next one is 1');
    expect(result.cases[0]!.trace[0]!.observed).toContain("Do not skip steps");
    expect(inputOf(calls[1]!).history[0]).toMatchObject({ advances: 3, outcome: "failed" });
    // Nothing ran for the refused one; the valid one did.
    expect(log.performed.map((item) => item.step.advances)).toEqual([1]);
  });

  it("refuses to go back more than one step, but allows the current step and the one before it", async () => {
    const { driver, log } = fakeDriver(lists(["Step 1", "Step 2", "Step 3", "Again 2", "Again 1"]));
    const { client } = scriptedClient([
      onStep(1, "Step 1"),
      onStep(2, "Step 2"),
      onStep(3, "Step 3"),
      onStep(2, "Again 2"),
      onStep(1, "Again 1"),
      cannotContinue("Listo."),
    ]);
    const result = await runCases(options(driver, client, { cases: [makeCase("TC-001", { steps: ["One", "Two", "Three"] })] }));
    const trace = result.cases[0]!.trace;
    expect(trace.slice(0, 5).map((entry) => `${entry.advances}:${entry.status}`)).toEqual(["1:ok", "2:ok", "3:ok", "2:ok", "1:refused"]);
    expect(trace[4]!.observed).toContain("Do not go back");
    expect(log.performed).toHaveLength(4);
  });

  it("three refusals in a row end the case blocked, like any other three failed decisions", async () => {
    const { driver } = fakeDriver(lists(["Step 1", "Step 2", "Step 3"]));
    const { client } = scriptedClient([onStep(3, "Step 3"), onStep(2, "Step 2"), act({ action: "click", advances: 3, target: { role: "link", name: "Help" } })]);
    const result = await runCases(options(driver, client, { cases: [makeCase("TC-001", { steps: ["One", "Two", "Three"] })] }));
    expect(result.cases[0]).toMatchObject({ verdict: "blocked", reason: expect.stringContaining("Three consecutive") });
    expect(result.cases[0]!.trace.map((entry) => entry.status)).toEqual(["refused", "refused", "refused"]);
  });

  it("a wandering agent, with valid actions that never advance, is stopped at the 8th and keeps its trace (X-51, AC-X27)", async () => {
    const names = Array.from({ length: 20 }, (_, index) => `Sort ${index}`);
    const { driver, log } = fakeDriver(lists(names));
    // Every action is valid and works: they all say they are on step 1, and none reaches step 2.
    const { client, calls } = routedClient((_call, index) => decisionReply(onStep(1, names[index]!)));
    const { events, onEvent } = collect();
    const result = await runCases(options(driver, client, { onEvent }));

    const blocked = result.cases[0]!;
    expect(blocked.verdict).toBe("blocked");
    expect(blocked.reason).toContain("El agente no avanza hacia el caso");
    expect(blocked.reason).toContain("8 acciones sin llegar a un paso nuevo (va por el paso 1 de 2)");
    expect(blocked.reason).toContain('Last tried: Click button "Sort 8"');
    // Step 1 is reached by the first action; then 8 actions go by without a new step.
    expect(calls).toHaveLength(9);
    expect(log.performed).toHaveLength(9);
    expect(blocked.trace).toHaveLength(9);
    expect(blocked.trace.every((entry) => entry.status === "ok")).toBe(true);
    expect(blocked).toMatchObject({ reached: 1, totalSteps: 2 });
    expect(events.filter((event) => event.type === "case_progress").map((event) => (event as { reached: number }).reached)).toEqual([0, 1]);
  });

  it("invalid replies are failed decisions and waste turns: three in a row end the case long before the drift guard", async () => {
    const { driver } = fakeDriver(lists(["Step 1"]));
    const { client } = routedClient((_call, index) => (index === 0 ? decisionReply(onStep(1, "Step 1")) : "not json"));
    const result = await runCases(options(driver, client));
    expect(result.cases[0]!.reason).toContain("Three consecutive decisions failed");
  });

  it("refuses ready_to_check while case steps are missing, lists them, and the agent can go on (AC-X28)", async () => {
    const threeSteps = makeCase("TC-001", {
      title: "Open the Wireless Headphones product",
      steps: ["Search for headphones", "Open the Wireless Headphones product", "Check the product page"],
      expectedResult: "The Wireless Headphones product page is shown",
    });
    const finalCheck = readyToCheck([{ action: "expect_text", advances: 3, target: { role: "heading", name: "Wireless Headphones" }, text: "Wireless Headphones" }]);
    const { driver, log } = shop();
    const { client, calls } = scriptedClient([
      act({ action: "fill", advances: 1, target: { role: "searchbox", name: "Search the store" }, value: "headphones" }),
      // Asks to check at once: step 2 was never worked on.
      finalCheck,
      act({ action: "press", advances: 1, key: "Enter" }),
      searchSteps[2]!,
      finalCheck,
    ]);
    const result = await runCases(options(driver, client, { cases: [threeSteps] }));
    const trace = result.cases[0]!.trace;
    expect(trace[1]).toMatchObject({ action: "expect_text", status: "refused" });
    expect(trace[1]!.observed).toContain('case steps still not worked on: 2 ("Open the Wireless Headphones product")');
    expect(inputOf(calls[2]!).history.at(-1)).toMatchObject({ outcome: "failed", observed: expect.stringContaining("still not worked on: 2") });
    // The refused check never reached the driver; the case went on and passed once step 2 was worked on.
    expect(log.performed.filter((item) => item.step.action.startsWith("expect_"))).toHaveLength(1);
    expect(result.cases[0]).toMatchObject({ verdict: "passed", reached: 2, totalSteps: 3 });
  });

  it("the last step of a case is covered by the check that verifies it, but no step before it is", async () => {
    const { driver } = shop();
    const { client } = scriptedClient([...searchSteps, checkProduct]);
    const result = await runCases(options(driver, client));
    // Two steps: the agent reached step 2 with an action and the check verifies it.
    expect(result.cases[0]!.verdict).toBe("passed");

    // Asking to check at step 1 of 2 with a check for step 2 is allowed: step 2 is the last one and the check covers it.
    const early = shop();
    const second = scriptedClient([act({ action: "fill", advances: 1, target: { role: "searchbox", name: "Search the store" }, value: "headphones" }), checkProduct]);
    const covered = await runCases(options(early.driver, second.client));
    expect(covered.cases[0]!.trace.at(-1)).toMatchObject({ action: "expect_text", advances: 2 });
  });

  it("a case cannot pass if no accepted check is quoted from its expected result, only from the title or steps (X-52, AC-X29)", async () => {
    const trivial = makeCase("TC-001", { title: "Open the Wireless Headphones product", steps: ["Open the Wireless Headphones product"], expectedResult: "The cart total is shown" });
    const { driver, log } = shop();
    const { client, calls } = scriptedClient([
      // Quoted from the title, not from what the case expects: trivial.
      readyToCheck([{ action: "expect_visible", advances: 1, target: { text: "Wireless Headphones" } }]),
      readyToCheck([{ action: "expect_visible", advances: 1, target: { text: "Wireless Headphones" } }]),
      readyToCheck([{ action: "expect_visible", advances: 1, target: { text: "Wireless Headphones" } }]),
    ]);
    const result = await runCases(options(driver, client, { cases: [trivial] }));
    expect(log.performed).toEqual([]);
    expect(result.cases[0]).toMatchObject({ verdict: "blocked" });
    expect(result.cases[0]!.trace[0]!.observed).toContain('none of them is quoted from the expected result of the case ("The cart total is shown")');
    expect(inputOf(calls[1]!).history.at(-1)!.observed).toContain("expected result");
  });

  it("accepts the case once one check quotes the expected result, whatever its accents, case or plural", async () => {
    const spanish = makeCase("TC-001", { title: "Ver el carrito", steps: ["Abrir el carrito"], expectedResult: "Se muestran los PRODUCTOS añadidos al carrito" });
    const { driver } = fakeDriver({ pages: { [BASE_URL]: { text: home } } });
    const { client } = scriptedClient([
      readyToCheck([
        { action: "expect_visible", advances: 1, target: { text: "Ver el carrito" } },
        { action: "expect_text", advances: 1, target: { text: "Help" }, text: "producto añadido" },
      ]),
    ]);
    const result = await runCases(options(driver, client, { cases: [spanish] }));
    expect(result.cases[0]!.verdict).toBe("passed");
    expect(result.cases[0]!.trace.map((entry) => entry.status)).toEqual(["ok", "ok"]);
  });

  it("a case that states no expected result falls back to the case text", async () => {
    const open = makeCase("TC-001", { title: "Open the Wireless Headphones product", steps: ["Open the Wireless Headphones product"], expectedResult: null, missingInformation: ["The expected result is not stated."] });
    const { driver } = shop();
    const { client } = scriptedClient([act({ action: "click", advances: 1, target: { role: "link", name: "Help" } }), readyToCheck([{ action: "expect_visible", advances: 1, target: { text: "Wireless Headphones" } }])]);
    const result = await runCases(options(driver, client, { cases: [open] }));
    expect(result.cases[0]!.trace.at(-1)).toMatchObject({ action: "expect_visible", status: "failed" });
  });
});

describe("runCases: checks are grounded in the case (X-41, AC-X19)", () => {
  const invented = readyToCheck([{ action: "expect_visible", advances: 1, target: { text: "Free shipping" } }], "La página ya está lista.");

  it("refuses a check whose text is not in the case, never runs it, and it cannot make the case pass", async () => {
    const { driver, log } = shop();
    const { client, calls } = scriptedClient([invented]);
    const result = await runCases(options(driver, client, { cases: [oneStep()] }));
    expect(log.performed).toEqual([]);
    expect(result.cases[0]).toMatchObject({ verdict: "blocked", reason: expect.stringContaining("Three consecutive") });
    expect(result.cases[0]!.trace.map((entry) => entry.status)).toEqual(["refused", "refused", "refused"]);
    expect(result.cases[0]!.trace[0]!.observed).toContain("not in the case");
    // The model is told why, so it can propose a real check.
    expect(userContent(calls[1]!)).toContain("The check was refused");
  });

  it("runs the accepted checks of a mix and records the refused one beside them", async () => {
    const { driver, log } = shop();
    const { client } = scriptedClient([
      ...searchSteps,
      readyToCheck([
        { action: "expect_visible", advances: 2, target: { text: "Free shipping" } },
        { action: "expect_text", advances: 2, target: { role: "heading", name: "Wireless Headphones" }, text: "Wireless Headphones" },
      ]),
    ]);
    const result = await runCases(options(driver, client));
    expect(result.cases[0]!.verdict).toBe("passed");
    expect(result.cases[0]!.trace.slice(3).map((entry) => `${entry.action}:${entry.status}`)).toEqual(["expect_visible:refused", "expect_text:ok"]);
    expect(log.performed.filter((item) => item.step.action.startsWith("expect_"))).toHaveLength(1);
  });
});

describe("runCases: loops and limits (X-42, X-44, AC-X21)", () => {
  /** A case with 30 steps and a page full of buttons: each action works on a new step, so only the limit can stop it. */
  const long = () => makeCase("TC-001", { steps: Array.from({ length: 30 }, (_, index) => `Do thing number ${index + 1}`) });
  const items = Array.from({ length: 30 }, (_, index) => `- link "Item ${index}"`).join("\n");
  const stepAt = (index: number) => decisionReply(act({ action: "click", advances: index + 1, target: { role: "link", name: `Item ${index}` } }));

  it("ends blocked when the agent proposes the same action on the same page twice, saying what it tried last", async () => {
    const { driver, log } = shop();
    const same = act({ action: "click", advances: 1, target: { role: "link", name: "Help" } }, "Pruebo la ayuda.");
    const { client } = scriptedClient([same, same]);
    const result = await runCases(options(driver, client));
    expect(result.cases[0]).toMatchObject({ verdict: "blocked", reason: expect.stringContaining("repeated the same action") });
    expect(result.cases[0]!.reason).toContain('Last tried: Click link "Help"');
    expect(log.performed).toHaveLength(1);
  });

  it("ends blocked after three consecutive failed actions", async () => {
    const { driver } = shop({ perform: () => ({ ok: false, kind: "target_not_found", observed: "No match for the target." }) });
    const names = ["Help", "Today's deals", "About us"];
    const { client } = routedClient((_call, index) => decisionReply(act({ action: "click", advances: 1, target: { role: "link", name: names[index]! } }, `Intento ${index + 1}.`)));
    const result = await runCases(options(driver, client));
    expect(result.cases[0]).toMatchObject({ verdict: "blocked", reason: expect.stringContaining("Three consecutive actions failed"), reached: 0 });
    expect(result.cases[0]!.trace.map((entry) => entry.status)).toEqual(["failed", "failed", "failed"]);
    expect(result.cases[0]!.trace[0]).toMatchObject({ screenshot: "TC-001-step-1.png", observed: "No match for the target." });
    expect(result.modelCalls).toBe(3);
  });

  it("a success resets the count of failures", async () => {
    let call = 0;
    const { driver } = shop({ perform: () => (++call % 3 === 0 ? { ok: true } : { ok: false, kind: "target_not_found" }) });
    const names = ["Help", "Today's deals", "About us", "Contact"];
    const { client } = routedClient((_c, index) =>
      index >= 4 ? decisionReply(cannotContinue("Me detengo.")) : decisionReply(act({ action: "click", advances: 1, target: { role: "link", name: names[index]! } })),
    );
    const result = await runCases(options(driver, client, { cases: [makeCase("TC-001", { steps: ["One", "Two", "Three", "Four"] })] }));
    // failed, failed, ok, failed: never three in a row, so the loop ends by its own choice (after the pushbacks).
    expect(result.cases[0]!.reason).toContain("El agente no pudo continuar");
  });

  it("stops at 25 actions", async () => {
    const { driver, log } = fakeDriver({ pages: { [BASE_URL]: { text: `URL: ${BASE_URL}\nCONTENT:\n${items}` } } });
    const { client, calls } = routedClient((_call, index) => stepAt(index));
    const result = await runCases(options(driver, client, { cases: [long()] }));
    expect(calls).toHaveLength(25);
    expect(log.performed).toHaveLength(25);
    expect(result.cases[0]).toMatchObject({ verdict: "blocked", reason: expect.stringContaining("limit of 25 actions"), reached: 25, totalSteps: 30 });
    expect(userContent(calls[24]!)).toContain('"remainingActions":1');
  });

  it("keeps only the last 12 history entries in a request", async () => {
    const { driver } = fakeDriver({ pages: { [BASE_URL]: { text: `URL: ${BASE_URL}\n${items}` } } });
    const { client, calls } = routedClient((_call, index) => stepAt(index));
    await runCases(options(driver, client, { cases: [long()] }));
    expect(inputOf(calls[24]!).history).toHaveLength(12);
  });

  it("a budget that ends keeps the partial results and blocks the running case and the rest (X-44, AC-X22)", async () => {
    const { driver } = shop();
    const { client, calls } = scriptedClient([...searchSteps, checkProduct]);
    const { events, onEvent } = collect();
    const result = await runCases(options(driver, client, { cases: [headphones, makeCase("TC-002"), makeCase("TC-003")], tokenBudget: 2 * TOKENS_PER_CALL + 5, onEvent }));

    expect(calls).toHaveLength(3);
    expect(result.budgetExhausted).toBe(true);
    expect(result.tokenBudget).toBe(2 * TOKENS_PER_CALL + 5);
    expect(result.usage?.totalTokens).toBe(3 * TOKENS_PER_CALL);
    expect(result.cases.map((item) => `${item.caseId}:${item.verdict}`)).toEqual(["TC-001:blocked", "TC-002:blocked", "TC-003:blocked"]);
    expect(result.cases[0]!.reason).toContain("token budget");
    expect(result.cases[0]!.trace).toHaveLength(2);
    expect(result.cases[1]!.reason).toContain("token budget");
    expect(result.totals).toEqual({ passed: 0, failed: 0, blocked: 3 });
    expect(events.filter((event) => event.type === "case_finished")).toHaveLength(3);
    expect(RunResultSchema.safeParse(result).success).toBe(true);
  });

  it("a budget that is never reached does not flag the run", async () => {
    const { driver } = shop();
    const { client } = scriptedClient([...searchSteps, checkProduct]);
    const result = await runCases(options(driver, client));
    expect(result.budgetExhausted).toBe(false);
    expect(result.tokenBudget).toBe(400_000);
  });

  it("refuses a budget that is not a positive whole number before opening anything", async () => {
    const { driver, log } = shop();
    const { client } = scriptedClient([cannotContinue()]);
    await expect(runCases(options(driver, client, { tokenBudget: 0 }))).rejects.toBeInstanceOf(RunInputError);
    expect(log.resets).toBe(0);
    expect(log.closes).toBe(1);
  });

  it("a run past its time limit ends timed_out and keeps what it has", async () => {
    const { driver } = shop({ perform: () => new Promise(() => undefined) });
    const { client } = scriptedClient([...searchSteps, checkProduct]);
    const result = await runCases(options(driver, client, { limits: { runTimeoutMs: 30 } }));
    expect(result.status).toBe("timed_out");
    expect(result.cases[0]).toMatchObject({ verdict: "blocked", reason: expect.stringContaining("minute limit") });
  });
});

describe("runCases: what the agent may not do (X-48, X-29)", () => {
  const buy = act({ action: "click", advances: 1, target: { role: "button", name: "Buy now" } }, "Compro el producto.");
  const withBuy = { pages: { [BASE_URL]: { text: `URL: ${BASE_URL}\nCONTENT:\n- button "Buy now"\n- link "Help"` } } };

  it.each(["Buy now", "Place your order", "Pagar", "Comprar ahora", "Eliminar mi cuenta", "Confirm payment"])("refuses a click on %s unless the case asks for it", async (name) => {
    const { driver, log } = fakeDriver({ pages: { [BASE_URL]: { text: `URL: ${BASE_URL}\nCONTENT:\n- button "${name}"` } } });
    const { client, calls } = scriptedClient([act({ action: "click", advances: 1, target: { role: "button", name } }), cannotContinue("No sigo.")]);
    const result = await runCases(options(driver, client));
    expect(log.performed).toEqual([]);
    expect(result.cases[0]!.trace[0]).toMatchObject({ status: "refused" });
    expect(userContent(calls[1]!)).toContain("looks like a purchase");
    expect(result.cases[0]!.verdict).toBe("blocked");
  });

  it("allows it when that exact text is in the case", async () => {
    const { driver, log } = fakeDriver(withBuy);
    const asked = makeCase("TC-001", { title: "Buy now button works", steps: ["Press Buy now"], expectedResult: "The order is confirmed" });
    const { client } = scriptedClient([buy, cannotContinue("Listo.")]);
    await runCases(options(driver, client, { cases: [asked] }));
    expect(log.performed).toHaveLength(1);
  });

  it("refuses a goto that leaves the site and tells the model", async () => {
    const { driver, log } = fakeDriver(withBuy);
    const { client, calls } = scriptedClient([act({ action: "goto", advances: 1, url: "https://evil.example/x" }), cannotContinue("No sigo.")]);
    const result = await runCases(options(driver, client));
    expect(log.performed).toEqual([]);
    expect(log.opened).toEqual([BASE_URL]);
    expect(result.cases[0]!.trace[0]).toMatchObject({ status: "refused" });
    expect(userContent(calls[1]!)).toContain("another origin");
  });

  it("an action on a target that is not in the observation is rejected and repaired once (the Amazon bug)", async () => {
    const { driver, log } = shop();
    const { client, calls } = routedClient((_call, index) =>
      decisionReply(
        index === 0
          ? act({ action: "click", advances: 1, target: { text: "Auriculares inalámbricos" } })
          : act({ action: "fill", advances: 1, target: { role: "searchbox", name: "Search the store" }, value: "auriculares" }),
      ),
    );
    await runCases(options(driver, client, { cases: [headphones] }));
    expect(userContent(calls[1]!)).toBe(userContent(calls[0]!));
    expect(JSON.stringify(calls[1]!.messages.at(-1))).toContain("is not in the page observation");
    expect(log.performed[0]!.step).toMatchObject({ action: "fill" });
  });

  it("blocks a case that needs a placeholder without a value, before typing anything", async () => {
    const { driver, log } = fakeDriver({ pages: { [BASE_URL]: { text: `URL: ${BASE_URL}\n- textbox "Username"` } } });
    const { client } = scriptedClient([act({ action: "fill", advances: 1, target: { label: "Username" }, value: "{{username}}" })]);
    const result = await runCases(options(driver, client, { placeholderNames: ["username"] }));
    expect(log.performed).toEqual([]);
    expect(result.cases[0]).toMatchObject({ verdict: "blocked", reason: expect.stringContaining("Missing test data for: {{username}}") });
  });

  it("blocks the case when a click leads to a host that is not allowed", async () => {
    const { driver } = shop({ perform: (step) => (step.action === "click" ? { ok: false, kind: "blocked_navigation", observed: "Navigation to «iana.org» was blocked." } : { ok: true }) });
    const { client } = scriptedClient([act({ action: "click", advances: 1, target: { role: "link", name: "Help" } })]);
    const result = await runCases(options(driver, client));
    expect(result.cases[0]).toMatchObject({ verdict: "blocked", reason: expect.stringContaining("«iana.org»") });
  });

  it("blocks a case whose app cannot be reached", async () => {
    const unreachable = fakeDriver({ openResult: () => ({ ok: false, kind: "error", observed: "net::ERR_NAME_NOT_RESOLVED" }) });
    const { client, calls } = scriptedClient([cannotContinue()]);
    const result = await runCases(options(unreachable.driver, client));
    expect(result.cases[0]).toMatchObject({ verdict: "blocked", reason: expect.stringContaining("could not be reached") });
    expect(calls).toHaveLength(0);
  });

  it("a robot wall ends the case at once as blocked, with the agent's words, the ways it tried and what the page is (X-69)", async () => {
    const { driver } = fakeDriver({ snapshotText: () => `URL: ${BASE_URL}\nTITLE: Shop\n${BOT_WALL_NOTICE}\nCONTENT:\n- link "Help"` });
    const { client, calls } = scriptedClient([act({ action: "click", advances: 1, target: { role: "link", name: "Help" } }), cannotContinue("La página pide resolver un captcha.")]);
    const result = await runCases(options(driver, client));
    // Accepted on the first answer: no pushback, so exactly two decisions.
    expect(calls).toHaveLength(2);
    expect(result.cases[0]).toMatchObject({ verdict: "blocked" });
    expect(result.cases[0]!.reason).toBe(
      "El agente no pudo continuar: La página pide resolver un captcha. Formas que probó: clic por nombre (rol). La página parece una verificación de robots (CAPTCHA).",
    );
  });

  it("a model reply that stays invalid is a failed decision, and an ICA failure blocks the case", async () => {
    const { driver } = shop();
    const garbage = routedClient(() => "not json");
    const invalid = await runCases(options(driver, garbage.client));
    expect(invalid.cases[0]).toMatchObject({ verdict: "blocked", reason: expect.stringContaining("Three consecutive decisions failed") });
    expect(garbage.calls).toHaveLength(6);

    const broken = routedClient(() => new Error("connection reset"));
    const down = await runCases(options(driver, broken.client));
    expect(down.cases[0]!.reason).toContain("The model could not decide");
  });
});

describe("runCases: an image after every executed step (X-54, X-55, AC-X30, AC-X31)", () => {
  const invented = readyToCheck([{ action: "expect_visible", advances: 2, target: { text: "Free shipping" } }]);

  it("takes one after each executed step, ok or failed, action or check, and none for a refused decision", async () => {
    const { driver, log } = shop({
      perform: (step) =>
        step.action === "click" && "name" in step.target && step.target.name === "Help" ? { ok: false, kind: "target_not_found", observed: "No match for the target." } : { ok: true },
    });
    const order: string[] = [];
    const take = driver.screenshot;
    const perform = driver.perform;
    driver.perform = async (step, performOptions) => {
      order.push(`perform:${step.action}`);
      return perform(step, performOptions);
    };
    driver.screenshot = async (label) => {
      order.push(`shot:${label}`);
      return take(label);
    };
    // A step that fails, a refused (invented) check, then the way to the product and a check that holds.
    const { client } = scriptedClient([
      act({ action: "click", advances: 1, target: { role: "link", name: "Help" } }, "Pruebo la ayuda."),
      ...searchSteps,
      invented,
      checkProduct,
    ]);
    const { events, onEvent } = collect();
    const result = await runCases(options(driver, client, { onEvent }));

    const trace = result.cases[0]!.trace;
    expect(result.cases[0]!.verdict).toBe("passed");
    const executed = trace.filter((entry) => entry.status !== "refused");
    const refused = trace.filter((entry) => entry.status === "refused");
    expect(refused.length).toBeGreaterThan(0);
    expect(trace.some((entry) => entry.status === "failed")).toBe(true);
    // Every executed step has its image (and it is the id the driver returned); no refused one has any.
    expect(executed.every((entry) => entry.screenshot === `TC-001-step-${entry.index}.png`)).toBe(true);
    expect(refused.every((entry) => entry.screenshot === undefined)).toBe(true);
    expect(log.screenshots).toEqual(executed.map((entry) => `TC-001-step-${entry.index}`));
    // The image is taken AFTER the step ran, never before.
    expect(order[0]).toBe("perform:click");
    expect(order[1]).toBe("shot:TC-001-step-1");
    // The live event carries the same id, and a refused decision's event has none.
    for (const event of events.filter((item) => item.type === "step_finished")) {
      const entry = trace[event.index - 1]!;
      expect(event.screenshot, `step ${event.index}`).toBe(entry.screenshot);
    }
    expect(RunResultSchema.safeParse(result).success).toBe(true);
  });

  it("an image that cannot be taken (it throws or returns nothing) leaves the step and the verdict as they were", async () => {
    for (const failing of [
      async () => {
        throw new Error("screenshot failed");
      },
      async () => "  ",
    ]) {
      const { driver } = shop();
      driver.screenshot = failing;
      const { client } = scriptedClient([...searchSteps, checkProduct]);
      const result = await runCases(options(driver, client));
      expect(result.cases[0]).toMatchObject({ verdict: "passed", reached: 2 });
      expect(result.cases[0]!.trace.map((entry) => entry.status)).toEqual(["ok", "ok", "ok", "ok"]);
      expect(result.cases[0]!.trace.every((entry) => entry.screenshot === undefined)).toBe(true);
    }
  });

  it("is skipped when the run was cancelled, and a cancel during the image ends the run at once", async () => {
    const early = new AbortController();
    const first = shop({
      perform: (step) => {
        if (step.action === "fill") early.abort();
        return { ok: true };
      },
    });
    const { client } = scriptedClient([...searchSteps, checkProduct]);
    const skipped = await runCases(options(first.driver, client, { signal: early.signal }));
    expect(skipped.status).toBe("cancelled");
    expect(first.log.screenshots).toEqual([]);

    const during = new AbortController();
    const second = shop();
    second.driver.screenshot = () => {
      during.abort();
      return new Promise<string>(() => undefined);
    };
    const started = performance.now();
    const result = await runCases(options(second.driver, scriptedClient([...searchSteps, checkProduct]).client, { signal: during.signal }));
    expect(performance.now() - started).toBeLessThan(2000);
    expect(result.status).toBe("cancelled");
    expect(second.log.closes).toBe(1);
    // The step that had run keeps its result, only without an image.
    expect(result.cases[0]!.trace[0]).toMatchObject({ status: "ok" });
    expect(result.cases[0]!.trace[0]!.screenshot).toBeUndefined();
  });

  it("does not use the step's time limit nor the token budget, and no image or its id reaches the model", async () => {
    const { driver, log } = shop();
    const { client, calls } = scriptedClient([...searchSteps, checkProduct]);
    const result = await runCases(options(driver, client, { limits: { stepTimeoutMs: 1234 } }));
    expect(log.performed.every((item) => item.timeoutMs === 1234)).toBe(true);
    expect(log.screenshots).toHaveLength(4);
    // Tokens count only the model's calls: 4 decisions, whatever the number of images.
    expect(result.usage?.totalTokens).toBe(4 * TOKENS_PER_CALL);
    expect(JSON.stringify(calls)).not.toMatch(/\.png|screenshot/i);
  });

  it("a navigation to a host that is not allowed still leaves an image of the step", async () => {
    const { driver, log } = shop({ perform: (step) => (step.action === "click" ? { ok: false, kind: "blocked_navigation", observed: "Blocked host other.example." } : { ok: true }) });
    const { client } = scriptedClient([act({ action: "click", advances: 1, target: { role: "link", name: "Help" } }, "Sigo un enlace.")]);
    const result = await runCases(options(driver, client));
    expect(result.cases[0]).toMatchObject({ verdict: "blocked" });
    expect(result.cases[0]!.trace[0]).toMatchObject({ status: "failed", screenshot: "TC-001-step-1.png" });
    expect(log.screenshots).toEqual(["TC-001-step-1"]);
  });
});

describe("runCases: cancel and cleanup (X-15)", () => {
  it("cancelling closes the driver, ends the case blocked and keeps the results so far", async () => {
    const controller = new AbortController();
    const { driver, log } = shop({
      perform: (step) => {
        if (step.action === "press") {
          controller.abort();
          return new Promise(() => undefined);
        }
        return { ok: true };
      },
    });
    const { client } = scriptedClient([...searchSteps, checkProduct]);
    const result = await runCases(options(driver, client, { cases: [headphones, makeCase("TC-002")], signal: controller.signal }));
    expect(result.status).toBe("cancelled");
    expect(log.closes).toBe(1);
    expect(result.cases.map((item) => item.caseId)).toEqual(["TC-001"]);
    expect(result.cases[0]).toMatchObject({ verdict: "blocked", reason: expect.stringContaining("cancelled") });
    expect(result.cases[0]!.trace).toHaveLength(1);
  });

  it("closes the driver even when the run is refused", async () => {
    const { driver, log } = shop();
    const { client } = scriptedClient([cannotContinue()]);
    await expect(runCases(options(driver, client, { cases: Array.from({ length: 21 }, (_, index) => makeCase(`TC-${String(index + 1).padStart(3, "0")}`)) }))).rejects.toBeInstanceOf(RunInputError);
    expect(log.closes).toBe(1);
  });
});

describe("runCases: test data never leaves the runner (X-27)", () => {
  it("substitutes the value only for the driver; no model request, event, trace or result carries it, snapshots included", async () => {
    // The page shows what was typed, as a real form does.
    let typed = "";
    const { driver, log } = fakeDriver({
      snapshotText: () => `URL: ${BASE_URL}\nTITLE: Login ${typed}\nCONTENT:\n- textbox "Username" = "${typed}"\n- link "Help"\n- text: Hello ${typed}`,
      perform: (step, performOptions) => {
        if (step.action === "fill") typed = performOptions.value ?? "";
        return { ok: true };
      },
    });
    const login = makeCase("TC-001", { title: "Log in", steps: ["Enter the user name", "Look at the page"], testData: [`user: ${SENTINEL}`], expectedResult: "The user name is shown" });
    const { client, calls } = scriptedClient([
      act({ action: "fill", advances: 1, target: { label: "Username" }, value: "{{username}}" }, "Escribo el usuario."),
      act({ action: "click", advances: 2, target: { role: "link", name: "Help" } }, "Miro la ayuda."),
      readyToCheck([{ action: "expect_text", advances: 2, target: { role: "textbox", name: "Username" }, text: "user name" }]),
    ]);
    const { events, onEvent } = collect();
    const result = await runCases(options(driver, client, { cases: [login], testData: { username: SENTINEL }, onEvent }));

    expect(log.performed[0]!.value).toBe(SENTINEL);
    expect(result.cases[0]!.verdict).toBe("passed");
    expect(calls.length).toBeGreaterThan(2);
    // The page did show the value, and the model request has it redacted.
    expect(userContent(calls[1]!)).toContain("[redacted]");
    for (const [label, content] of [
      ["model requests", JSON.stringify(calls)],
      ["events", JSON.stringify(events)],
      ["result", JSON.stringify(result)],
    ] as const) {
      expect(content, label).not.toContain(SENTINEL);
    }
    // The placeholder, not the value, is in the trace.
    expect(result.cases[0]!.trace[0]!.description).toBe('Fill label "Username" with "{{username}}"');
  });
});
