import { describe, expect, it } from "vitest";
import {
  RunEventSchema,
  RunResultSchema,
  VerifyExpectationResponseSchema,
  type RunEvent,
} from "../src/contract/index.js";
import { runCases, type RunCasesOptions } from "../src/execution/index.js";
import { PAGE_TEXT_HEADER, describePage, groundCheck, isEvidenceOnPage, quotedLiterals, withPageText } from "../src/execution/grounding.js";
import { verifyExpectation } from "../src/execution/verify-expectation.js";
import { VERIFY_SYSTEM_PROMPT } from "../src/execution/verify-prompt.js";
import { exportPlaywrightSpec } from "../src/execution/index.js";
import {
  TOKENS_PER_CALL,
  act,
  deps,
  fakeDriver,
  isVerifyCall,
  makeCase,
  readyToCheck,
  routedClient,
  scriptedClient,
  userContent,
  verificationReply,
  type SemanticRoute,
} from "./execution-fixtures.js";

/**
 * The expected result is INTENT, not a text to search for (the "catálogo de productos" bug): a literal check may only use
 * text that the case quotes verbatim or that the page shows. An expectation no literal text can prove is judged by meaning,
 * and the judge can only pass it with a quote that is really on the page.
 */

const SITE = "https://www.saucedemo.com/";
const INVENTORY = `${SITE}inventory.html`;

const LOGIN_PAGE = `URL: ${SITE}\nTITLE: Swag Labs\nCONTENT:\n- textbox "Username"\n- textbox "Password"\n- button "Login"`;
const INVENTORY_PAGE = `URL: ${INVENTORY}\nTITLE: Swag Labs\nNAVIGATION:\n- button "Open Menu"\nHEADINGS:\n- heading "Products"\nCONTENT:\n- link "Sauce Labs Backpack"\n- link "Sauce Labs Bike Light"\n- button "Add to cart" (x6)`;
const ERROR_PAGE = `URL: ${SITE}\nTITLE: Swag Labs\nHEADINGS:\n- heading "Epic sadface: Username and password do not match any user in this service"\nCONTENT:\n- textbox "Username"\n- textbox "Password"\n- button "Login"`;

/** The case of the user's screenshot: Spanish prose that describes an outcome, on an English site. */
const catalog = makeCase("TC-001", {
  title: "Acceso al catálogo mediante inicio de sesión",
  steps: ["Introducir standard_user en Username", "Introducir secret_sauce en Password", "Pulsar Login"],
  testData: ["Usuario: standard_user", "Contraseña: secret_sauce"],
  expectedResult: "Se muestra el catálogo de productos.",
});

const loginSteps = [
  act({ action: "fill", advances: 1, target: { label: "Username" }, value: "{{username}}" }, "Escribo el usuario."),
  act({ action: "fill", advances: 2, target: { label: "Password" }, value: "{{password}}" }, "Escribo la contraseña."),
  act({ action: "click", advances: 3, target: { role: "button", name: "Login" } }, "Pulso Login."),
];
/** What the model proposed in the screenshot: a literal check with a paraphrase that no page contains. */
const paraphrase = readyToCheck(
  [{ action: "expect_text", advances: 3, target: { text: "catálogo de productos" }, text: "catálogo de productos" }],
  "Compruebo el catálogo.",
);

/** A site that logs in only with the right user: the page after "Login" is the inventory or the error. */
function siteDriver(options: { loginWorks: boolean }) {
  return fakeDriver({
    pages: { [SITE]: { text: LOGIN_PAGE }, [INVENTORY]: { text: INVENTORY_PAGE } },
    perform: (step, _options, _call, control) => {
      if (step.action === "click" && "role" in step.target && step.target.name === "Login") {
        if (options.loginWorks) control.goTo(INVENTORY);
        return { ok: true };
      }
      if (step.action.startsWith("expect_")) return { ok: false, kind: "check_failed", observed: "The check did not hold within the time limit." };
      return { ok: true };
    },
  });
}

