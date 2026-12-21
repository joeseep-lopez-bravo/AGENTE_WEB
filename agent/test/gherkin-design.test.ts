import { describe, expect, it } from "vitest";
import { GherkinCaseSchema, ReviewRequestSchema, type ReviewRequest } from "../src/contract/index.js";
import { applyGherkin, canonicalName, gherkinChecks, gherkinCorpus, isVerbatim, prepareGherkinCase, type GherkinContext } from "../src/design/gherkin.js";

const request = (patch: Record<string, unknown> = {}): ReviewRequest =>
  ReviewRequestSchema.parse({
    title: "Sign in",
    story: "As a registered user I sign in with ana@example.com and the password Secret-42.",
    acceptanceCriteria: [{ id: "AC-1", text: "The session lasts 30 minutes." }],
    context: "The test account is admin_user.",
    language: "en",
    dataAuthorization: { classification: "synthetic" },
    mode: "cases",
    casesInput: { closed: true, questions: [{ id: "Q-001", text: "Which role?", state: "answered", answer: "The role is auditor." }] },
    ...patch,
  });

const CONTEXT: GherkinContext = { corpus: gherkinCorpus(request()), language: "en" };
const base = (gherkin: unknown, extra: Record<string, unknown> = {}) => ({ id: "TC-001", title: "Sign in", coverageItemId: "CI-001", gherkin, ...extra });
const plain = { given: ["a registered user"], when: ["the user signs in"], then: ["the account page is shown"] };
const outline = (rows: unknown[], columns: unknown[] = ["email", "password"]) => ({
  given: ["the sign-in page"],
  when: ["the user signs in with <email> and <password>"],
  then: ["the account of <email> is shown"],
  examples: { columns, rows },
});
const codes = (prepared: ReturnType<typeof prepareGherkinCase>) => prepared.issues.map((entry) => entry.code);

describe("the text a cell may be quoted from", () => {
  it("is the story, the criteria, the context and the answers, never anything else", () => {
    const corpus = gherkinCorpus(request());
    for (const piece of ["ana@example.com", "Secret-42", "30 minutes", "admin_user", "auditor"]) expect(corpus).toContain(piece);
    expect(corpus).not.toContain("Sign in with");
  });

  it("matches a whole token, exactly: 17 is in '17 years', not in '2017'; case and accents count", () => {
    expect(isVerbatim("17", "age 17 years")).toBe(true);
    expect(isVerbatim("17", "year 2017")).toBe(false);
    expect(isVerbatim("ana", "Ana is here")).toBe(false);
    expect(isVerbatim("Ana", "Ana is here")).toBe(true);
    expect(isVerbatim("José", "Jose is here")).toBe(false);
    expect(isVerbatim("ana@example.com", "mail ana@example.com now")).toBe(true);
    expect(isVerbatim("$29.99", "price $29.99.")).toBe(true);
    expect(isVerbatim("", "x")).toBe(false);
  });
});

describe("a plain scenario (G-02, AC-G1)", () => {
  it("is kept as written and the usual fields are derived from it", () => {
    const prepared = prepareGherkinCase(base(plain), "CI-001", CONTEXT);
    expect(prepared.issues).toEqual([]);
    expect(GherkinCaseSchema.safeParse(prepared.gherkin).success).toBe(true);
    expect(prepared.fields).toEqual({ preconditions: ["a registered user"], steps: ["the user signs in"], expectedResult: "the account page is shown.", testData: [], missingInformation: [] });
  });

  it("applyGherkin overwrites whatever the model wrote in the derived fields: the lists are the source of truth", () => {
    const raw = base(plain, { steps: ["other"], expectedResult: "other", preconditions: ["x"], testData: ["y: z"], missingInformation: ["keep me"], priority: "high" });
    const applied = applyGherkin(raw, prepareGherkinCase(raw, "CI-001", CONTEXT));
    expect(applied).toMatchObject({ steps: ["the user signs in"], expectedResult: "the account page is shown.", preconditions: ["a registered user"], testData: [], missingInformation: ["keep me"], priority: "high" });
    expect(applied["gherkin"]).toEqual(plain);
  });

  it("trims, collapses spaces and drops empty steps (not failed checks)", () => {
    const prepared = prepareGherkinCase(base({ given: ["  a   registered\nuser ", "", "   "], when: [" signs in "], then: ["it works"] }), "CI-001", CONTEXT);
    expect(prepared.issues).toEqual([]);
    expect(prepared.gherkin).toEqual({ given: ["a registered user"], when: ["signs in"], then: ["it works"] });
  });

  it("a {{name}} written by the model becomes <name> in the Gherkin and {{name}} again only in the derived fields of an outline", () => {
    const prepared = prepareGherkinCase(base({ given: [], when: ["signs in as {{email}}"], then: ["sees {{email}}"], examples: { columns: ["email"], rows: [["ana@example.com"]] } }), "CI-001", CONTEXT);
    expect(prepared.gherkin!.when).toEqual(["signs in as <email>"]);
    expect(prepared.fields.steps).toEqual(["signs in as {{email}}"]);
    expect(prepared.issues).toEqual([]);
  });
});

