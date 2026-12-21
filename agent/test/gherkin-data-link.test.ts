import { describe, expect, it } from "vitest";
import { GherkinCaseSchema, linkGherkinData, replaceValueByName, slugTestDataName, type CompletedResponse, type GherkinLinkInput } from "../src/contract/index.js";
import { GHERKIN_ADDENDUM } from "../src/design/prompts.js";
import { canonicalName, prepareGherkinCase } from "../src/design/gherkin.js";
import { reviewStory } from "../src/review/index.js";
import { analysisReply, baseDeps, casesRequest, caseFor, FULL_ITEMS, itemsInPrompt, kindOf, scriptedClient, seeded, stageOfTargeted, type Handler, type ItemSpec } from "./design-fixtures.js";

const CORPUS =
  'Al ingresar el usuario "standard_user" con la contraseña "secret_sauce" y pulsar "Login", la aplicación navega a https://www.saucedemo.com/inventory.html. ' +
  'Usuarios de prueba: standard_user, locked_out_user. La contraseña de todos es secret_sauce. El correo de prueba es ana@example.com. El mensaje es "Epic sadface: Username is required".';

const input = (patch: Partial<GherkinLinkInput> = {}): GherkinLinkInput => ({ given: [], when: [], then: [], columns: [], rows: [], ...patch });
const link = (patch: Partial<GherkinLinkInput>, corpus = CORPUS) => linkGherkinData(input(patch), { corpus });

describe("a typed value in a when step becomes a parameter with a column and a first row", () => {
  it("bare values: the word before each one names it, the way the panel would", () => {
    const linked = link({ when: ["Ingresa el usuario standard_user y la contraseña secret_sauce", 'Pulsa el botón "Login"'], then: ["Se muestra el catálogo"] });
    expect(linked.when).toEqual(["Ingresa el usuario <usuario> y la contraseña <contrasena>", 'Pulsa el botón "Login"']);
    expect(linked.columns).toEqual(["usuario", "contrasena"]);
    expect(linked.rows).toEqual([["standard_user", "secret_sauce"]]);
    expect(linked.unverified).toEqual([]);
  });

  it("quoted values: the name comes from the input when the step has no label ('Escribe \"x\"'), and a quoted button or field is not data", () => {
    const linked = link({ when: ['Escribe "standard_user" en el campo "Username"', 'Escribe "secret_sauce" en el campo "Password"', 'Hace clic en "Login"'] });
    expect(linked.when).toEqual(['Escribe <usuario> en el campo "Username"', 'Escribe <contrasena> en el campo "Password"', 'Hace clic en "Login"']);
    expect(linked.columns).toEqual(["usuario", "contrasena"]);
    expect(linked.rows).toEqual([["standard_user", "secret_sauce"]]);
  });

  it("the same value twice is the same parameter, and the given steps follow", () => {
    const linked = link({ given: ["El usuario standard_user está registrado"], when: ["Ingresa el usuario standard_user", "Repite con el usuario standard_user"] });
    expect(linked.given).toEqual(["El usuario <usuario> está registrado"]);
    expect(linked.when).toEqual(["Ingresa el usuario <usuario>", "Repite con el usuario <usuario>"]);
    expect(linked.columns).toEqual(["usuario"]);
  });

  it("falls back to 'dato' when neither the step nor the input labels the value", () => {
    const linked = link({ when: ["Ingresa ana@example.com"] }, "Escribir ana@example.com en el formulario.");
    expect(linked.when).toEqual(["Ingresa <dato>"]);
    expect(linked.columns).toEqual(["dato"]);
    expect(linked.rows).toEqual([["ana@example.com"]]);
  });

  it("an email the input states is typed data too", () => {
    const linked = link({ when: ["Escribe el correo ana@example.com"] });
    expect(linked.when).toEqual(["Escribe el correo <correo>"]);
    expect(linked.rows).toEqual([["ana@example.com"]]);
  });
});