/** A driver whose page text is what the test says it is after the login click, and whose literal checks look at that text. */
function pageDriver(after: string, start = LOGIN_PAGE) {
  let text = start;
  return fakeDriver({
    pages: { [SITE]: { text: start } },
    snapshotText: () => text,
    perform: (step, options) => {
      if (step.action === "click" && "role" in step.target && step.target.name === "Login") {
        text = after;
        return { ok: true };
      }
      if (step.action === "expect_text") return text.includes(`"${step.text}"`) ? { ok: true } : { ok: false, kind: "check_failed", observed: "The check did not hold within the time limit." };
      if (step.action === "expect_visible") return text.includes(`"${"text" in step.target ? step.target.text : ""}"`) ? { ok: true } : { ok: false, kind: "check_failed", observed: "The check did not hold within the time limit." };
      void options;
      return { ok: true };
    },
  });
}

function options(driver: ReturnType<typeof fakeDriver>["driver"], client: ReturnType<typeof routedClient>["client"], extra: Partial<RunCasesOptions> = {}): RunCasesOptions {
  return {
    cases: [catalog],
    driver,
    deps: deps(client),
    baseUrl: SITE,
    dataAuthorization: { classification: "synthetic" },
    testData: { username: "standard_user", password: "secret_sauce" },
    ...extra,
  };
}

const evidenceOf = (value: string): SemanticRoute => () => verificationReply(true, value, "La página muestra la lista de productos del catálogo.");

describe("quoted literals and grounding of a check", () => {
  it("reads what the case quotes between quotation marks, curly quotes, guillemets and backticks, case-insensitively", () => {
    const testCase = makeCase("TC-001", {
      title: 'Login con "Standard_User"',
      steps: ["Pulsar «Login»", "Leer `Epic sadface: Username is required`", "Ver “Products” en pantalla"],
      expectedResult: 'Aparece "Epic sadface: Username is required".',
    });
    expect(quotedLiterals(testCase).sort()).toEqual(["epic sadface: username is required", "login", "products", "standard_user"]);
  });

  it("the paraphrase of the screenshot is neither quoted nor on the page: it is not grounded", () => {
    const grounding = groundCheck({ action: "expect_text", advances: 3, target: { text: "catálogo de productos" }, text: "catálogo de productos" }, catalog, INVENTORY_PAGE);
    expect(grounding.grounded).toBe(false);
    expect(grounding.reason).toContain("is not quoted in the case and is not shown on the page");
  });

  it("text the page shows right now is grounded (case-insensitive), but it is not the person's own words", () => {
    const heading = groundCheck({ action: "expect_text", advances: 3, target: { role: "heading", name: "Products" }, text: "products" }, catalog, INVENTORY_PAGE);
    expect(heading).toEqual({ grounded: true, quoted: false });
    expect(groundCheck({ action: "expect_visible", advances: 3, target: { text: "Sauce Labs Backpack" } }, catalog, INVENTORY_PAGE).grounded).toBe(true);
  });

  it("an exact message quoted in the case is grounded even when it is not on the page yet: a miss is then a real failure", () => {
    const testCase = makeCase("TC-001", { expectedResult: 'Aparece "Epic sadface: Username is required"' });
    const grounding = groundCheck({ action: "expect_text", advances: 1, target: { text: "Epic sadface: Username is required" }, text: "Epic sadface: Username is required" }, testCase, LOGIN_PAGE);
    expect(grounding).toEqual({ grounded: true, quoted: true });
  });

  it("the sections and notices of the observation are not page text", () => {
    for (const word of ["NAVIGATION", "HEADINGS", "CONTENT", "URL"]) {
      expect(groundCheck({ action: "expect_visible", advances: 1, target: { text: word } }, catalog, INVENTORY_PAGE).grounded, word).toBe(false);
    }
  });

  it("the element of an expect_text must be real too", () => {
    const grounding = groundCheck({ action: "expect_text", advances: 1, target: { role: "heading", name: "Catalog" }, text: "Products" }, catalog, INVENTORY_PAGE);
    expect(grounding.grounded).toBe(false);
    expect(grounding.reason).toContain('The element "catalog"');
  });

  it("an address is grounded when it is the page's, or written in the case; the bare root only on the root", () => {
    expect(groundCheck({ action: "expect_url", advances: 1, url: "/inventory.html" }, catalog, INVENTORY_PAGE)).toEqual({ grounded: true, quoted: false });
    expect(groundCheck({ action: "expect_url", advances: 1, url: "/cart.html" }, catalog, INVENTORY_PAGE).grounded).toBe(false);
    const written = makeCase("TC-001", { steps: ["Abrir /cart.html"] });
    expect(groundCheck({ action: "expect_url", advances: 1, url: "/cart.html" }, written, INVENTORY_PAGE)).toEqual({ grounded: true, quoted: true });
    expect(groundCheck({ action: "expect_url", advances: 1, url: "/" }, catalog, INVENTORY_PAGE).grounded).toBe(false);
    expect(groundCheck({ action: "expect_url", advances: 1, url: "/" }, catalog, LOGIN_PAGE).grounded).toBe(true);
  });
});

