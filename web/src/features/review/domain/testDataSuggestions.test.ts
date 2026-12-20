import { describe, expect, it } from "vitest";
import { addSuggestions, caseIdSlug, coverageOf, describeNotAdded, freeTestDataSlots, slugTestDataName, suggestTestData } from "./testDataSuggestions";
import { makeTestCase } from "../../../test/builders";

const named = (id: string, testData: string[]) => makeTestCase(id, { testData });
const NAME = /^[a-z][a-z0-9_]{0,31}$/;

describe("slugTestDataName: a label becomes a valid name (X-91)", () => {
  it.each([
    ["Usuario válido", "usuario_valido"],
    ["Contraseña", "contrasena"],
    ["E-mail", "e_mail"],
    ["1er producto", "dato_1er_producto"],
    ["  Order amount  ", "order_amount"],
    ["Número de tarjeta (sintética)", "numero_de_tarjeta_sintetica"],
    ["CÓDIGO   POSTAL", "codigo_postal"],
    ["Ñandú & Café", "nandu_cafe"],
    ["__x__", "x"],
    ["a", "a"],
    ["99", "dato_99"],
    ["user.name/with-symbols!", "user_name_with_symbols"],
  ])("%j gives %j", (label, expected) => {
    expect(slugTestDataName(label)).toBe(expected);
  });

  it("gives null when nothing usable is left: empty, symbols only, or letters outside the Latin alphabet", () => {
    for (const label of ["", "   ", "---", "¿¡?!", "日本語", "😀"]) {
      expect(slugTestDataName(label), JSON.stringify(label)).toBeNull();
    }
  });

  it("cuts to 32 characters without leaving a trailing underscore, and every result matches the name rule", () => {
    expect(slugTestDataName("Un nombre de dato extremadamente largo que no cabe en treinta y dos caracteres")).toBe("un_nombre_de_dato_extremadamente");
    expect(slugTestDataName(`${"a".repeat(31)} b`)).toBe("a".repeat(31));
    const prefixed = slugTestDataName(`1${"x".repeat(60)}`)!;
    expect(prefixed.startsWith("dato_1")).toBe(true);
    expect(prefixed).toHaveLength(32);
    for (const label of ["Usuario válido", "1er producto", "x".repeat(80), "Ünï-cödé 7"]) {
      expect(slugTestDataName(label)).toMatch(NAME);
    }
  });
});

describe("caseIdSlug", () => {
  it.each([
    ["TC-003", "tc_003"],
    ["TC-010", "tc_010"],
    ["tc 7.1", "tc_7_1"],
    ["ÁÑO-1", "ano_1"],
    ["", "caso"],
    ["---", "caso"],
    ["CASO-MUY-LARGO-DE-PRUEBA-0001", "caso_muy_largo_d"],
  ])("%j gives %j", (id, expected) => {
    expect(caseIdSlug(id)).toBe(expected);
  });
});