describe("what is never linked", () => {
  it("a quoted value the input does not state is not invented: the sentence stays, there is no row, it is reported", () => {
    const linked = link({ when: ['Escribe "hunter2" en la contraseña', "Ingresa el usuario standard_user"] });
    expect(linked.when).toEqual(['Escribe "hunter2" en la contraseña', "Ingresa el usuario <usuario>"]);
    expect(linked.columns).toEqual(["usuario"]);
    expect(linked.rows).toEqual([["standard_user"]]);
    expect(linked.unverified).toEqual(["hunter2"]);
  });

  it("quoted verbatim messages, sentences and addresses are not data, in the when and in the then", () => {
    const linked = link({
      when: ['Lee el mensaje "Epic sadface: Username is required"', "Abre https://www.saucedemo.com/inventory.html", 'Ve el aviso "Username is required"'],
      then: ['Se muestra "Epic sadface: Username is required"', 'El usuario "standard_user" ve el catálogo'],
    });
    expect(linked.when).toEqual(['Lee el mensaje "Epic sadface: Username is required"', "Abre https://www.saucedemo.com/inventory.html", 'Ve el aviso "Username is required"']);
    expect(linked.columns).toEqual([]);
    expect(linked.rows).toEqual([]);
  });

  it("the then steps are never read or written, even with a value the when types", () => {
    const linked = link({ when: ["Ingresa el usuario standard_user"], then: ['Se ve el usuario "standard_user"'] });
    expect(linked.when).toEqual(["Ingresa el usuario <usuario>"]);
    expect(linked.columns).toEqual(["usuario"]);
  });

  it("a parameter already written is left alone", () => {
    const own = input({ when: ["Ingresa <usuario> y <contrasena>"], columns: ["usuario", "contrasena"], rows: [["standard_user", "secret_sauce"]] });
    const linked = linkGherkinData(own, { corpus: CORPUS });
    expect(linked).toEqual({ given: [], when: ["Ingresa <usuario> y <contrasena>"], columns: ["usuario", "contrasena"], rows: [["standard_user", "secret_sauce"]], unverified: [] });
  });
});

describe("the model's own table", () => {
  it("a value of its table that a step still writes becomes the column", () => {
    const linked = link({ when: ["Ingresa standard_user y secret_sauce"], columns: ["usuario", "contrasena"], rows: [["standard_user", "secret_sauce"]] });
    expect(linked.when).toEqual(["Ingresa <usuario> y <contrasena>"]);
    expect(linked.columns).toEqual(["usuario", "contrasena"]);
    expect(linked.rows).toEqual([["standard_user", "secret_sauce"]]);
  });

  it("a new typed value extends the table: a new column, filled in every row", () => {
    const linked = link({ when: ["Ingresa <usuario> y la contraseña secret_sauce"], columns: ["usuario"], rows: [["standard_user"], ["locked_out_user"]] });
    expect(linked.when).toEqual(["Ingresa <usuario> y la contraseña <contrasena>"]);
    expect(linked.columns).toEqual(["usuario", "contrasena"]);
    expect(linked.rows).toEqual([["standard_user", "secret_sauce"], ["locked_out_user", "secret_sauce"]]);
  });

  it("an empty cell of the column the value names is filled with it", () => {
    const linked = link({ when: ["Ingresa el usuario standard_user"], columns: ["usuario"], rows: [[""]] });
    expect(linked.columns).toEqual(["usuario"]);
    expect(linked.rows).toEqual([["standard_user"]]);
  });

  it("a different datum with the same name gets a suffix: usuario, usuario_2", () => {
    const linked = link({ when: ["Ingresa el usuario standard_user", "Ingresa el usuario locked_out_user"], columns: ["usuario"], rows: [["problem_user"]] });
    expect(linked.columns).toEqual(["usuario", "usuario_2", "usuario_3"]);
    expect(linked.when).toEqual(["Ingresa el usuario <usuario_2>", "Ingresa el usuario <usuario_3>"]);
    expect(linked.rows).toEqual([["problem_user", "standard_user", "locked_out_user"]]);
  });

  it("a row of the wrong width is left as it is", () => {
    const linked = link({ when: ["Ingresa el usuario standard_user"], columns: ["a", "b"], rows: [["x"]] });
    expect(linked.rows).toEqual([["x"]]);
  });
});