describe("evidence must be a real piece of the page", () => {
  it("accepts a name, a heading, the title or the address, in any case, and a whole observation line", () => {
    expect(isEvidenceOnPage("Products", INVENTORY_PAGE)).toBe(true);
    expect(isEvidenceOnPage("PRODUCTS", INVENTORY_PAGE)).toBe(true);
    expect(isEvidenceOnPage("/inventory.html", INVENTORY_PAGE)).toBe(true);
    expect(isEvidenceOnPage(`URL: ${INVENTORY}`, INVENTORY_PAGE)).toBe(true);
    expect(isEvidenceOnPage("Swag Labs", INVENTORY_PAGE)).toBe(true);
    expect(isEvidenceOnPage('heading "Products"', INVENTORY_PAGE)).toBe(true);
    expect(isEvidenceOnPage("Sauce Labs Backpack", INVENTORY_PAGE)).toBe(true);
  });

  it("refuses an invented, translated or empty quote, and the labels of the observation", () => {
    for (const invented of ["Catálogo de productos", "Product catalog", "", "   ", "HEADINGS", "NAVIGATION", "/cart.html"]) {
      expect(isEvidenceOnPage(invented, INVENTORY_PAGE), JSON.stringify(invented)).toBe(false);
    }
  });

  it("describes the page for a failure message: address, title, first headings and first visible text", () => {
    expect(describePage(ERROR_PAGE)).toBe(`URL ${SITE}; title "Swag Labs"; headings "Epic sadface: Username and password do not match any user in this service"`);
    expect(describePage(withPageText(LOGIN_PAGE, "Swag Labs\nProducts", 7000))).toBe(`URL ${SITE}; title "Swag Labs"; text "Swag Labs", "Products"`);
    expect(describePage("")).toBe("nothing it could read");
  });
});

