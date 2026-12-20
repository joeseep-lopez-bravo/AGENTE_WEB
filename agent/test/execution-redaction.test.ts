import { describe, expect, it } from "vitest";
import { runCases, type RunCasesOptions } from "../src/execution/index.js";
import { createRedactor } from "../src/execution/redaction.js";
import type { RunEvent } from "../src/contract/index.js";
import { BASE_URL, decisionReply, deps, fakeDriver, makeCase, routedClient, userContent } from "./execution-fixtures.js";

/**
 * A click target is page text, never a typed value (the "[redacted]" click bug). The run's test data stays out of the
 * model, the events and the report, but only where a value can really be one: typed fields, free text of a minimum
 * length. The name of an element the agent clicks is never replaced, whatever the data holds.
 */

const MENU_PAGE = `URL: ${BASE_URL}\nTITLE: Swag Shop\nNAVIGATION:\n- link "All Items"\n- link "About"\n- link "Logout"\n- link "Reset App State"`;

const logoutCase = makeCase("TC-001", {
  title: "Close the session",
  steps: ["Close the session (logout) from the menu"],
  expectedResult: "You are logged out",
});

/**
 * A fake model that reads the observation like the real one and copies the link name it sees: the logout link is the
 * one called Logout or, when the observation was corrupted, whatever stands in its place.
 */
function copyingModel() {
  return routedClient((call, index) => {
    const seen = /- link "(Logout|[^"]*\[redacted\][^"]*)"/.exec(userContent(call))?.[1];
    if (index === 0 && seen !== undefined) {
      return decisionReply({ kind: "act", reason: "Selecciono la opcion para cerrar sesion.", step: { action: "click", advances: 1, target: { role: "link", name: seen } } });
    }
    return decisionReply({
      kind: "ready_to_check",
      reason: "Ya puedo comprobar.",
      checks: [{ action: "expect_text", advances: 1, target: { text: "You are logged out" }, text: "logged out" }],
    });
  });
}

function menuDriver() {
  return fakeDriver({
    pages: { [BASE_URL]: { text: MENU_PAGE } },
    perform: (step) => (step.action.startsWith("expect_") ? { ok: true } : { ok: true }),
  });
}

function runOptions(driver: ReturnType<typeof fakeDriver>["driver"], client: ReturnType<typeof routedClient>["client"], extra: Partial<RunCasesOptions> = {}): RunCasesOptions {
  return { cases: [logoutCase], driver, deps: deps(client), baseUrl: BASE_URL, dataAuthorization: { classification: "synthetic" }, ...extra };
}

describe("the click target is never a redacted value", () => {
  it.each([
    ["a value equal to the element name", { menu: "Logout" }],
    ["a one-letter value", { letter: "o" }],
    ["a short number", { digit: "1", other: "a" }],
    ["a value that is a word of the name", { word: "App" }],
  ] as const)("%s: the model reads the real names and the driver gets the real target", async (_label, testData) => {
    const { driver, log } = menuDriver();
    const { client, calls } = copyingModel();
    const { events, onEvent } = (() => {
      const collected: RunEvent[] = [];
      return { events: collected, onEvent: (event: RunEvent) => void collected.push(event) };
    })();

    const result = await runCases(runOptions(driver, client, { testData, onEvent }));

    const observation = userContent(calls[0]!);
    expect(observation).toContain('- link "Logout"');
    expect(observation).toContain('- link "Reset App State"');
    expect(observation).not.toContain("[redacted]");

    const click = log.performed.find((item) => item.step.action === "click")!;
    expect(click.step).toMatchObject({ action: "click", target: { role: "link", name: "Logout" } });

    // What the report and the live stream show is the real target too.
    const entry = result.cases[0]!.trace[0]!;
    expect(entry.description).toBe('Click link "Logout"');
    expect(entry.step).toMatchObject({ target: { role: "link", name: "Logout" } });
    expect(JSON.stringify(events)).toContain('Click link \\"Logout\\"');
    expect(JSON.stringify(result)).not.toContain("[redacted]");
  });

  it("a value that is the whole element name is still shown as the name when the model asks for that element", async () => {
    const { driver } = menuDriver();
    const { client } = copyingModel();
    const result = await runCases(runOptions(driver, client, { testData: { menu: "Logout" } }));
    expect(result.cases[0]!.trace.map((entry) => entry.description)[0]).toBe('Click link "Logout"');
  });
});

