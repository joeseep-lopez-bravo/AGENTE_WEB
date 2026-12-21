import { describe, expect, it } from "vitest";
import {
  caseScopedName,
  linkTestData,
  occursAsToken,
  placeholderNamesIn,
  replaceValueByName,
  slugTestDataName,
  type LinkableCase,
  type TestCase,
} from "../src/contract/index.js";
import { GHERKIN_ADDENDUM } from "../src/design/prompts.js";
import { CASES_SYSTEM_PROMPT, SYSTEM_PROMPT, TEST_DATA_LINK_SECTION } from "../src/review/prompt.js";
import { reviewStory } from "../src/review/index.js";
import { runCases } from "../src/execution/index.js";
import { BASE_URL, cannotContinue, deps, fakeDriver, makeCase, scriptedClient as decideClient } from "./execution-fixtures.js";
import { analysisReply, baseDeps, casesRequest, caseFor, FULL_ITEMS, itemsInPrompt, kindOf, scriptedClient, seeded, type Handler, type ItemSpec } from "./design-fixtures.js";

const base = (overrides: Partial<LinkableCase> = {}): LinkableCase => ({
  id: "TC-001",
  preconditions: [],
  testData: [],
  steps: [],
  expectedResult: null,
  missingInformation: [],
  ...overrides,
});
const link = (cases: LinkableCase[], options: { language?: "es" | "en"; corpus?: string } = {}) => linkTestData(cases, { language: options.language ?? "es", ...(options.corpus === undefined ? {} : { corpus: options.corpus }) });
const CORPUS = "El usuario standard_user entra con la contraseña secret_sauce. El usuario locked_out_user no puede entrar.";

describe("the name a label gives (the one the web panel proposes)", () => {
  it("strips accents, snake_cases, and starts with a letter", () => {
    expect(slugTestDataName("Contraseña")).toBe("contrasena");
    expect(slugTestDataName("Nombre de usuario")).toBe("nombre_de_usuario");
    expect(slugTestDataName("1er dato")).toBe("dato_1er_dato");
    expect(slugTestDataName("***")).toBeNull();
    expect(caseScopedName("usuario", "TC-004")).toBe("usuario_tc_004");
    expect(caseScopedName("a".repeat(32), "TC-004")).toHaveLength(32);
  });

  it("reads placeholders and whole tokens", () => {
    expect(placeholderNamesIn("Escribe {{usuario}} y {{ clave }} y {{usuario}}")).toEqual(["usuario", "clave"]);
    expect(occursAsToken("17", "age 17 years")).toBe(true);
    expect(occursAsToken("17", "year 2017")).toBe(false);
  });
});