describe("verifyExpectation: the operation", () => {
  const request = {
    testCase: catalog,
    observation: { url: INVENTORY, title: "Swag Labs", snapshot: INVENTORY_PAGE },
    dataAuthorization: { classification: "synthetic" as const },
  };

  it("answers met, evidence and reason, and the prompt keeps the page and the case as data", async () => {
    const { client, calls } = routedClient(() => "", undefined, evidenceOf("Products"));
    const response = await verifyExpectation(request, deps(client));
    expect(VerifyExpectationResponseSchema.safeParse(response).success).toBe(true);
    expect(response).toMatchObject({ status: "completed", verification: { met: true, evidence: "Products" } });
    expect(calls[0]!.messages[0]!.content).toBe(VERIFY_SYSTEM_PROMPT);
    expect(userContent(calls[0]!)).toContain("Se muestra el catálogo de productos.");
    expect(userContent(calls[0]!)).toContain('<page_observation>\nURL: https://www.saucedemo.com/inventory.html');
  });

  it("asks for ONE repair when the reply is not valid, then gives up", async () => {
    const replies = ["not json", verificationReply(true, "Products", "Se ve el encabezado.")];
    const { client, calls } = routedClient(() => "", undefined, () => replies[Math.min(calls.length - 1, 1)]!);
    const response = await verifyExpectation(request, deps(client));
    expect(response).toMatchObject({ status: "completed", verification: { met: true } });
    expect(calls).toHaveLength(2);

    const hopeless = routedClient(() => "", undefined, () => verificationReply(true, "", "Se ve."));
    const failed = await verifyExpectation(request, deps(hopeless.client));
    expect(failed).toMatchObject({ status: "failed", error: { code: "invalid_model_output" } });
    expect(hopeless.calls).toHaveLength(2);
  });

  it("a reply with other keys, or a met answer with no evidence, is not accepted as it is", async () => {
    const extra = routedClient(() => "", undefined, () => JSON.stringify({ kind: "ready_to_check", checks: [] }));
    expect(await verifyExpectation(request, deps(extra.client))).toMatchObject({ status: "failed" });
    const notMet = routedClient(() => "", undefined, () => JSON.stringify({ met: false, reason: "La página muestra otra cosa." }));
    expect(await verifyExpectation(request, deps(notMet.client))).toMatchObject({ status: "completed", verification: { met: false, evidence: "" } });
  });

  it("goes through the same gate as every operation: data that needs authorization is not sent", async () => {
    const { client, calls } = routedClient(() => "", undefined, evidenceOf("Products"));
    const response = await verifyExpectation({ ...request, dataAuthorization: { classification: "authorized", authorizationRef: "REF-1" } }, deps(client));
    expect(response).toMatchObject({ status: "blocked" });
    expect(calls).toHaveLength(0);
    expect(await verifyExpectation({ nonsense: true }, deps(client))).toMatchObject({ status: "failed" });
  });
});