describe("suggestTestData: rows from the cases' own lines (X-91, X-94, AC-X61)", () => {
  it("turns `Label: value` into a suggested name and value, splitting at the FIRST colon and trimming", () => {
    const { suggestions, mentionsData } = suggestTestData([named("TC-001", ["Usuario válido:  standard_user ", "Hora: 10:30:00", "URL: https://x.test/a:b"])]);
    expect(mentionsData).toBe(true);
    expect(suggestions.map(({ name, value, label, fromCases, covered }) => ({ name, value, label, fromCases, covered }))).toEqual([
      { name: "usuario_valido", value: "standard_user", label: "Usuario válido", fromCases: ["TC-001"], covered: false },
      { name: "hora", value: "10:30:00", label: "Hora", fromCases: ["TC-001"], covered: false },
      { name: "url", value: "https://x.test/a:b", label: "URL", fromCases: ["TC-001"], covered: false },
    ]);
  });

  it("offers BOTH passwords of TC-001 and TC-003, as `contrasena` and `contrasena_tc_003`", () => {
    const { suggestions } = suggestTestData([
      named("TC-001", ["Usuario: standard_user", "Contraseña: secret_sauce"]),
      named("TC-002", ["Usuario: standard_user", "Contraseña: secret_sauce"]),
      named("TC-003", ["Usuario: standard_user", "Contraseña: invalid_password"]),
    ]);
    expect(suggestions.map((item) => [item.name, item.value, item.fromCases])).toEqual([
      ["usuario", "standard_user", ["TC-001", "TC-002", "TC-003"]],
      ["contrasena", "secret_sauce", ["TC-001", "TC-002"]],
      ["contrasena_tc_003", "invalid_password", ["TC-003"]],
    ]);
  });

  it("gives each different value its own name: three values, a repeated one offered once, in order", () => {
    const { suggestions } = suggestTestData([
      named("TC-001", ["Clave: a"]),
      named("TC-002", ["Clave: b"]),
      named("TC-003", ["Clave: c"]),
      named("TC-004", ["Clave: b"]),
      named("TC-005", ["Clave: a"]),
    ]);
    expect(suggestions.map((item) => [item.name, item.value, item.fromCases])).toEqual([
      ["clave", "a", ["TC-001", "TC-005"]],
      ["clave_tc_002", "b", ["TC-002", "TC-004"]],
      ["clave_tc_003", "c", ["TC-003"]],
    ]);
  });

  it("goes on with `_2`, `_3` when the case-id name is taken too, even inside one case", () => {
    const { suggestions } = suggestTestData([named("TC-003", ["Clave: a", "Clave: b", "Clave: c", "Clave: d"])]);
    expect(suggestions.map((item) => item.name)).toEqual(["clave", "clave_tc_003", "clave_tc_003_2", "clave_tc_003_3"]);
    const second = suggestTestData([named("TC-003", ["Clave: x"])], [{ name: "clave", value: "otro" }, { name: "clave_tc_003", value: "otro" }]);
    expect(second.suggestions.map((item) => item.name)).toEqual(["clave_tc_003_2"]);
  });

  it("shortens the base, never the suffix, so every name fits 32 characters and the rule: long labels near the limit and ids like TC-010", () => {
    for (const label of ["a".repeat(30), "b".repeat(32), "c".repeat(60), "un_nombre_muy_largo_con_guiones_bajos_por_todas_partes", "x_".repeat(20)]) {
      const { suggestions } = suggestTestData([named("TC-001", [`${label}: uno`]), named("TC-010", [`${label}: dos`]), named("TC-011", [`${label}: tres`])]);
      expect(suggestions, label).toHaveLength(3);
      for (const item of suggestions) {
        expect(item.name, label).toMatch(NAME);
        expect(item.name).not.toMatch(/__/);
      }
      expect(suggestions[1]!.name.endsWith("_tc_010")).toBe(true);
      expect(suggestions[2]!.name.endsWith("_tc_011")).toBe(true);
      expect(new Set(suggestions.map((item) => item.name)).size).toBe(3);
    }
    const exact = suggestTestData([named("TC-001", [`${"b".repeat(32)}: uno`]), named("TC-010", [`${"b".repeat(32)}: dos`])]).suggestions;
    expect(exact[0]!.name).toBe("b".repeat(32));
    expect(exact[1]!.name).toBe(`${"b".repeat(25)}_tc_010`);
  });

  it("takes the case versions it is given: an edited line replaces the original one", () => {
    const original = suggestTestData([named("TC-001", ["Contraseña: secret_sauce"])]);
    const edited = suggestTestData([named("TC-001", ["Contraseña: otra_clave"])]);
    expect(original.suggestions[0]!.value).toBe("secret_sauce");
    expect(edited.suggestions.map((item) => [item.name, item.value])).toEqual([["contrasena", "otra_clave"]]);
  });

  it("does not offer again what the list already has (same name and value), offers a different value under a distinct name, and marks a value held under another name", () => {
    const cases = [named("TC-001", ["Usuario: ana", "Clave: uno"]), named("TC-003", ["Clave: dos"])];
    const none = suggestTestData(cases, [{ name: "usuario", value: "ana" }, { name: "clave", value: "uno" }]);
    expect(none.suggestions.map((item) => [item.name, item.value])).toEqual([["clave_tc_003", "dos"]]);
    const other = suggestTestData([named("TC-001", ["Usuario: ana"])], [{ name: "cuenta", value: " ana " }]);
    expect(other.suggestions.map((item) => [item.name, item.covered])).toEqual([["usuario", true]]);
    const already = suggestTestData(cases, [{ name: "clave_tc_003", value: "dos" }, { name: "clave", value: "uno" }, { name: "usuario", value: "ana" }]);
    expect(already.suggestions).toEqual([]);
  });

  it("cuts a long value to 200 characters and cleans control characters", () => {
    expect(suggestTestData([named("TC-001", [`Nota: https://x.test/${"v".repeat(500)}`])]).suggestions[0]!.value).toHaveLength(200);
    expect(suggestTestData([named("TC-001", ["Otra: a\u0001b"])]).suggestions[0]!.value).toBe("a b");
  });

  it("says no data are mentioned for cases without lines or with blank ones, and tolerates no cases", () => {
    expect(suggestTestData([named("TC-001", []), named("TC-002", ["   "])])).toEqual({ suggestions: [], hints: [], mentionsData: false });
    expect(suggestTestData([])).toEqual({ suggestions: [], hints: [], mentionsData: false });
  });
});