describe("the failed checks of the lists (G-04, AC-G3)", () => {
  it("no When and no Then", () => {
    expect(codes(prepareGherkinCase(base({ given: ["a page"], when: [], then: ["the page is shown"] }), "CI-001", CONTEXT))).toEqual(["gherkin_missing_when"]);
    expect(codes(prepareGherkinCase(base({ given: [], when: ["x"], then: ["", "  "] }), "CI-001", CONTEXT))).toEqual(["gherkin_missing_then"]);
  });

  it("a case with no gherkin object at all keeps the model's own fields and says it is missing", () => {
    const raw = { id: "TC-001", title: "Sign in", coverageItemId: "CI-001", preconditions: ["p"], steps: ["s"], expectedResult: "e", testData: [] };
    const prepared = prepareGherkinCase(raw, "CI-001", CONTEXT);
    expect(codes(prepared)).toEqual(["gherkin_missing"]);
    expect(prepared.gherkin).toBeUndefined();
    expect(applyGherkin(raw, prepared)).toMatchObject({ preconditions: ["p"], steps: ["s"], expectedResult: "e" });
  });

  it("a partial Gherkin (no Then) still yields a valid case to carry the failure: the title as the step, a null expected result explained", () => {
    const raw = base({ given: [], when: ["signs in"], then: [] });
    const applied = applyGherkin(raw, prepareGherkinCase(raw, "CI-001", CONTEXT));
    expect(applied["expectedResult"]).toBeNull();
    expect(applied["missingInformation"]).toEqual(["The Gherkin has no Then step."]);
    expect(applied["gherkin"]).toBeUndefined();
  });

  it.each([
    ["Given a registered user", "en"],
    ["When the user signs in", "en"],
    ["Dado que existe una cuenta", "es"],
    ["Cuando el usuario entra", "es"],
    ["Y el usuario espera", "es"],
    ["Entonces se muestra la cuenta", "es"],
  ])("a step that starts with a keyword (%s) is a failed check", (step) => {
    const prepared = prepareGherkinCase(base({ given: [], when: [step], then: ["the page is shown"] }), "CI-001", CONTEXT);
    expect(codes(prepared)).toEqual(["gherkin_step_starts_with_keyword"]);
  });

  it("a Then that is an action, or says the same as a When, is a failed check; a real outcome is not", () => {
    expect(codes(prepareGherkinCase(base({ given: [], when: ["the user signs in"], then: ["the user clicks the account button"] }), "CI-001", CONTEXT))).toEqual(["gherkin_then_restates_action"]);
    expect(codes(prepareGherkinCase(base({ given: [], when: ["el usuario inicia sesión"], then: ["el usuario pulsa Entrar"] }), "CI-001", { ...CONTEXT, language: "es" }))).toEqual(["gherkin_then_restates_action"]);
    expect(codes(prepareGherkinCase(base({ given: [], when: ["the user signs in"], then: ["the user signs in"] }), "CI-001", CONTEXT))).toContain("gherkin_then_restates_action");
    expect(codes(prepareGherkinCase(base({ given: [], when: ["the user signs in"], then: ["the account page shows the name"] }), "CI-001", CONTEXT))).toEqual([]);
    expect(codes(prepareGherkinCase(base({ given: [], when: ["the user signs in"], then: ["the user sees the account page"] }), "CI-001", CONTEXT))).toEqual([]);
  });

  it("the same step twice in a row is a failed check, also across the lists; the same step apart is not", () => {
    expect(codes(prepareGherkinCase(base({ given: [], when: ["signs in", "Signs  in."], then: ["x shown"] }), "CI-001", CONTEXT))).toEqual(["gherkin_duplicate_step"]);
    expect(codes(prepareGherkinCase(base({ given: ["the page is open"], when: ["the page is open"], then: ["x shown"] }), "CI-001", CONTEXT))).toEqual(["gherkin_duplicate_step"]);
    expect(codes(prepareGherkinCase(base({ given: [], when: ["opens", "signs in", "opens"], then: ["x shown"] }), "CI-001", CONTEXT))).toEqual([]);
  });

  it("stays inside the limits: the lists are cut to fit the schema and the case says so", () => {
    const many = Array.from({ length: 15 }, (_, index) => `step number ${index} here`);
    const prepared = prepareGherkinCase(base({ given: [], when: many, then: ["ok shown"] }), "CI-001", CONTEXT);
    expect(codes(prepared)).toEqual(["gherkin_limits"]);
    expect(prepared.gherkin!.when).toHaveLength(12);
    expect(GherkinCaseSchema.safeParse(prepared.gherkin).success).toBe(true);
  });
});