describe("runCases: an expectation written as prose is judged by meaning (the screenshot case)", () => {
  it("TC-001: the paraphrase is never searched on the page; the judge finds 'Products' and the step passes by interpretation", async () => {
    const { driver, log } = siteDriver({ loginWorks: true });
    const { client, calls } = scriptedClient([...loginSteps, paraphrase], evidenceOf("Products"));
    const events: RunEvent[] = [];
    const result = await runCases(options(driver, client, { onEvent: (event) => void events.push(event) }));

    expect(result.cases[0]!.verdict).toBe("passed");
    // The literal check never reached the browser: no 10 s wait for words that are not on the page (fail fast).
    expect(log.performed.map((item) => item.step.action)).toEqual(["fill", "fill", "click"]);
    const last = result.cases[0]!.trace.at(-1)!;
    expect(last).toMatchObject({ action: "expect_text", status: "ok", verifiedBy: "semantic", evidence: "Products", interpretation: expect.stringContaining("lista de productos") });
    expect(last.screenshot).toBeDefined();
    // The call carried the expected result and the page the browser really shows, never the test data.
    const verify = calls.filter(isVerifyCall);
    expect(verify).toHaveLength(1);
    expect(userContent(verify[0]!)).toContain("Se muestra el catálogo de productos.");
    expect(userContent(verify[0]!)).toContain('- heading "Products"');
    for (const secret of ["standard_user", "secret_sauce"]) expect(JSON.stringify(calls), secret).not.toContain(secret);
    // Counted like the other calls: 3 actions + 1 check decision + 1 judgement.
    expect(result.modelCalls).toBe(5);
    expect(result.usage?.totalTokens).toBe(5 * TOKENS_PER_CALL);
    // Live: the finished step says how it was verified; the stream and the result parse against the contract.
    const finished = events.filter((event) => event.type === "step_finished").at(-1);
    expect(finished).toMatchObject({ status: "ok", verifiedBy: "semantic", evidence: "Products" });
    expect(events.every((event) => RunEventSchema.safeParse(event).success)).toBe(true);
    expect(RunResultSchema.safeParse(result).success).toBe(true);
  });

  it("the address works as evidence too", async () => {
    const { driver } = siteDriver({ loginWorks: true });
    const { client } = scriptedClient([...loginSteps, paraphrase], evidenceOf("/inventory.html"));
    const result = await runCases(options(driver, client));
    expect(result.cases[0]!.trace.at(-1)).toMatchObject({ verifiedBy: "semantic", evidence: "/inventory.html", status: "ok" });
  });

  it("a hallucinated quote is rejected: the case fails and the invented text is not kept", async () => {
    const { driver } = siteDriver({ loginWorks: true });
    const { client } = scriptedClient([...loginSteps, paraphrase], evidenceOf("Catálogo de productos"));
    const result = await runCases(options(driver, client));
    expect(result.cases[0]!.verdict).toBe("failed");
    const last = result.cases[0]!.trace.at(-1)!;
    expect(last).toMatchObject({ status: "failed", verifiedBy: "semantic", evidence: "", interpretation: expect.stringContaining("not on the page, so it does not count") });
    expect(result.cases[0]!.failure).toMatchObject({ expected: "Se muestra el catálogo de productos.", observed: expect.stringContaining("The page shows: URL") });
    expect(JSON.stringify(result)).not.toContain("Catálogo de productos\"");
  });

  it("the wrong page (the login form with an error banner) is not met, and the failure says what the page shows", async () => {
    const { driver } = pageDriver(ERROR_PAGE);
    const { client } = scriptedClient([...loginSteps, paraphrase], () => verificationReply(false, "", "La página sigue en el inicio de sesión y muestra un mensaje de error."));
    const result = await runCases(options(driver, client));
    expect(result.cases[0]!.verdict).toBe("failed");
    const failure = result.cases[0]!.failure!;
    expect(failure.expected).toBe("Se muestra el catálogo de productos.");
    expect(failure.observed).toContain("La página sigue en el inicio de sesión");
    expect(failure.observed).toContain(`URL ${SITE}`);
    expect(failure.observed).toContain('headings "Epic sadface: Username and password do not match any user in this service"');
    expect(failure.observed).not.toContain("did not hold within the time limit");
  });

  it("a judge that says met without evidence on the wrong page still cannot pass the case", async () => {
    const { driver } = pageDriver(ERROR_PAGE);
    const { client } = scriptedClient([...loginSteps, paraphrase], evidenceOf("Products"));
    const result = await runCases(options(driver, client));
    expect(result.cases[0]!.verdict).toBe("failed");
  });

  it("when no judgement can be made the case is BLOCKED, not failed: there is no evidence of a defect", async () => {
    const { driver } = siteDriver({ loginWorks: true });
    const { client } = scriptedClient([...loginSteps, paraphrase], () => new Error("connection reset"));
    const result = await runCases(options(driver, client));
    expect(result.cases[0]).toMatchObject({ verdict: "blocked", reason: expect.stringContaining("could not be verified by interpretation") });
    expect(result.totals).toEqual({ passed: 0, failed: 0, blocked: 1 });
  });

  it("the judgement counts against the token budget like any other call", async () => {
    const { driver } = siteDriver({ loginWorks: true });
    const { client } = scriptedClient([...loginSteps, paraphrase], evidenceOf("Products"));
    // 4 decisions use 40 tokens; the judgement takes it past 45.
    const result = await runCases(options(driver, client, { tokenBudget: 45 }));
    expect(result.budgetExhausted).toBe(true);
    expect(result.cases[0]!.verdict).toBe("blocked");
    expect(result.cases[0]!.reason).toContain("token budget");
  });
});

