import { describe, expect, it } from "vitest";
import { findInventedValues, numberValues } from "../src/chain/invention.js";

const sources = [
  "Password reset",
  "As a user, I want to reset my password, so that I can sign in again.",
  "The reset link expires after a short time.",
  "The user can request at most 3 resets per day.",
  "Internal portal. Works with Okta and the Admin console.",
  "30 minutes",
];

const invented = (text: string, extraSources: string[] = [], isTitle = false) =>
  findInventedValues([{ where: "story", text, ...(isTitle ? { isTitle: true } : {}) }], [...sources, ...extraSources]).map(
    (item) => `${item.kind}:${item.token}`,
  );

describe("numberValues normalization", () => {
  it.each([
    ["200000", ["200000"]],
    ["200.000", ["200000", "200"]],
    ["200,000", ["200000", "200"]],
    ["1.234.567", ["1234567"]],
    ["1,234,567", ["1234567"]],
    ["1.234,56", ["1234.56"]],
    ["1,234.56", ["1234.56"]],
    ["12,5", ["12.5"]],
    ["12.5", ["12.5"]],
    ["12.50", ["12.5"]],
    ["0.500", ["0.5"]],
    ["0,5", ["0.5"]],
    ["007", ["7"]],
    ["10.0", ["10"]],
    ["1.2.3", ["1.2.3"]],
  ])("%s", (raw, expected) => {
    expect(numberValues(raw)).toEqual(expected);
  });
});

describe("findInventedValues: numbers (CH-04)", () => {
  it.each([
    ["a number from the sources", "The link expires after 30 minutes.", []],
    ["a number that is nowhere", "The link expires after 45 minutes.", ["number:45"]],
    ["a percentage that is nowhere", "A fee of 12% applies.", ["number:12"]],
    ["an amount with a currency symbol", "The limit is $500 per transfer.", ["number:500"]],
    ["a duration in another language than the source", "El enlace vence a los 30 minutos.", []],
    ["a number next to a unit", "Wait 90s before retrying.", ["number:90"]],
    ["an identifier with a number", "See AC-1 and AC-2, TC-003, Q-001 and A-12.", []],
    ["a number glued to letters", "Use version v3 of the endpoint and file a2.", []],
    ["a list marker", "1. Open the page\n2) Click the button", []],
    ["a date", "It happens on 2026-12-17.", ["number:2026", "number:12", "number:17"]],
    ["a decimal", "The fee is 2.5 per month.", ["number:2.5"]],
    ["a sentence-final number", "The maximum is 3.", []],
  ])("%s", (_name, text, expected) => {
    expect(invented(text)).toEqual(expected);
  });

  it.each([
    ["200.000", "200000"],
    ["200000", "200.000"],
    ["200,000", "200.000"],
    ["1.234,56", "1,234.56"],
    ["12,5%", "12.5%"],
    ["12.5%", "12,5%"],
    ["12.50", "12,5"],
  ])("treats %s in a source and %s in the text as the same value", (inSource, inText) => {
    expect(invented(`The value is ${inText}.`, [`The value is ${inSource}.`])).toEqual([]);
  });

  it("does not treat 200 and 2000 as the same value", () => {
    expect(invented("The value is 2000.", ["The value is 200."])).toEqual(["number:2000"]);
  });

  it("reports each invented value once per place", () => {
    expect(invented("Wait 45 minutes, then 45 minutes again.")).toEqual(["number:45"]);
  });

  it("reports where the value was found", () => {
    const found = findInventedValues(
      [
        { where: "title", text: "Reset in 10 steps" },
        { where: "acceptance criterion AC-2", text: "At most 77 requests" },
      ],
      sources,
    );
    expect(found).toEqual([
      { token: "10", kind: "number", where: "title" },
      { token: "77", kind: "number", where: "acceptance criterion AC-2" },
    ]);
  });
});

describe("findInventedValues: proper-noun-like tokens (CH-04)", () => {
  it.each([
    ["a name present in the sources", "Users sign in through Okta.", []],
    ["a name with different case in the sources", "Users sign in through OKTA.", []],
    ["a name that is nowhere", "Users sign in through Keycloak.", ["proper_noun:Keycloak"]],
    ["an acronym that is nowhere", "The code arrives by SMS.", ["proper_noun:SMS"]],
    ["a sentence-initial capital word", "Customers receive the link. Reviewers see nothing.", []],
    ["a sentence-initial word after a question mark or a colon", "Is it valid? Yes: Everything works.", []],
    ["a sentence-initial word after an opening quote", 'He said. "Maybe later".', []],
    ["a sentence-initial word after a list bullet", "- Customers sign in\n* Visitors browse", []],
    ["a Spanish inverted question", "¿Quién puede entrar? ¡Nadie!", []],
    ["a sentence-initial acronym that is nowhere", "OTP codes expire.", ["proper_noun:OTP"]],
    ["a camel-case name that is nowhere", "Pay with PayPal or iPhone wallet.", ["proper_noun:PayPal", "proper_noun:iPhone"]],
    ["a common word capitalized mid-sentence that appears in lowercase in the text", "The gadget works. When the Gadget fails the gadget stops.", []],
    ["a plural of a name in the sources", "Admins sign in. Many Admins exist.", []],
    ["a day or a month", "It runs every Monday and in March.", []],
    ["a Spanish day and accent differences", "Corre cada Miércoles.", []],
    ["a single capital letter", "Plan B applies. I agree.", []],
    ["a first word and a following lower-case sentence", "As a user I reset it.", []],
    ["multi-word names where one word is new", "Use Banco Galicia for payments.", ["proper_noun:Banco", "proper_noun:Galicia"]],
    ["an identifier prefix", "See AC-1 and TC-002.", []],
  ])("%s", (_name, text, expected) => {
    expect(invented(text)).toEqual(expected);
  });

  it("does not check Title Case words in a title, but still checks acronyms and numbers", () => {
    expect(invented("Reset Password Without Calling Support", [], true)).toEqual([]);
    expect(invented("Reset Password Via SMS", [], true)).toEqual(["proper_noun:SMS"]);
    expect(invented("Reset Password In 5 Steps", [], true)).toEqual(["number:5"]);
  });

  it("checks capitalized words in a title that is written in sentence case", () => {
    expect(invented("Reset the password through Keycloak", [], true)).toEqual(["proper_noun:Keycloak"]);
  });

  it("ignores diacritics when matching", () => {
    expect(invented("Usa Zeta para entrar.", ["Se usa ZETÁ."])).toEqual([]);
    expect(invented("Pide la Contraseña ahora.", ["La contrasena es privada."])).toEqual([]);
  });
});