describe("pure and idempotent", () => {
  it("a second pass over its own output changes nothing, and the input is not mutated", () => {
    const original = input({ given: ["El usuario standard_user existe"], when: ["Ingresa el usuario standard_user y la contraseña secret_sauce", 'Escribe "hunter2"'] });
    const copy = JSON.parse(JSON.stringify(original)) as GherkinLinkInput;
    const once = linkGherkinData(original, { corpus: CORPUS });
    expect(original).toEqual(copy);
    const twice = linkGherkinData({ given: once.given, when: once.when, then: [], columns: once.columns, rows: once.rows }, { corpus: CORPUS });
    expect(twice.given).toEqual(once.given);
    expect(twice.when).toEqual(once.when);
    expect(twice.columns).toEqual(once.columns);
    expect(twice.rows).toEqual(once.rows);
  });

  it("every name it creates is a valid parameter and the one the panel proposes", () => {
    const linked = link({ when: ["Ingresa el usuario standard_user y la contraseña secret_sauce"] });
    for (const name of linked.columns) {
      expect(name).toMatch(/^[a-z][a-z0-9_]{0,31}$/);
      expect(slugTestDataName(name)).toBe(name);
    }
  });

  it("the angle style of the shared replacement leaves existing parameters alone", () => {
    expect(replaceValueByName("Ingresa <usuario> y standard_user", "standard_user", "usuario", { quoted: true, style: "angle" })).toEqual({ text: "Ingresa <usuario> y <usuario>", count: 1 });
    expect(replaceValueByName("Ingresa {{usuario}} y standard_user", "standard_user", "usuario", { quoted: true })).toEqual({ text: "Ingresa {{usuario}} y {{usuario}}", count: 1 });
  });
});