describe("runCases: a literal the case quotes stays literal", () => {
  const messageCase = makeCase("TC-001", {
    title: "Error al iniciar sesión sin usuario",
    steps: ["Pulsar Login sin escribir nada"],
    expectedResult: 'Aparece el mensaje "Epic sadface: Username is required"',
  });
  const clickLogin = act({ action: "click", advances: 1, target: { role: "button", name: "Login" } }, "Pulso Login.");
  const expectMessage = (message: string) =>
    readyToCheck([{ action: "expect_text", advances: 1, target: { role: "heading", name: message }, text: message }], "Compruebo el mensaje.");
  const REQUIRED_PAGE = `URL: ${SITE}\nTITLE: Swag Labs\nHEADINGS:\n- heading "Epic sadface: Username is required"\nCONTENT:\n- button "Login"`;

  it("the exact message is checked by the driver and passes as literal, with no judgement", async () => {
    const { driver } = pageDriver(REQUIRED_PAGE);
    const { client, calls } = scriptedClient([clickLogin, expectMessage("Epic sadface: Username is required")], evidenceOf("Login"));
    const result = await runCases(options(driver, client, { cases: [messageCase], testData: {} }));
    expect(result.cases[0]!.verdict).toBe("passed");
    expect(result.cases[0]!.trace.at(-1)).toMatchObject({ verifiedBy: "literal", status: "ok" });
    expect(result.cases[0]!.trace.at(-1)!.evidence).toBeUndefined();
    expect(calls.filter(isVerifyCall)).toHaveLength(0);
  });

  it("the model cannot dodge a quoted message: the runner checks it literally itself, and a judge that agrees to anything is never asked", async () => {
    // The page shows the Password message; the person quoted the Username one; the model checked something else.
    const { driver } = pageDriver(`URL: ${SITE}\nTITLE: Swag Labs\nHEADINGS:\n- heading "Epic sadface: Password is required"\nCONTENT:\n- button "Login"`);
    const { client, calls } = scriptedClient([clickLogin, expectMessage("Epic sadface: Password is required")], evidenceOf("Login"));
    const result = await runCases(options(driver, client, { cases: [messageCase], testData: {} }));
    expect(result.cases[0]!.verdict).toBe("failed");
    const literal = result.cases[0]!.trace.find((entry) => entry.status === "failed")!;
    expect(literal).toMatchObject({ action: "expect_visible", verifiedBy: "literal", description: 'Expect text "Epic sadface: Username is required" to be visible' });
    expect(result.cases[0]!.failure!.observed).toContain('headings "Epic sadface: Password is required"');
    expect(calls.filter(isVerifyCall)).toHaveLength(0);
  });

  it("the person's own quoted message missing from the page is a real failure, decided by the browser", async () => {
    const { driver } = pageDriver(`URL: ${SITE}\nTITLE: Swag Labs\nHEADINGS:\n- heading "Epic sadface: Password is required"\nCONTENT:\n- button "Login"`);
    const { client, calls } = scriptedClient([clickLogin, expectMessage("Epic sadface: Username is required")], evidenceOf("Login"));
    const result = await runCases(options(driver, client, { cases: [messageCase], testData: {} }));
    expect(result.cases[0]!.verdict).toBe("failed");
    expect(result.cases[0]!.trace.at(-1)).toMatchObject({ verifiedBy: "literal", status: "failed" });
    expect(result.cases[0]!.failure!.observed).toContain('headings "Epic sadface: Password is required"');
    expect(calls.filter(isVerifyCall)).toHaveLength(0);
  });
});