describe("hints and values (X-97, AC-X63)", () => {
  const value = (line: string) => suggestTestData([named("TC-001", [line])]);

  it("shows the guidance line of the example as a hint, never as a suggestion, and offers the URL", () => {
    const result = suggestTestData([named("TC-001", ["Producto P1: primer producto visible del catálogo; registrar su nombre.", "URL: https://www.saucedemo.com/inventory.html"])]);
    expect(result.suggestions.map((item) => [item.name, item.value])).toEqual([["url", "https://www.saucedemo.com/inventory.html"]]);
    expect(result.hints).toEqual([{ caseId: "TC-001", text: "Producto P1: primer producto visible del catálogo; registrar su nombre." }]);
  });

  it.each([
    ["Dato: a;b", "value"],
    ["Dato: uno; dos", "hint"],
    ["Dato: uno dos tres cuatro cinco seis", "value"],
    ["Dato: uno dos tres cuatro cinco seis siete", "hint"],
    [`Dato: ${"x".repeat(60)}`, "value"],
    [`Dato: ${"x".repeat(61)}`, "hint"],
    [`Dato: ${"palabra ".repeat(6)}x`, "hint"],
    ["Dato: https://www.saucedemo.com/una/ruta/muy/larga/que/supera/los/sesenta/caracteres/index.html?x=1", "value"],
    ["Dato: https://x.test/a;b", "value"],
    ["Dato: standard_user", "value"],
    ["Dato: 49.99", "value"],
    ["Hora: 10:30", "value"],
    ["Dato: dos palabras", "value"],
    ["Dato:", "hint"],
    ["Sin dos puntos", "hint"],
    ["日本語: valor", "hint"],
  ])("%j is a %s", (line, kind) => {
    const result = value(line);
    expect(result.suggestions.length > 0 ? "value" : "hint", line).toBe(kind);
    expect(result.suggestions.length + result.hints.length).toBe(1);
  });

  it("lists each hint once, caps them, and never counts them as missing", () => {
    const lines = Array.from({ length: 500 }, (_, index) => `línea ${index} sin separador`);
    expect(suggestTestData([named("TC-001", lines)]).hints).toHaveLength(30);
    expect(suggestTestData([named("TC-001", ["Igual"]), named("TC-002", ["Igual"])]).hints).toEqual([{ caseId: "TC-001", text: "Igual" }]);
  });
});

describe("coverageOf: what each case still needs (X-95, AC-X61)", () => {
  const cases = [
    named("TC-001", ["Usuario: standard_user", "Contraseña: secret_sauce"]),
    named("TC-003", ["Usuario: standard_user", "Contraseña: invalid_password", "Producto: primer producto; registrar su nombre."]),
    named("TC-004", []),
  ];

  it("counts a line as covered when an entry holds the same value, trimmed, and lists the missing lines", () => {
    expect(coverageOf(cases, [{ name: "u", value: " standard_user " }, { name: "c", value: "secret_sauce" }])).toEqual([
      { caseId: "TC-001", total: 2, covered: 2, missing: [] },
      { caseId: "TC-003", total: 2, covered: 1, missing: ["Contraseña: invalid_password"] },
      { caseId: "TC-004", total: 0, covered: 0, missing: [] },
    ]);
  });

  it("shows everything missing with an empty list, and each case covered once its entry exists", () => {
    expect(coverageOf(cases, []).map((item) => item.missing.length)).toEqual([2, 2, 0]);
    const full = coverageOf(cases, [{ name: "usuario", value: "standard_user" }, { name: "contrasena", value: "secret_sauce" }, { name: "contrasena_tc_003", value: "invalid_password" }]);
    expect(full.every((item) => item.covered === item.total && item.missing.length === 0)).toBe(true);
  });

  it("never counts a guidance line as missing, and a case without lines needs nothing", () => {
    const [only] = coverageOf([named("TC-009", ["Producto: algo; hacer otra cosa."])], []);
    expect(only).toEqual({ caseId: "TC-009", total: 0, covered: 0, missing: [] });
  });
});

describe("the limit of 30 entries (X-96, AC-X62)", () => {
  it("counts the free slots", () => {
    expect(freeTestDataSlots(0)).toBe(30);
    expect(freeTestDataSlots(27)).toBe(3);
    expect(freeTestDataSlots(40)).toBe(0);
  });

  it("adds up to the limit and says how many did not fit, never dropping them silently", () => {
    const existing = Array.from({ length: 28 }, (_, index) => ({ name: `d${index}`, value: "x" }));
    const items = Array.from({ length: 5 }, (_, index) => ({ name: `n${index}`, value: "y" }));
    const outcome = addSuggestions(existing, items);
    expect(outcome.entries).toHaveLength(30);
    expect(outcome).toMatchObject({ added: 2, notAdded: 3 });
    expect(addSuggestions([], items)).toMatchObject({ added: 5, notAdded: 0 });
    expect(addSuggestions(existing, items, 28)).toMatchObject({ added: 0, notAdded: 5 });
  });

  it("describes what did not fit in plain Spanish", () => {
    expect(describeNotAdded(3)).toBe("No cupieron 3 datos: el máximo son 30 datos de prueba. Quite alguno de la lista y vuelva a intentarlo.");
    expect(describeNotAdded(1)).toContain("No cupo 1 dato");
  });
});