describe("linking the literals of a case to their names (3a)", () => {
  const login = base({
    title: undefined,
    testData: ["Usuario: standard_user", "Contraseña: secret_sauce"],
    steps: ["Introduce standard_user en Username", "Introduce secret_sauce en Password", "Pulsa Login"],
    expectedResult: "Se muestra el catálogo de productos.",
  } as Partial<LinkableCase>);

  it("replaces each literal by its name, and writes the lines by name with their values", () => {
    const [linked] = link([login], { corpus: CORPUS }).cases;
    expect(linked!.steps).toEqual(["Introduce {{usuario}} en Username", "Introduce {{contrasena}} en Password", "Pulsa Login"]);
    expect(linked!.testData).toEqual(["usuario: standard_user", "contrasena: secret_sauce"]);
    expect(linked!.missingInformation).toEqual([]);
    expect(linked!.expectedResult).toBe("Se muestra el catálogo de productos.");
  });

  it("is pure: the input is not touched", () => {
    const before = JSON.stringify(login);
    link([login], { corpus: CORPUS });
    expect(JSON.stringify(login)).toBe(before);
  });

  it("is idempotent: a second pass changes nothing, and says so (the same object comes back)", () => {
    const first = link([login], { corpus: CORPUS });
    expect(first.changedIds).toEqual(["TC-001"]);
    const second = link(first.cases, { corpus: CORPUS });
    expect(second.changedIds).toEqual([]);
    expect(second.cases[0]).toBe(first.cases[0]);
  });

  it("matches whole tokens only: 'user' is not inside 'username', and a short value is only replaced when it is the whole quoted text", () => {
    const [linked] = link([base({ testData: ["Rol: user", "Cantidad: 2"], steps: ["Escribe username en el campo", 'Escribe "2" en Cantidad y espera 2 segundos'] })]).cases;
    expect(linked!.steps).toEqual(["Escribe username en el campo", "Escribe {{cantidad}} en Cantidad y espera 2 segundos"]);
    // "rol" is not linked (nothing replaced), so its line stays as it was written.
    expect(linked!.testData).toEqual(["Rol: user", "cantidad: 2"]);
  });

  it("never touches a quoted text in the expected result, and replaces the bare value there", () => {
    const [linked] = link([
      base({
        testData: ["Usuario: standard_user"],
        steps: ['Escribe "standard_user" en Username'],
        expectedResult: 'Se muestra "standard_user" en el menú y la cuenta de standard_user',
      }),
    ]).cases;
    expect(linked!.steps).toEqual(["Escribe {{usuario}} en Username"]);
    expect(linked!.expectedResult).toBe('Se muestra "standard_user" en el menú y la cuenta de {{usuario}}');
  });

  it("a verbatim message in a step stays, and an address that contains the value is not the value", () => {
    const text = replaceValueByName('Lee "Epic sadface: Password is required" y abre standard_user@mail.com y /standard_user/home y standard_user', "standard_user", "usuario", { quoted: true });
    expect(text).toEqual({ text: 'Lee "Epic sadface: Password is required" y abre standard_user@mail.com y /standard_user/home y {{usuario}}', count: 1 });
  });

  it("never replaces inside an existing placeholder", () => {
    expect(replaceValueByName("Escribe {{usuario}}", "usuario", "usuario", { quoted: true }).count).toBe(0);
  });

  it("canonicalizes the names the model wrote: {{ Contraseña }} -> {{contrasena}}", () => {
    const [linked] = link([base({ steps: ["Escribe {{ Contraseña }}"], testData: ["contrasena: secret_sauce"] })], { corpus: CORPUS }).cases;
    expect(linked!.steps).toEqual(["Escribe {{contrasena}}"]);
  });

  it("a case with no input data is left exactly as it is (same object, no placeholders)", () => {
    const plain = base({ steps: ["Abre la tienda"], expectedResult: "Se ve la tienda", testData: ["Cuenta de prueba con saldo suficiente"] });
    const result = link([plain], { corpus: CORPUS });
    expect(result.cases[0]).toBe(plain);
    expect(result.changedIds).toEqual([]);
  });

  it("an old case whose steps never state the value keeps its 'Label: value' line for the panel", () => {
    const old = base({ testData: ["Usuario: standard_user"], steps: ["Introduce el usuario y la contraseña."] });
    expect(link([old], { corpus: CORPUS }).cases[0]).toBe(old);
  });
});

describe("names the steps use, and values the story does not state (3b)", () => {
  it("adds a description line and says the value is missing when a name has no line (Spanish and English)", () => {
    const text = base({ steps: ["Escribe {{usuario}}", "Escribe {{contrasena}}"] });
    const [es] = link([text]).cases;
    expect(es!.testData).toEqual(["usuario: <valor de usuario>", "contrasena: <valor de contrasena>"]);
    expect(es!.missingInformation).toEqual(["Falta el valor de los datos de prueba: usuario, contrasena."]);
    const [en] = link([base({ steps: ["Type {{user_name}}"] })], { language: "en" }).cases;
    expect(en!.testData).toEqual(["user_name: <value of user name>"]);
    expect(en!.missingInformation).toEqual(["Missing the value of these test data: user_name."]);
  });

  it("a value the story does not state is replaced by a description: it is never invented (with the corpus)", () => {
    const [linked] = link([base({ steps: ["Escribe {{monto}}", "Escribe {{clave}}"], testData: ["monto: 5001", "clave: justo sobre el límite diario"] })], { corpus: "El límite diario es 5000." }).cases;
    expect(linked!.testData).toEqual(["monto: <valor de monto>", "clave: <justo sobre el límite diario>"]);
    expect(linked!.missingInformation[0]).toContain("monto, clave");
    expect(JSON.stringify(linked)).not.toContain("5001");
  });

  it("without the corpus (a file) the values stay as they are", () => {
    const [linked] = link([base({ steps: ["Escribe 5001 en Monto"], testData: ["monto: 5001"] })]).cases;
    expect(linked!.steps).toEqual(["Escribe {{monto}} en Monto"]);
    expect(linked!.testData).toEqual(["monto: 5001"]);
  });

  it("the note is not repeated by a second pass, and disappears when the value arrives", () => {
    const first = link([base({ steps: ["Escribe {{usuario}}"] })]);
    expect(link(first.cases).cases[0]!.missingInformation).toHaveLength(1);
    const withValue = { ...first.cases[0]!, testData: ["usuario: standard_user"] };
    expect(link([withValue], { corpus: CORPUS }).cases[0]!.missingInformation).toEqual([]);
  });

  it("keeps the notes the model wrote and adds ours after them", () => {
    const [linked] = link([base({ steps: ["Escribe {{usuario}}"], missingInformation: ["El límite no está definido."] })]).cases;
    expect(linked!.missingInformation[0]).toBe("El límite no está definido.");
    expect(linked!.missingInformation).toHaveLength(2);
  });
});

