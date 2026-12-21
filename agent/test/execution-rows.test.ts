import { describe, expect, it } from "vitest";
import { RunEventSchema, RunResultSchema, deriveFromGherkin, executionsOf, exampleRows, type GherkinCase, type RunEvent, type TestCase } from "../src/contract/index.js";
import { RunInputError, createRedactor, runCases, type RunCasesOptions } from "../src/execution/index.js";
import { missingDataReason, outlineVerdict } from "../src/execution/run-rows.js";
import { act, cannotContinue, deps, fakeDriver, makeCase, readyToCheck, scriptedClient, verificationReply, type FakeDecision } from "./execution-fixtures.js";

/**
 * A Scenario Outline runs once per row of its Examples table (G-14, AC-G9): the row's values are that run's test data,
 * a row with an empty cell is not run, and the values never reach a model, an event or a result (X-27).
 */

const SITE = "https://shop.example.test/";
const INVENTORY = `${SITE}inventory.html`;
const LOGIN_PAGE = `URL: ${SITE}\nTITLE: Swag Labs\nCONTENT:\n- textbox "Username"\n- textbox "Password"\n- button "Login"`;
const INVENTORY_PAGE = `URL: ${INVENTORY}\nTITLE: Swag Labs\nHEADINGS:\n- heading "Products"\nCONTENT:\n- link "Sauce Labs Backpack"`;
const ERROR_TEXT = "Epic sadface: Username and password do not match any user in this service";
const ERROR_PAGE = `URL: ${SITE}\nTITLE: Swag Labs\nHEADINGS:\n- heading "${ERROR_TEXT}"\nCONTENT:\n- textbox "Username"\n- textbox "Password"\n- button "Login"`;

const GOOD_USER = "Zq7-GOOD-USER-8841";
const GOOD_PASSWORD = "Zq7-GOOD-PASS-1170";
const BAD_USER = "Zq7-BAD-USER-5532";
const BAD_PASSWORD = "Zq7-BAD-PASS-9907";
const VALUES = [GOOD_USER, GOOD_PASSWORD, BAD_USER, BAD_PASSWORD];

const outline = (rows: string[][], id = "TC-001"): TestCase => {
  const gherkin: GherkinCase = {
    given: ["la página de inicio de sesión está abierta"],
    when: ["el usuario inicia sesión con <usuario> y <clave>"],
    then: ['la página muestra "<mensaje>"'],
    examples: { columns: ["usuario", "clave", "mensaje"], rows },
  };
  const derived = deriveFromGherkin(gherkin);
  return makeCase(id, { title: "Inicio de sesión con varias cuentas", ...derived, gherkin });
};

/** A login page that accepts only one pair; the page after the click is the inventory or the error. */
function loginSite() {
  let text = LOGIN_PAGE;
  const typed: Record<string, string> = {};
  return fakeDriver({
    pages: { [SITE]: { text: LOGIN_PAGE } },
    snapshotText: () => text,
    openResult: () => {
      text = LOGIN_PAGE;
      return undefined;
    },
    perform: (step, performOptions) => {
      if (step.action === "fill" && "label" in step.target) typed[step.target.label] = performOptions.value ?? "";
      if (step.action === "click" && "role" in step.target && step.target.name === "Login") {
        text = typed["Username"] === GOOD_USER && typed["Password"] === GOOD_PASSWORD ? INVENTORY_PAGE : ERROR_PAGE;
        return { ok: true };
      }
      const wanted = step.action === "expect_text" ? step.text : step.action === "expect_visible" && "text" in step.target ? step.target.text : undefined;
      if (wanted !== undefined) return text.includes(`"${wanted}"`) ? { ok: true } : { ok: false, kind: "check_failed", observed: "The check did not hold within the time limit." };
      return { ok: true };
    },
  });
}

const login: FakeDecision[] = [
  act({ action: "fill", advances: 1, target: { label: "Username" }, value: "{{usuario}}" }, "Escribo el usuario."),
  act({ action: "fill", advances: 1, target: { label: "Password" }, value: "{{clave}}" }, "Escribo la clave."),
  act({ action: "click", advances: 1, target: { role: "button", name: "Login" } }, "Pulso Login."),
];
/**
 * The model cannot know the expected message (it is a value of the table): it proposes a check on something that is
 * not on the page. The RUNNER looks for the quoted message, which is what decides the row.
 */