describe("outlines: parameters, columns and rows (G-11, G-12, AC-G8)", () => {
  it("a consistent outline has no issue and the first row feeds the test data lines", () => {
    const prepared = prepareGherkinCase(base(outline([["ana@example.com", "Secret-42"]])), "CI-001", CONTEXT);
    expect(prepared.issues).toEqual([]);
    expect(prepared.fields.testData).toEqual(["email: ana@example.com", "password: Secret-42"]);
    expect(prepared.fields.steps).toEqual(["the user signs in with {{email}} and {{password}}"]);
    expect(prepared.missingData).toEqual([]);
  });

  it("a cell the input does not state is emptied by code and marked as missing; a verbatim one is kept (AC-G8)", () => {
    const prepared = prepareGherkinCase(base(outline([["invented@mail.com", "Secret-42"], ["ana@example.com", "hunter2"]])), "CI-001", CONTEXT);
    expect(prepared.issues).toEqual([]);
    expect(prepared.emptiedCells).toBe(2);
    expect(prepared.gherkin!.examples!.rows).toEqual([["", "Secret-42"], ["ana@example.com", ""]]);
    expect(prepared.missingData).toEqual(["email", "password"]);
    expect(prepared.fields.missingInformation).toEqual(["Data is missing in the examples table: email, password."]);
    expect(prepareGherkinCase(base(outline([["x", "y"]])), "CI-001", { ...CONTEXT, language: "es" }).fields.missingInformation).toEqual(["Faltan datos en la tabla de ejemplos: email, password."]);
  });

  it("a cell quoted from the human answers or the context is kept", () => {
    const prepared = prepareGherkinCase(base({ given: [], when: ["signs in as <role> with <user>"], then: ["the home of <role> is shown"], examples: { columns: ["role", "user"], rows: [["auditor", "admin_user"]] } }), "CI-001", CONTEXT);
    expect(prepared.gherkin!.examples!.rows).toEqual([["auditor", "admin_user"]]);
    expect(prepared.missingData).toEqual([]);
  });

  it("a parameter without a column, and a column nobody uses, are failed checks (not silent)", () => {
    expect(codes(prepareGherkinCase(base(outline([["ana@example.com"]], ["email"])), "CI-001", CONTEXT))).toEqual(["gherkin_param_without_column"]);
    const unused = prepareGherkinCase(base({ ...outline([["ana@example.com", "x"]]), when: ["signs in with <email>"], then: ["it is shown"] }), "CI-001", CONTEXT);
    expect(codes(unused)).toEqual(["gherkin_column_unused"]);
    expect(unused.issues[0]!.detail).toContain('"password"');
  });

  it("a parameter with no examples table at all is a failed check and the case keeps its steps", () => {
    const prepared = prepareGherkinCase(base({ given: [], when: ["signs in as <user>"], then: ["it is shown"] }), "CI-001", CONTEXT);
    expect(codes(prepared)).toEqual(["gherkin_param_without_column"]);
    expect(prepared.gherkin!.examples).toBeUndefined();
  });

  it("a row with more or fewer cells than columns is a failed check, and the row is fitted to the columns", () => {
    const prepared = prepareGherkinCase(base(outline([["ana@example.com"], ["ana@example.com", "Secret-42", "extra"]])), "CI-001", CONTEXT);
    expect(codes(prepared)).toEqual(["gherkin_row_width", "gherkin_row_width"]);
    expect(prepared.gherkin!.examples!.rows).toEqual([["ana@example.com", ""], ["ana@example.com", "Secret-42"]]);
    expect(GherkinCaseSchema.safeParse(prepared.gherkin).success).toBe(true);
  });

  it("names are canonical (Email -> email, 'Nombre de usuario' -> nombre_de_usuario) in the steps and the columns alike", () => {
    expect(canonicalName("Nombre de usuario")).toBe("nombre_de_usuario");
    const prepared = prepareGherkinCase(base({ given: [], when: ["signs in as <Email>"], then: ["sees <Email>"], examples: { columns: ["Email"], rows: [["ana@example.com"]] } }), "CI-001", CONTEXT);
    expect(prepared.issues).toEqual([]);
    expect(prepared.gherkin!.when).toEqual(["signs in as <email>"]);
    expect(prepared.gherkin!.examples!.columns).toEqual(["email"]);
  });

  it("puts the columns in the order the steps use them, and the table with them (canonical order, not a failed check)", () => {
    const prepared = prepareGherkinCase(base(outline([["Secret-42", "ana@example.com"]], ["password", "email"])), "CI-001", CONTEXT);
    expect(prepared.issues).toEqual([]);
    expect(prepared.gherkin!.examples).toEqual({ columns: ["email", "password"], rows: [["ana@example.com", "Secret-42"]] });
  });

  it("an outline with columns and no rows gets one empty row to complete; a duplicated column is dropped", () => {
    const empty = prepareGherkinCase(base(outline([])), "CI-001", CONTEXT);
    expect(empty.gherkin!.examples!.rows).toEqual([["", ""]]);
    expect(empty.missingData).toEqual(["email", "password"]);
    const duplicated = prepareGherkinCase(base(outline([["ana@example.com", "Secret-42", "ana@example.com"]], ["email", "password", "email"])), "CI-001", CONTEXT);
    expect(duplicated.gherkin!.examples!.columns).toEqual(["email", "password"]);
  });

  it("empties a cell that is too long even when it is quoted, and cuts rows and columns to the limits", () => {
    const long = "word ".repeat(50).trim();
    const prepared = prepareGherkinCase(base(outline([[long, "Secret-42"]])), "CI-001", { ...CONTEXT, corpus: `${CONTEXT.corpus} ${long}` });
    expect(prepared.gherkin!.examples!.rows[0]).toEqual(["", "Secret-42"]);
    const rows = Array.from({ length: 12 }, () => ["ana@example.com", "Secret-42"]);
    const tooMany = prepareGherkinCase(base(outline(rows)), "CI-001", CONTEXT);
    expect(codes(tooMany)).toEqual(["gherkin_limits"]);
    expect(tooMany.gherkin!.examples!.rows).toHaveLength(10);
  });

  it("the execution test data never enters: a value the user typed in the app is not in the corpus, so a model cell with it is emptied", () => {
    const sentinel = "Zq7-SENTINEL-user-value";
    const prepared = prepareGherkinCase(base(outline([[sentinel, sentinel]])), "CI-001", CONTEXT);
    expect(JSON.stringify(prepared.gherkin)).not.toContain(sentinel);
    expect(prepared.emptiedCells).toBe(2);
  });
});

describe("failed checks for the repair", () => {
  it("one check per code, repairable, naming the cases and what is wrong, with the rule to apply", () => {
    const issues = [
      ...prepareGherkinCase(base({ given: [], when: ["Given x"], then: ["ok shown"] }), "CI-001", CONTEXT).issues,
      ...prepareGherkinCase(base({ given: [], when: ["When y"], then: ["ok shown"] }), "CI-002", CONTEXT).issues,
      ...prepareGherkinCase(base({ given: [], when: ["signs in"], then: [] }), "CI-003", CONTEXT).issues,
    ];
    const checks = gherkinChecks(issues);
    expect(checks.map((check) => check.code)).toEqual(["gherkin_step_starts_with_keyword", "gherkin_missing_then"]);
    expect(checks[0]).toMatchObject({ ids: ["CI-001", "CI-002"], repairable: true, fixedByCode: false });
    expect(checks[0]!.message).toContain('"Given x"');
    expect(checks[0]!.message).toContain("never starts with a keyword");
    expect(checks[1]!.ids).toEqual(["CI-003"]);
    expect(gherkinChecks([])).toEqual([]);
  });
});