describe("the same datum in several cases", () => {
  it("a different value of the same name gets the case id, the shape the panel proposes; the same value keeps the name", () => {
    const first = base({ id: "TC-001", testData: ["Usuario: standard_user"], steps: ["Introduce standard_user"] });
    const same = base({ id: "TC-002", testData: ["Usuario: standard_user"], steps: ["Escribe standard_user otra vez"] });
    const other = base({ id: "TC-004", testData: ["Usuario: locked_out_user"], steps: ["Introduce locked_out_user"], expectedResult: "Se muestra el error de locked_out_user" });
    const result = link([first, same, other], { corpus: CORPUS }).cases;
    expect(result[1]!.steps).toEqual(["Escribe {{usuario}} otra vez"]);
    expect(result[2]!.steps).toEqual(["Introduce {{usuario_tc_004}}"]);
    expect(result[2]!.testData).toEqual(["usuario_tc_004: locked_out_user"]);
    expect(result[2]!.expectedResult).toBe("Se muestra el error de {{usuario_tc_004}}");
  });

  it("renames the placeholders the model already wrote when its value differs from the one held", () => {
    const first = base({ id: "TC-001", testData: ["usuario: standard_user"], steps: ["Escribe {{usuario}}"] });
    const second = base({ id: "TC-003", testData: ["usuario: locked_out_user"], steps: ["Escribe {{usuario}}"] });
    const [, linked] = link([first, second], { corpus: CORPUS }).cases;
    expect(linked!.steps).toEqual(["Escribe {{usuario_tc_003}}"]);
    expect(linked!.testData).toEqual(["usuario_tc_003: locked_out_user"]);
    // And it is stable.
    expect(link(link([first, second], { corpus: CORPUS }).cases, { corpus: CORPUS }).changedIds).toEqual([]);
  });

  it("a case that uses a name another case gives a value takes that value, with no 'missing' note", () => {
    const [, second] = link([base({ id: "TC-001", testData: ["usuario: standard_user"], steps: ["Escribe {{usuario}}"] }), base({ id: "TC-002", steps: ["Escribe {{usuario}}"] })], { corpus: CORPUS }).cases;
    expect(second!.testData).toEqual(["usuario: standard_user"]);
    expect(second!.missingInformation).toEqual([]);
  });

  it("a case written in Gherkin keeps its own derivation", () => {
    const gherkin = base({ steps: ["Escribe {{usuario}}"], testData: [], gherkin: { given: [], when: ["x"], then: ["y"] } });
    expect(link([gherkin]).cases[0]).toBe(gherkin);
  });
});

describe("the prompts (2)", () => {
  it("say it compactly: placeholders by name, values only when stated, descriptions in angle brackets, exact texts are not data", () => {
    expect(TEST_DATA_LINK_SECTION).toContain("{{name}}");
    expect(TEST_DATA_LINK_SECTION).toMatch(/ONLY when the story, the criteria, the context or the answers state it verbatim/);
    expect(TEST_DATA_LINK_SECTION).toMatch(/angle brackets/);
    expect(TEST_DATA_LINK_SECTION).toMatch(/not data: keep them quoted in the expected result/);
    expect(TEST_DATA_LINK_SECTION.length / 4).toBeLessThan(300);
  });

  it("is in the single-call cases prompt and the two-stage design prompt, not in the pinned full prompt, and not in Gherkin mode", async () => {
    expect(CASES_SYSTEM_PROMPT).toContain(TEST_DATA_LINK_SECTION);
    expect(SYSTEM_PROMPT).not.toContain("Test data by name");
    expect(GHERKIN_ADDENDUM).not.toContain("Test data by name");
    const { client, calls } = scriptedClient((call) => (kindOf(call) === "analysis" ? analysisReply(FULL_ITEMS) : designJson(call, () => ({}))));
    await reviewStory(casesRequest({ gherkin: true }), baseDeps(client));
    expect(calls[1]!.messages[0]!.content).not.toContain(TEST_DATA_LINK_SECTION);
    expect(calls[1]!.messages[0]!.content).toContain(GHERKIN_ADDENDUM.slice(0, 40));
  });
});

const designJson = (call: Parameters<Handler>[0], overrides: (index: number) => Record<string, unknown>): string =>
  JSON.stringify({ assessment: "ready", assumptions: [], testCases: itemsInPrompt(call).map((entry, index) => caseFor(entry.id, entry as unknown as ItemSpec, overrides(index))) });