const checkSomething = readyToCheck([{ action: "expect_text", advances: 1, target: { text: "Elemento inexistente" }, text: "Elemento inexistente" }], "Intento comprobar el resultado.");

/** Row 1 is valid and expects "Products"; row 2 is invalid and expects the error message; row 3 has an empty password. */
const TABLE = [
  [GOOD_USER, GOOD_PASSWORD, "Products"],
  [BAD_USER, BAD_PASSWORD, ERROR_TEXT],
  [GOOD_USER, "", "Products"],
];

function options(driver: ReturnType<typeof fakeDriver>["driver"], client: ReturnType<typeof scriptedClient>["client"], extra: Partial<RunCasesOptions> = {}): RunCasesOptions {
  return { cases: [outline(TABLE)], driver, deps: deps(client), baseUrl: SITE, dataAuthorization: { classification: "synthetic" }, ...extra };
}

const collect = () => {
  const events: RunEvent[] = [];
  return { events, onEvent: (event: RunEvent) => void events.push(event) };
};

describe("runCases: a Scenario Outline runs once per row (G-14, AC-G9)", () => {
  // Row 1 is valid, row 2 is invalid and its expectation is the error message, row 3 has an empty cell.
  const script = [...login, checkSomething, ...login, checkSomething];
  /** A judgement by meaning is never needed: the quoted message decides. If one is asked for, the test fails on its verdict. */
  const semantic = () => verificationReply(false, "", "No debería haberse pedido una interpretación.");

  it("runs 3 rows: two run with their own values, the one with an empty cell is blocked without running", async () => {
    const { driver, log } = loginSite();
    const { client, calls } = scriptedClient(script, semantic);
    const result = await runCases(options(driver, client));

    expect(RunResultSchema.safeParse(result).success).toBe(true);
    const testCase = result.cases[0]!;
    expect(testCase.rows!.map((row) => [row.index, row.total, row.verdict])).toEqual([
      [1, 3, "passed"],
      [2, 3, "passed"],
      [3, 3, "blocked"],
    ]);
    expect(testCase.rows![2]).toMatchObject({ reason: "falta el dato clave", trace: [], reached: 0 });
    expect(testCase.rows![0]!.columns).toEqual(["usuario", "clave", "mensaje"]);
    // No row failed, one is blocked: the case is blocked, with the row named.
    expect(testCase.verdict).toBe("blocked");
    expect(testCase.reason).toBe("Ejemplo 3 de 3: falta el dato clave");
    expect(result.totals).toEqual({ passed: 0, failed: 0, blocked: 1 });
    // Each row typed ITS values, and the blocked one opened nothing.
    expect(log.performed.filter((entry) => entry.step.action === "fill").map((entry) => entry.value)).toEqual([GOOD_USER, GOOD_PASSWORD, BAD_USER, BAD_PASSWORD]);
    expect(log.resets).toBe(2);
    expect(calls).toHaveLength(8);
    // The case shows the row that best explains it: the first that ran.
    expect(testCase.trace).toEqual(testCase.rows![0]!.trace);
  });

  it("row 2 passes because its expectation is the error message: the runner looks for the quoted value, literally", async () => {
    const { driver, log } = loginSite();
    const { client } = scriptedClient(script, semantic);
    const result = await runCases(options(driver, client));
    for (const [index, wanted] of [
      [0, "Products"],
      [1, ERROR_TEXT],
    ] as const) {
      const checks = result.cases[0]!.rows![index]!.trace.filter((entry) => entry.step?.action === "expect_visible" && entry.status === "ok");
      expect(checks, `row ${index + 1}`).toHaveLength(1);
      expect(checks[0]!.verifiedBy).toBe("literal");
      expect(log.performed.some((entry) => entry.step.action === "expect_visible" && "target" in entry.step && "text" in entry.step.target && entry.step.target.text === wanted)).toBe(true);
    }
  });

  it("is failed when any row fails, even if the others pass or are blocked: a wrong literal still fails", async () => {
    // Row 2 (invalid login) expects "Products": the error page does not show it.
    const table = [TABLE[0]!, [BAD_USER, BAD_PASSWORD, "Products"], TABLE[2]!];
    const { driver } = loginSite();
    const { client } = scriptedClient(script, semantic);
    const result = await runCases(options(driver, client, { cases: [outline(table)] }));
    expect(result.cases[0]!.rows!.map((row) => row.verdict)).toEqual(["passed", "failed", "blocked"]);
    expect(result.cases[0]).toMatchObject({ verdict: "failed" });
    // The failure of the case is that of the row that failed, and it says what the page showed.
    expect(result.cases[0]!.failure).toEqual(result.cases[0]!.rows![1]!.failure);
    expect(result.cases[0]!.failure!.observed).toContain("The page shows");
    expect(result.cases[0]!.trace).toEqual(result.cases[0]!.rows![1]!.trace);
    expect(result.totals).toEqual({ passed: 0, failed: 1, blocked: 0 });
  });

  it("is passed only when every row passes", async () => {
    const { driver } = loginSite();
    const { client } = scriptedClient(script, semantic);
    const result = await runCases(options(driver, client, { cases: [outline(TABLE.slice(0, 2))] }));
    expect(result.cases[0]).toMatchObject({ verdict: "passed" });
    expect(result.cases[0]!.reason).toBeUndefined();
    expect(result.totals).toEqual({ passed: 1, failed: 0, blocked: 0 });
  });

  it("a table where every cell is empty runs nothing and blocks every row, naming the columns", async () => {
    const { driver, log } = loginSite();
    const { client, calls } = scriptedClient(script, semantic);
    const result = await runCases(options(driver, client, { cases: [outline([["", "", ""], ["", "", ""]])] }));
    expect(result.cases[0]!.rows!.map((row) => row.reason)).toEqual(["faltan los datos usuario, clave, mensaje", "faltan los datos usuario, clave, mensaje"]);
    expect(result.cases[0]!.verdict).toBe("blocked");
    expect(calls).toHaveLength(0);
    expect(log.opened).toEqual([]);
    expect(missingDataReason(["usuario"])).toBe("falta el dato usuario");
  });

  it("emits its own events for each row: 'Ejemplo 1 de 3', one case start and one case end", async () => {
    const { driver } = loginSite();
    const { client } = scriptedClient(script, semantic);
    const { events, onEvent } = collect();
    await runCases(options(driver, client, { onEvent }));

    for (const event of events) expect(RunEventSchema.safeParse(event).success, JSON.stringify(event).slice(0, 120)).toBe(true);
    expect(events.filter((event) => event.type === "case_started")).toHaveLength(1);
    expect(events.filter((event) => event.type === "case_finished")).toHaveLength(1);
    expect(events.filter((event) => event.type === "row_started").map((event) => (event as { row: unknown }).row)).toEqual([
      { index: 1, total: 3 },
      { index: 2, total: 3 },
      { index: 3, total: 3 },
    ]);
    expect(events.filter((event) => event.type === "row_finished")).toHaveLength(3);
    // Step events of a row say which row they are in; the case-level events do not.
    const steps = events.filter((event) => event.type === "step_started" || event.type === "step_finished");
    expect(steps.length).toBeGreaterThan(0);
    for (const event of steps) expect((event as { row?: unknown }).row).toBeDefined();
    // The order is: case start, then each row start/steps/end, then the case end.
    const kinds = events.map((event) => event.type).filter((type) => type.startsWith("row_") || type.startsWith("case_s") || type === "case_finished");
    expect(kinds[0]).toBe("case_started");
    expect(kinds.at(-1)).toBe("case_finished");
  });

  it("never lets a row value reach a model request, an event or the result (X-27, AC-G6)", async () => {
    const { driver } = loginSite();
    const { client, calls } = scriptedClient(script, semantic);
    const { events, onEvent } = collect();
    const result = await runCases(options(driver, client, { onEvent, testData: { base: "Zq7-GLOBAL-VALUE-4410" } }));
    for (const [label, content] of [
      ["model requests", JSON.stringify(calls)],
      ["events", JSON.stringify(events)],
      ["result", JSON.stringify(result)],
    ] as const) {
      for (const value of [...VALUES, "Zq7-GLOBAL-VALUE-4410"]) expect(content, `${label}: ${value}`).not.toContain(value);
    }
    // The model reads the names, and neither the table nor the Gherkin.
    const sent = JSON.stringify(calls);
    expect(sent).toContain("{{usuario}}");
    expect(sent).not.toContain('"examples"');
    expect(sent).not.toContain('"gherkin"');
    // The page showed the typed values... which the model request redacts.
    expect(result.cases[0]!.rows![0]!.trace[0]!.description).toBe('Fill label "Username" with "{{usuario}}"');
  });

  it("the data of the run stays available to the rows: a column wins over a global name", async () => {
    const { driver, log } = loginSite();
    const { client } = scriptedClient(script, semantic);
    await runCases(options(driver, client, { cases: [outline(TABLE.slice(0, 1))], testData: { usuario: "Zq7-OVERRIDDEN", otro: "x-other-value" } }));
    expect(log.performed.find((entry) => entry.step.action === "fill")!.value).toBe(GOOD_USER);
  });

  it("a plain Gherkin case (no table) runs once, as any case, with no rows", async () => {
    const gherkin: GherkinCase = { given: [], when: ["el usuario abre la tienda"], then: ["se muestra la cuenta del usuario"] };
    const plain = makeCase("TC-001", { ...deriveFromGherkin(gherkin), gherkin });
    expect(exampleRows(plain.gherkin)).toEqual([]);
    expect(executionsOf(plain)).toBe(1);
    const { driver } = loginSite();
    const { client } = scriptedClient([act({ action: "click", advances: 1, target: { role: "button", name: "Login" } }), checkSomething], () => verificationReply(true, "Login", "Muestra la página."));
    const result = await runCases(options(driver, client, { cases: [plain] }));
    expect(result.cases[0]).not.toHaveProperty("rows");
  });

  it("a cancel in the middle of a row keeps the rows so far and blocks the rest with the reason", async () => {
    const controller = new AbortController();
    const { driver } = fakeDriver({
      pages: { [SITE]: { text: LOGIN_PAGE } },
      perform: () => {
        controller.abort();
        return { ok: true };
      },
    });
    const { client } = scriptedClient(script, semantic);
    const result = await runCases(options(driver, client, { signal: controller.signal, cases: [outline(TABLE.slice(0, 2))] }));
    expect(result.status).toBe("cancelled");
    expect(result.cases[0]!.rows).toHaveLength(2);
    expect(result.cases[0]!.rows!.every((row) => row.verdict === "blocked")).toBe(true);
    expect(result.cases[0]!.verdict).toBe("blocked");
  });
});