describe("column names are the panel's names (prepareGherkinCase)", () => {
  const context = { corpus: CORPUS, language: "es" as const };
  const raw = (gherkin: unknown) => ({ id: "TC-001", title: "Inicio de sesión", coverageItemId: "CI-001", gherkin });

  it("canonicalName is the shared slug: accents stripped, a digit start gets dato_, cut at 32", () => {
    expect(canonicalName("Contraseña")).toBe("contrasena");
    expect(canonicalName("1er dato")).toBe("dato_1er_dato");
    expect(canonicalName("x".repeat(40))).toHaveLength(32);
    expect(canonicalName("***")).toBe("");
  });

  it("renames a column and its <parameter> together, with accents", () => {
    const prepared = prepareGherkinCase(
      raw({ given: [], when: ["Ingresa <Usuário> y <Contraseña>"], then: ["Se muestra el catálogo"], examples: { columns: ["Usuário", "Contraseña"], rows: [["standard_user", "secret_sauce"]] } }),
      "CI-001",
      context,
    );
    expect(prepared.issues).toEqual([]);
    expect(prepared.gherkin!.examples).toEqual({ columns: ["usuario", "contrasena"], rows: [["standard_user", "secret_sauce"]] });
    expect(prepared.fields.steps).toEqual(["Ingresa {{usuario}} y {{contrasena}}"]);
    expect(prepared.fields.testData).toEqual(["usuario: standard_user", "contrasena: secret_sauce"]);
  });

  it("a literal in a when step and no table: the outline with one row, the fields derived, nothing reported", () => {
    const prepared = prepareGherkinCase(raw({ given: [], when: ["Ingresa el usuario standard_user y la contraseña secret_sauce"], then: ["Se muestra el catálogo"] }), "CI-001", context);
    expect(prepared.issues).toEqual([]);
    expect(GherkinCaseSchema.safeParse(prepared.gherkin).success).toBe(true);
    expect(prepared.gherkin!.examples).toEqual({ columns: ["usuario", "contrasena"], rows: [["standard_user", "secret_sauce"]] });
    expect(prepared.fields.steps).toEqual(["Ingresa el usuario {{usuario}} y la contraseña {{contrasena}}"]);
    expect(prepared.fields.testData).toEqual(["usuario: standard_user", "contrasena: secret_sauce"]);
    expect(prepared.fields.missingInformation).toEqual([]);
  });

  it("a typed value the input does not state stays in the step and is noted as missing information", () => {
    const prepared = prepareGherkinCase(raw({ given: [], when: ['Escribe "hunter2" en el campo "Password"'], then: ["Se muestra el catálogo"] }), "CI-001", context);
    expect(prepared.gherkin!.examples).toBeUndefined();
    expect(prepared.fields.steps).toEqual(['Escribe "hunter2" en el campo "Password"']);
    expect(prepared.fields.missingInformation).toEqual(['Un paso usa un valor que la historia no indica: "hunter2". Conviene escribirlo como dato en la tabla de ejemplos.']);
  });

  it("a case with no data is untouched", () => {
    const prepared = prepareGherkinCase(raw({ given: ["La tienda está abierta"], when: ['Hace clic en el botón "Login"'], then: ['Se muestra "Products"'] }), "CI-001", context);
    expect(prepared.gherkin!.examples).toBeUndefined();
    expect(prepared.fields).toEqual({ preconditions: ["La tienda está abierta"], steps: ['Hace clic en el botón "Login"'], expectedResult: 'Se muestra "Products".', testData: [], missingInformation: [] });
  });
});

describe("the Gherkin addendum asks for the names", () => {
  it("asks for a parameter for ANY typed value, one row for a single value, the panel's column names, and verified texts quoted in then", () => {
    expect(GHERKIN_ADDENDUM).toMatch(/ANY value the user types/);
    expect(GHERKIN_ADDENDUM).toMatch(/even with one single value/);
    expect(GHERKIN_ADDENDUM).toMatch(/ONE row/);
    expect(GHERKIN_ADDENDUM).toMatch(/lowercase ASCII snake_case without accents/);
    expect(GHERKIN_ADDENDUM).toMatch(/usuario, contrasena, correo, monto/);
    expect(GHERKIN_ADDENDUM).toMatch(/keep them quoted in "then"/);
    expect(GHERKIN_ADDENDUM).not.toMatch(/Test data by name/);
    expect(GHERKIN_ADDENDUM.length / 4).toBeLessThan(900);
  });
});

// ---------------------------------------------------------------------------------------------
// 20 seeded variations through the pipeline
// ---------------------------------------------------------------------------------------------