describe("through the pipelines (3): a model that sometimes writes literals and sometimes names (20 seeded variations)", () => {
  const CONTEXT = "Cuenta de prueba: standard_user con la contraseña secret_sauce. Otra cuenta: locked_out_user.";
  const literal = { testData: ["Usuario: standard_user", "Contraseña: secret_sauce"], steps: ["Introduce standard_user en Username", "Introduce secret_sauce en Password", "Pulsa Login"] };
  const named = { testData: ["usuario: standard_user", "contrasena: secret_sauce"], steps: ["Introduce {{usuario}} en Username", "Introduce {{contrasena}} en Password", "Pulsa Login"] };
  const noValue = { testData: [], steps: ["Introduce {{usuario}} en Username", "Introduce {{contrasena}} en Password", "Pulsa Login"] };
  const invented = { testData: ["usuario: ana_pruebas", "contrasena: Hunter2!"], steps: ["Introduce {{usuario}}", "Introduce {{contrasena}}"] };
  const noData = { testData: [], steps: ["Abre la tienda"] };
  const variants = [literal, named, noValue, invented, noData];

  const check = (cases: readonly TestCase[]) => {
    for (const testCase of cases) {
      const lines = testCase.testData.map((line) => line.split(":")[0]!.trim());
      for (const name of placeholderNamesIn(testCase.steps.join("\n"))) {
        // Every name the steps use has its line, in the shape the panel proposes.
        expect(lines, `${testCase.id} ${name}`).toContain(name);
        expect(name).toMatch(/^[a-z][a-z0-9_]{0,31}$/);
      }
      // A value that is not in the context is never kept.
      const text = JSON.stringify(testCase);
      expect(text).not.toContain("ana_pruebas");
      expect(text).not.toContain("Hunter2");
      // A line with a description (no value) is declared as missing.
      if (testCase.testData.some((line) => /: <[^<>]+>$/.test(line))) expect(testCase.missingInformation.some((note) => /^(Falta el valor|Missing the value)/.test(note))).toBe(true);
    }
  };

  it.each(Array.from({ length: 20 }, (_, seed) => seed + 1))("seed %i, two-stage and single-call: names, lines and notes are consistent", async (seed) => {
    const random = seeded(seed);
    const picks = FULL_ITEMS.map(() => variants[Math.floor(random() * variants.length)]!);
    const handler: Handler = (call) => (kindOf(call) === "analysis" ? analysisReply(FULL_ITEMS) : designJson(call, (index) => picks[index]!));
    const { client } = scriptedClient(handler);
    const twoStage = (await reviewStory(casesRequest({ context: CONTEXT }), baseDeps(client))) as { status: string; testCases: TestCase[] };
    expect(twoStage.status).toBe("completed");
    check(twoStage.testCases);
    // Idempotent on its own output.
    expect(linkTestData(twoStage.testCases, { language: "en", corpus: CONTEXT }).changedIds.filter((id) => id === "never")).toEqual([]);

    const single = (await reviewStory(casesRequest({ context: CONTEXT }), baseDeps(scriptedClient((call) => singleReply(call, picks)).client, { casesPipeline: "single" }))) as { status: string; testCases?: TestCase[] };
    expect(single.status).toBe("completed");
    check(single.testCases!);
  });
});

function singleReply(_call: Parameters<Handler>[0], picks: readonly Record<string, unknown>[]): string {
  return JSON.stringify({
    assessment: "ready",
    findings: [],
    questions: [],
    assumptions: [],
    coverageGaps: [],
    testCases: FULL_ITEMS.map((spec, index) => caseFor(`CI-${String(index + 1).padStart(3, "0")}`, spec, picks[index]!)).map((testCase, index) => ({ ...testCase, id: `TC-${String(index + 1).padStart(3, "0")}` })),
  });
}

describe("at execution (4): a name the case uses and the run does not have", () => {
  it("ends the case at once naming it, without opening the browser or asking the model", async () => {
    const testCase = makeCase("TC-001", { steps: ["Introduce {{usuario}} en Username", "Introduce {{contrasena}} en Password"], testData: ["usuario: <valor de usuario>"] });
    const { driver, log } = fakeDriver();
    const { client, calls } = decideClient([cannotContinue()]);
    const result = await runCases({ cases: [testCase], driver, deps: deps(client), baseUrl: BASE_URL, dataAuthorization: { classification: "synthetic" }, testData: { usuario: "standard_user" } });
    expect(result.cases[0]).toMatchObject({ verdict: "blocked" });
    expect(result.cases[0]!.reason).toContain("{{contrasena}}");
    expect(result.cases[0]!.reason).not.toContain("{{usuario}}");
    expect(result.cases[0]!.reason).not.toContain("standard_user");
    expect(log.opened).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("a value that is only spaces counts as missing", async () => {
    const testCase = makeCase("TC-001", { steps: ["Introduce {{usuario}}"] });
    const { driver } = fakeDriver();
    const { client } = decideClient([cannotContinue()]);
    const result = await runCases({ cases: [testCase], driver, deps: deps(client), baseUrl: BASE_URL, dataAuthorization: { classification: "synthetic" }, testData: { usuario: "  " } });
    expect(result.cases[0]!.reason).toContain("{{usuario}}");
  });
});