describe("limits of a run with outlines (G-14)", () => {
  const manyRows = (count: number) => Array.from({ length: count }, (_, index) => [`user${index}`, `pass${index}`, "Products"]);
  const idle = () => scriptedClient([cannotContinue()]);

  it("counts every row as one execution: more than 30 is refused before anything opens, with the rule named", async () => {
    const { driver, log } = loginSite();
    const { client } = idle();
    const cases = [outline(manyRows(8), "TC-001"), outline(manyRows(8), "TC-002"), outline(manyRows(8), "TC-003"), outline(manyRows(8), "TC-004")];
    await expect(runCases(options(driver, client, { cases }))).rejects.toThrow(RunInputError);
    await expect(runCases(options(driver, client, { cases }))).rejects.toThrow(/at most 30 executions.*received 32/);
    expect(log.opened).toEqual([]);
    expect(log.closes).toBeGreaterThan(0);
  });

  it("30 executions are accepted (3 cases of 10 rows, or 20 cases with outlines up to the total)", async () => {
    expect(executionsOf(outline(manyRows(10)))).toBe(10);
    const { driver } = loginSite();
    const { client } = idle();
    const controller = new AbortController();
    controller.abort();
    const cases = [outline(manyRows(10), "TC-001"), outline(manyRows(10), "TC-002"), outline(manyRows(10), "TC-003")];
    // Already cancelled: validation passes (nothing throws) and nothing runs.
    const result = await runCases(options(driver, client, { cases, signal: controller.signal }));
    expect(result.status).toBe("cancelled");
  });
});

describe("the verdict of an outline and the redactor", () => {
  it("failed beats blocked beats passed", () => {
    expect(outlineVerdict([{ verdict: "passed" }, { verdict: "passed" }])).toBe("passed");
    expect(outlineVerdict([{ verdict: "passed" }, { verdict: "blocked" }])).toBe("blocked");
    expect(outlineVerdict([{ verdict: "blocked" }, { verdict: "failed" }, { verdict: "passed" }])).toBe("failed");
    expect(outlineVerdict([])).toBe("blocked");
  });

  it("the case that goes to a model carries no Gherkin, so no table", () => {
    const masked = createRedactor({ usuario: GOOD_USER }).maskCase(outline(TABLE));
    expect(masked).not.toHaveProperty("gherkin");
    expect(JSON.stringify(masked)).not.toContain(GOOD_USER);
  });
});