describe("a Gherkin model that varies: literals, names and accented names (20 seeded variations)", () => {
  const CONTEXT = 'Cuenta de prueba: el usuario "standard_user" con la contraseña "secret_sauce". Otra cuenta: locked_out_user.';
  type Lists = { given?: string[]; when: string[]; then: string[]; examples?: { columns: string[]; rows: string[][] } };
  const literal: Lists = { when: ["Ingresa el usuario standard_user y la contraseña secret_sauce"], then: ["Se muestra el catálogo"] };
  const quoted: Lists = { when: ['Escribe "standard_user" en el campo "Username"', 'Escribe "secret_sauce" en el campo "Password"', 'Hace clic en el botón "Login"'], then: ["Se muestra el catálogo"] };
  const named: Lists = { when: ["Ingresa <usuario> y <contrasena>"], then: ["Se muestra el catálogo"], examples: { columns: ["usuario", "contrasena"], rows: [["standard_user", "secret_sauce"]] } };
  const accented: Lists = { when: ["Ingresa <Usuário> y <Contraseña>"], then: ["Se muestra el catálogo"], examples: { columns: ["Usuário", "Contraseña"], rows: [["standard_user", "secret_sauce"]] } };
  const mixed: Lists = { when: ["Ingresa <usuario> y la contraseña secret_sauce"], then: ["Se muestra el catálogo"], examples: { columns: ["usuario"], rows: [["standard_user"], ["locked_out_user"]] } };
  const invented: Lists = { when: ['Escribe "Hunter2!" en el campo "Password"'], then: ["Se muestra el catálogo"] };
  const noData: Lists = { given: ["La tienda está abierta"], when: ['Hace clic en el botón "Login"'], then: ['Se muestra "Products"'] };
  const variants = [literal, quoted, named, accented, mixed, invented, noData];

  const gherkinCase = (id: string, spec: ItemSpec, lists: Lists): Record<string, unknown> => {
    const { preconditions: _p, steps: _s, expectedResult: _e, testData: _t, ...rest } = caseFor(id, spec);
    return { ...rest, gherkin: { given: lists.given ?? [], when: lists.when, then: lists.then, ...(lists.examples === undefined ? {} : { examples: lists.examples }) } };
  };
  const designWith = (call: Parameters<Handler>[0], pick: (index: number) => Lists): string =>
    JSON.stringify({ assessment: "ready", assumptions: [], testCases: itemsInPrompt(call).map((entry, index) => gherkinCase(entry.id, entry as unknown as ItemSpec, pick(index))) });

  it.each(Array.from({ length: 20 }, (_, seed) => seed + 1))("seed %i: names in the steps, columns equal to the names, no invented value", async (seed) => {
    const random = seeded(seed);
    const picks = FULL_ITEMS.map(() => variants[Math.floor(random() * variants.length)]!);
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return analysisReply(FULL_ITEMS);
      if (kind === "design" || (kind === "targeted" && stageOfTargeted(call) === "design")) return designWith(call, (index) => picks[index]!);
      return new Error(`Unexpected ${kind} call`);
    };
    const { client } = scriptedClient(handler);
    const response = (await reviewStory(casesRequest({ gherkin: true, context: CONTEXT }), baseDeps(client))) as CompletedResponse;
    expect(response.status).toBe("completed");
    for (const testCase of response.testCases) {
      const gherkin = testCase.gherkin!;
      expect(GherkinCaseSchema.safeParse(gherkin).success).toBe(true);
      const used = [...new Set([...gherkin.given, ...gherkin.when, ...gherkin.then].flatMap((line) => [...line.matchAll(/<([a-z][a-z0-9_]*)>/g)].map((match) => match[1]!)))];
      const columns = gherkin.examples?.columns ?? [];
      // Every parameter has its column and every column is used, and the names are the ones the panel proposes.
      expect([...columns].sort()).toEqual([...used].sort());
      for (const name of columns) expect(slugTestDataName(name)).toBe(name);
      // A typed value of the input is never left as a literal in the steps; the executor gets the names.
      expect(testCase.steps.join("\n")).not.toMatch(/standard_user|secret_sauce/);
      for (const name of columns) expect(testCase.testData.some((line) => line.startsWith(`${name}: `))).toBe(true);
      // A value the input does not state is never put in a cell, and is flagged when a step still has it.
      expect(JSON.stringify(gherkin.examples ?? {})).not.toContain("Hunter2");
      if (testCase.steps.some((line) => line.includes("Hunter2"))) expect(testCase.missingInformation.some((note) => note.includes("Hunter2"))).toBe(true);
      // Idempotent: preparing the prepared case again changes nothing.
      const again = prepareGherkinCase({ id: testCase.id, title: testCase.title, coverageItemId: "CI-001", gherkin }, "CI-001", { corpus: CONTEXT, language: "es" });
      expect(again.gherkin).toEqual(gherkin);
    }
  });
});