describe("what is still redacted", () => {
  const SECRET = "Zq7-SENTINEL-secret-value";

  it("a value echoed in a typed field is redacted at any length; free text only from 4 characters", () => {
    const redactor = createRedactor({ pin: "42", pass: SECRET });
    const text = ['URL: https://app.example.test/', 'TITLE: Pin 42 area', '- textbox "PIN" = "42"', '- link "Logout"', `- heading "Hello ${SECRET}"`].join("\n");
    const out = redactor.redactObservation(text);
    expect(out).toContain('- textbox "PIN" = "[redacted]"');
    expect(out).toContain("TITLE: Pin 42 area");
    expect(out).toContain('- link "Logout"');
    expect(out).toContain('- heading "Hello [redacted]"');
    expect(out).not.toContain(SECRET);
  });

  it("the name of an interactive element is kept even when a long value equals it; the same text elsewhere is not", () => {
    const redactor = createRedactor({ menu: "Logout" });
    const out = redactor.redactObservation(['TITLE: Logout page', '- link "Logout"', '- button "Logout" [expanded]', '- text "Logout" (div)', '- heading "Logout"'].join("\n"));
    expect(out).toContain('- link "Logout"');
    expect(out).toContain('- button "Logout" [expanded]');
    expect(out).toContain('- text "Logout" (div)');
    expect(out).toContain("TITLE: [redacted] page");
    expect(out).toContain('- heading "[redacted]"');
  });

  it("redactDeep keeps the target of a step and the description built from it, and still masks the rest of the entry", () => {
    const redactor = createRedactor({ menu: "Logout", pass: SECRET });
    const entry = {
      index: 1,
      description: 'Click link "Logout"',
      reason: `Pulso Logout y no escribo ${SECRET}.`,
      observed: `Clicked, then typed ${SECRET}`,
      step: { action: "click", advances: 2, target: { role: "link", name: "Logout" } },
    };
    const out = redactor.redactDeep(entry);
    expect(out.description).toBe('Click link "Logout"');
    expect(out.step.target).toEqual({ role: "link", name: "Logout" });
    expect(out.reason).toBe("Pulso Logout y no escribo [redacted].");
    expect(out.observed).toBe("Clicked, then typed [redacted]");
  });

  it("a fill value is masked in the step and its description, but the field it goes to is not", () => {
    const redactor = createRedactor({ user: "Username" });
    const out = redactor.redactDeep({
      description: 'Fill label "Username" with "Username"',
      step: { action: "fill", advances: 1, target: { label: "Username" }, value: "Username" },
    });
    expect(out.step.target).toEqual({ label: "Username" });
    expect(out.step.value).toBe("[redacted]");
    expect(out.description).toBe('Fill label "Username" with "[redacted]"');
  });

  it("a short value no longer corrupts unrelated words in free text", () => {
    const redactor = createRedactor({ a: "a", one: "1" });
    expect(redactor.redact("Reset App State, step 1 of 3")).toBe("Reset App State, step 1 of 3");
  });

  it("the long sentinel never reaches the model, the events or the result, snapshots included", async () => {
    let typed = "";
    const { driver } = fakeDriver({
      snapshotText: () => `URL: ${BASE_URL}\nTITLE: Login ${typed}\nCONTENT:\n- textbox "Username" = "${typed}"\n- link "Logout"\n- heading "Hello ${typed}"`,
      perform: (step, options) => {
        if (step.action === "fill") typed = options.value ?? "";
        return { ok: true };
      },
    });
    const { client, calls } = routedClient((_call, index) =>
      decisionReply(
        index === 0
          ? { kind: "act", reason: "Escribo el usuario.", step: { action: "fill", advances: 1, target: { label: "Username" }, value: "{{user}}" } }
          : { kind: "act", reason: "Cierro la sesion.", step: { action: "click", advances: 1, target: { role: "link", name: "Logout" } } },
      ),
    );
    const events: RunEvent[] = [];
    const result = await runCases(
      runOptions(driver, client, { testData: { user: SECRET, menu: "Logout" }, onEvent: (event) => void events.push(event) }),
    );
    for (const [label, content] of [
      ["model requests", JSON.stringify(calls)],
      ["events", JSON.stringify(events)],
      ["result", JSON.stringify(result)],
    ] as const) {
      expect(content, label).not.toContain(SECRET);
    }
    expect(userContent(calls[1]!)).toContain('- link "Logout"');
  });
});