describe("runCases: the judge reads the plain text of the page, not only the controls", () => {
  // On the real site "Products" is a <span>, not a heading: the observation lists the products and buttons only.
  const REAL_INVENTORY = `URL: ${INVENTORY}\nTITLE: Swag Labs\nNAVIGATION:\n- button "Open Menu"\nCONTENT:\n- link "Sauce Labs Backpack"\n- button "Add to cart" (x6)`;

  function realSite(pageText: string) {
    return fakeDriver({
      pages: { [SITE]: { text: LOGIN_PAGE }, [INVENTORY]: { text: REAL_INVENTORY, pageText } },
      perform: (step, _options, _call, control) => {
        if (step.action === "click" && "role" in step.target && step.target.name === "Login") control.goTo(INVENTORY);
        return { ok: true };
      },
    });
  }

  it("the judge gets the page text as a section, and 'Products' (a span) is valid evidence", async () => {
    const { driver } = realSite("Swag Labs\nProducts\nName (A to Z)\nSauce Labs Backpack\n$29.99");
    const { client, calls } = scriptedClient([...loginSteps, paraphrase], evidenceOf("Products"));
    const result = await runCases(options(driver, client));
    expect(result.cases[0]!.verdict).toBe("passed");
    expect(result.cases[0]!.trace.at(-1)).toMatchObject({ verifiedBy: "semantic", evidence: "Products" });
    const content = userContent(calls.find(isVerifyCall)!);
    expect(content).toContain(PAGE_TEXT_HEADER);
    expect(content).toContain('- "Products"');
    // The decision call does not get it: the loop's observation stays as it was.
    expect(calls.filter((call) => !isVerifyCall(call)).some((call) => userContent(call).includes(PAGE_TEXT_HEADER))).toBe(false);
  });

  it("text the page shows is grounded for a literal check too: a visible 'Products' is run by the driver, with no judgement when it is about the expected result", async () => {
    const withTie = makeCase("TC-001", { ...catalog, expectedResult: "Se muestra la página Products" });
    const { driver, log } = realSite("Products\nSauce Labs Backpack");
    const { client, calls } = scriptedClient([...loginSteps, readyToCheck([{ action: "expect_text", advances: 3, target: { text: "Products" }, text: "Products" }])], evidenceOf("x"));
    const result = await runCases(options(driver, client, { cases: [withTie] }));
    expect(result.cases[0]!.verdict).toBe("passed");
    expect(log.performed.at(-1)!.step.action).toBe("expect_text");
    expect(result.cases[0]!.trace.at(-1)).toMatchObject({ verifiedBy: "literal" });
    expect(calls.filter(isVerifyCall)).toHaveLength(0);
  });

  it("an invented quote is still rejected, and a test data value shown as page text never reaches the judge", async () => {
    const { driver } = realSite("Products\nPassword for all users: secret_sauce");
    const { client, calls } = scriptedClient([...loginSteps, paraphrase], evidenceOf("Catálogo"));
    const result = await runCases(options(driver, client));
    expect(result.cases[0]!.verdict).toBe("failed");
    expect(userContent(calls.find(isVerifyCall)!)).toContain("[redacted]");
    expect(JSON.stringify(calls)).not.toContain("secret_sauce");
  });

  it("withPageText quotes and escapes each piece, drops repeats and long lines, and keeps the total within the limit", () => {
    const text = withPageText("URL: x", 'Hello "world"\nHello "world"\n  spaced   out  \n' + "x".repeat(300), 500);
    expect(text).toContain(`${PAGE_TEXT_HEADER}\n- "Hello \\"world\\""\n- "spaced out"`);
    expect(text.match(/world/g)).toHaveLength(1);
    expect(text).not.toContain("xxxx");
    expect(withPageText("A".repeat(600), "Products", 500).length).toBeLessThanOrEqual(500);
    expect(withPageText("URL: x", undefined, 500)).toBe("URL: x");
    expect(isEvidenceOnPage("world", withPageText("URL: x", 'Hello "world"', 500))).toBe(true);
  });
});

describe("exported spec: a check verified by interpretation replays its evidence", () => {
  it("writes the evidence as a check the page can answer, not the paraphrase", async () => {
    const { driver } = siteDriver({ loginWorks: true });
    const { client } = scriptedClient([...loginSteps, paraphrase], evidenceOf("Products"));
    const result = await runCases(options(driver, client));
    const spec = exportPlaywrightSpec([{ caseId: "TC-001", title: catalog.title, trace: result.cases[0]!.trace }], { baseUrl: SITE });
    expect(spec).toContain('await expect(page.locator("body")).toContainText("Products");');
    expect(spec).toContain("Verified by interpretation at run time");
    expect(spec).not.toContain("catálogo de productos");
    expect(spec).not.toContain("test.fixme");
  });

  it("an address as evidence is replayed against the URL", async () => {
    const { driver } = siteDriver({ loginWorks: true });
    const { client } = scriptedClient([...loginSteps, paraphrase], evidenceOf("/inventory.html"));
    const result = await runCases(options(driver, client));
    const spec = exportPlaywrightSpec([{ caseId: "TC-001", title: catalog.title, trace: result.cases[0]!.trace }], { baseUrl: SITE });
    expect(spec).toContain('await expect(page).toHaveURL(new RegExp("/inventory\\\\.html"));');
  });
});
