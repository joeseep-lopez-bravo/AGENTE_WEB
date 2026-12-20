import { describe, expect, it } from "vitest";
import {
  ALWAYS_INCLUDED,
  DEFAULT_KNOWLEDGE_BUDGET_TOKENS,
  KNOWLEDGE_MODULES,
  KNOWLEDGE_MODULE_IDS,
  detectSignals,
  normalizeForRouting,
  renderKnowledge,
  routeKnowledge,
  techniqueSignals,
  type KnowledgeModule,
  type KnowledgeModuleId,
  type RouterStory,
} from "../src/knowledge/index.js";

/** Small test modules: the router takes the list as a parameter, so these tests do not depend on the written pack. */
const mod = (id: KnowledgeModuleId, tokensEstimate = 100): KnowledgeModule => ({
  id,
  title: `Module ${id}`,
  appliesWhen: "test",
  tokensEstimate,
  content: `content of ${id}`,
  sources: ["0.0.0"],
});
const MODULES = KNOWLEDGE_MODULE_IDS.map((id) => mod(id));

const ids = (route: { modules: readonly KnowledgeModule[] }) => route.modules.map((module) => module.id);
const route = (story: RouterStory, purpose: "analysis" | "test_analysis" | "design" = "test_analysis", extra: object = {}) =>
  routeKnowledge(story, { modules: MODULES, purpose, ...extra });

// Stories in Spanish and English, written like the examples of the repository.
const LOGIN_ES: RouterStory = {
  title: "Inicio de sesión",
  story: "Como usuario, quiero iniciar sesión de forma segura, para acceder a mi cuenta.",
  acceptanceCriteria: [
    { id: "AC-1", text: "El sistema debe responder rápido al iniciar sesión." },
    { id: "AC-2", text: "Tras varios intentos fallidos la cuenta se bloquea." },
    { id: "AC-3", text: "La sesión expira después de 30 minutos de inactividad." },
  ],
};

const DISCOUNTS_EN: RouterStory = {
  title: "Automatic checkout discounts",
  story: "As a shopper, I want discounts applied automatically, so that I pay the right amount.",
  acceptanceCriteria: [
    { id: "AC-1", text: "A Gold member gets 10% off orders under 50.00." },
    { id: "AC-2", text: "A coupon adds 5% off but cannot be combined with a member discount on orders under 50.00." },
    { id: "AC-3", text: "If the member is Silver and the order is at least 100.00, the discount is 5%." },
  ],
};

const SEATS_ES: RouterStory = {
  title: "Reserva de asientos",
  story: "Como pasajero, quiero reservar un asiento, para viajar cómodo.",
  acceptanceCriteria: [
    { id: "AC-1", text: "Un asiento disponible pasa a reservado cuando el pasajero confirma." },
    { id: "AC-2", text: "Un asiento reservado no puede reservarse otra vez hasta que se cancele la reserva." },
  ],
};

const UPLOAD_EN: RouterStory = {
  title: "Upload a profile picture",
  story: "As a user, I want to upload a profile picture, so that others recognize me.",
  acceptanceCriteria: [
    { id: "AC-1", text: "The file must be a PNG or a JPG image of at most 5 MB." },
    { id: "AC-2", text: "Any other file type is rejected with an error message." },
  ],
};

const SEARCH_EN: RouterStory = {
  title: "Search filter",
  story: "As a shopper, I want to filter search results, so that I find products faster.",
  acceptanceCriteria: [
    { id: "AC-1", text: "The price filter accepts a range between 10 and 500." },
    { id: "AC-2", text: "The search box accepts text of up to 100 characters." },
  ],
};

const PLAIN: RouterStory = {
  title: "Greeting",
  story: "As a visitor, I want to see a welcome message, so that I know the site works.",
  acceptanceCriteria: [{ id: "AC-1", text: "The home page shows the welcome message." }],
};

describe("normalizeForRouting", () => {
  it("lowercases and removes accents, so Spanish words match without them", () => {
    expect(normalizeForRouting("Mínimo ESTADO sesión")).toBe("minimo estado sesion");
  });
});

describe("detectSignals", () => {
  it("finds numeric thresholds, ranges, dates, lengths, percentages and amounts", () => {
    for (const text of [
      "La contraseña debe tener de 8 a 20 caracteres.",
      "Password length between 8 and 20 characters.",
      "El descuento es del 15 por ciento.",
      "Orders over 100.00 get free shipping.",
      "La fecha de entrega es 2026-12-31.",
      "El saldo mínimo es obligatorio.",
      "Debe cargarse al menos un archivo.",
      "Puede reintentar hasta 3 veces.",
      "Up to 3 attempts are allowed.",
    ]) {
      expect(detectSignals(text).boundary.length, text).toBeGreaterThan(0);
    }
  });

  it("does not take everyday uses of hasta or entre as limits", () => {
    expect(detectSignals("El usuario espera hasta que cargue la página, entre otras cosas.").boundary).toEqual([]);
  });

  it("finds conditions that together decide an outcome", () => {
    expect(detectSignals("Si el cliente es Gold y tiene un cupón, se aplica el mejor descuento.").decision.length).toBeGreaterThan(0);
    expect(detectSignals("If the user is an admin and the account is active, show the panel.").decision.length).toBeGreaterThan(0);
    expect(detectSignals("The coupon cannot be combined with a member discount.").decision.length).toBeGreaterThanOrEqual(2);
  });

  it("finds states, statuses, events and transitions", () => {
    expect(detectSignals("La cuenta pasa de activa a inactiva.").state.length).toBeGreaterThanOrEqual(2);
    expect(detectSignals("The order status changes once the payment is confirmed.").state.length).toBeGreaterThan(0);
    expect(detectSignals("El asiento reservado se libera tras cancelar.").state.length).toBeGreaterThanOrEqual(2);
  });

  it("finds authentication, authorization, files and input handling", () => {
    const security = detectSignals("El usuario inicia sesión con su contraseña y su rol de administrador.").securityOrInput;
    expect(security.length).toBeGreaterThanOrEqual(2);
    expect(detectSignals("Upload a CSV file.").securityOrInput.length).toBeGreaterThan(0);
  });

  it("finds non-functional words in both languages", () => {
    expect(detectSignals("La página debe cargar en menos de 2 segundos: buen rendimiento y accesibilidad.").nonFunctional.length).toBeGreaterThanOrEqual(2);
    expect(detectSignals("It must be secure, accessible and compatible with every browser.").nonFunctional.length).toBeGreaterThanOrEqual(2);
  });

  it("finds nothing in a plain story", () => {
    const signals = detectSignals("As a visitor, I want to see a welcome message. The home page shows it.");
    expect(signals).toEqual({ boundary: [], decision: [], state: [], securityOrInput: [], nonFunctional: [] });
  });
});

describe("routeKnowledge (AC-K4)", () => {
  it("always includes process-and-traceability, acceptance-criteria and test-case-quality for the test analysis", () => {
    const chosen = ids(route(PLAIN));
    for (const id of ALWAYS_INCLUDED) expect(chosen).toContain(id);
    expect(chosen).not.toContain("boundary-value-analysis");
    expect(chosen).not.toContain("decision-table");
    expect(chosen).not.toContain("state-transition");
  });

  it("selects boundary-value analysis and equivalence partitioning for thresholds and ranges", () => {
    for (const story of [SEARCH_EN, UPLOAD_EN, DISCOUNTS_EN, LOGIN_ES]) {
      const chosen = ids(route(story));
      expect(chosen).toContain("boundary-value-analysis");
      expect(chosen).toContain("equivalence-partitioning");
    }
  });

  it("selects the decision table for combined rules", () => {
    const result = route(DISCOUNTS_EN);
    expect(ids(result)).toContain("decision-table");
    expect(result.reasons.find((item) => item.id === "decision-table")?.reason).toMatch(/several conditions/);
    expect(ids(route(SEATS_ES))).not.toContain("decision-table");
    expect(ids(route(PLAIN))).not.toContain("decision-table");
  });

  it("selects state transition for states and events", () => {
    expect(ids(route(SEATS_ES))).toContain("state-transition");
    expect(ids(route(LOGIN_ES))).toContain("state-transition");
    expect(ids(route(PLAIN))).not.toContain("state-transition");
  });

  it("adds experience-based guidance for authentication, authorization, uploads and input handling", () => {
    expect(ids(route(LOGIN_ES))).toContain("experience-based");
    expect(ids(route(UPLOAD_EN))).toContain("experience-based");
    expect(ids(route(SEARCH_EN))).toContain("experience-based");
    expect(ids(route(PLAIN))).not.toContain("experience-based");
  });

  it("adds non-functional for quality words", () => {
    expect(ids(route(LOGIN_ES))).toContain("non-functional");
    expect(ids(route(PLAIN))).not.toContain("non-functional");
  });

  it("gives a reason for every chosen module and records the tokens", () => {
    const result = route(LOGIN_ES);
    expect(result.reasons.map((item) => item.id)).toEqual(ids(result));
    expect(result.reasons.every((item) => item.reason.length > 0)).toBe(true);
    expect(result.tokens).toBe(result.modules.reduce((sum, module) => sum + module.tokensEstimate, 0));
    expect(result.reasons.find((item) => item.id === "process-and-traceability")?.reason).toBe("always included");
  });

  it("is deterministic and keeps the order of the module list", () => {
    const first = route(DISCOUNTS_EN);
    expect(route(DISCOUNTS_EN)).toEqual(first);
    const order = MODULES.map((module) => module.id);
    expect(ids(first)).toEqual(order.filter((id) => ids(first).includes(id)));
  });

  it("is accent-insensitive", () => {
    const accented = route({ title: "t", story: "El saldo mínimo es obligatorio." });
    const plain = route({ title: "t", story: "El saldo minimo es obligatorio." });
    expect(ids(accented)).toEqual(ids(plain));
    expect(ids(accented)).toContain("boundary-value-analysis");
  });

  it("reads the context too", () => {
    const withContext = route({ ...PLAIN, context: "Debe responder en menos de 2 segundos." });
    expect(ids(withContext)).toContain("boundary-value-analysis");
    expect(ids(withContext)).toContain("non-functional");
  });

  it("gives the review only the static review and acceptance criteria modules, never the techniques (K-09)", () => {
    const result = route(LOGIN_ES, "analysis");
    expect(ids(result)).toEqual(["acceptance-criteria", "static-review"].sort((a, b) => MODULES.findIndex((m) => m.id === a) - MODULES.findIndex((m) => m.id === b)));
    expect(ids(route(DISCOUNTS_EN, "analysis"))).not.toContain("boundary-value-analysis");
  });

  it("gives the design the quality module plus the modules of the techniques of its items", () => {
    const result = route(DISCOUNTS_EN, "design", { techniques: ["decision_table", "boundary_value_analysis", "decision_table"] });
    expect(ids(result)).toEqual(["test-case-quality", "boundary-value-analysis", "decision-table"].sort((a, b) => MODULES.findIndex((m) => m.id === a) - MODULES.findIndex((m) => m.id === b)));
    expect(result.reasons.find((item) => item.id === "decision-table")?.reason).toContain("decision_table");
    // Techniques of the experience family share one module; acceptance_criteria_based needs nothing more.
    expect(ids(route(PLAIN, "design", { techniques: ["error_guessing", "exploratory", "acceptance_criteria_based"] }))).toEqual(["test-case-quality", "experience-based"].sort((a, b) => MODULES.findIndex((m) => m.id === a) - MODULES.findIndex((m) => m.id === b)));
  });

  it("falls back to the story signals in the design when no techniques are given", () => {
    const chosen = ids(route(SEATS_ES, "design"));
    expect(chosen).toContain("test-case-quality");
    expect(chosen).toContain("state-transition");
    expect(chosen).not.toContain("non-functional");
  });

  it("drops the least relevant modules first when the budget is short, and lists them", () => {
    const heavy = KNOWLEDGE_MODULE_IDS.map((id) => mod(id, 1000));
    const result = routeKnowledge(LOGIN_ES, { modules: heavy, purpose: "test_analysis", budgetTokens: 4000 });
    expect(result.tokens).toBeLessThanOrEqual(4000);
    expect(ids(result)).toContain("process-and-traceability");
    expect(ids(result)).toContain("acceptance-criteria");
    expect(result.dropped.length).toBeGreaterThan(0);
    // The weakest signals go first: non-functional and experience-based, before the always-included ones.
    expect(result.dropped[0]).toBe("non-functional");
    expect(result.dropped).not.toContain("process-and-traceability");
    for (const id of result.dropped) expect(ids(result)).not.toContain(id);
  });

  it("keeps everything when the budget is large and nothing when it is zero", () => {
    expect(route(DISCOUNTS_EN, "test_analysis", { budgetTokens: 100_000 }).dropped).toEqual([]);
    const none = route(DISCOUNTS_EN, "test_analysis", { budgetTokens: 0 });
    expect(none.modules).toEqual([]);
    expect(none.tokens).toBe(0);
    expect(none.dropped.length).toBeGreaterThan(0);
  });

  it("uses a default budget of 6000 tokens", () => {
    expect(DEFAULT_KNOWLEDGE_BUDGET_TOKENS).toBe(6000);
    const heavy = KNOWLEDGE_MODULE_IDS.map((id) => mod(id, 2000));
    expect(routeKnowledge(DISCOUNTS_EN, { modules: heavy, purpose: "test_analysis" }).tokens).toBeLessThanOrEqual(6000);
  });

  it("reports the modules the pack does not have instead of failing", () => {
    const partial = MODULES.filter((module) => module.id !== "decision-table");
    const result = routeKnowledge(DISCOUNTS_EN, { modules: partial, purpose: "test_analysis" });
    expect(result.missing).toContain("decision-table");
    expect(ids(result)).not.toContain("decision-table");
    const empty = routeKnowledge(DISCOUNTS_EN, { modules: [], purpose: "test_analysis" });
    expect(empty).toMatchObject({ modules: [], tokens: 0, dropped: [] });
    expect(empty.missing).toContain("process-and-traceability");
  });

  it("works with the real pack by default and stays inside the default budget", () => {
    for (const purpose of ["analysis", "test_analysis", "design"] as const) {
      const result = routeKnowledge(DISCOUNTS_EN, { purpose });
      expect(result.tokens).toBeLessThanOrEqual(DEFAULT_KNOWLEDGE_BUDGET_TOKENS);
      expect(result.modules.every((module) => KNOWLEDGE_MODULES.includes(module))).toBe(true);
    }
  });
});

describe("renderKnowledge", () => {
  it("is empty without modules and titles each module otherwise", () => {
    expect(renderKnowledge([])).toBe("");
    expect(renderKnowledge([mod("decision-table"), mod("state-transition")])).toBe(
      "### Module decision-table\ncontent of decision-table\n\n### Module state-transition\ncontent of state-transition",
    );
  });
});

describe("techniqueSignals: the signals the stage 1 validators require items for", () => {
  const kinds = (text: string) => techniqueSignals(text).map((signal) => signal.kind);

  it("raises a boundary signal with its evidence words, in Spanish and in English, without accents", () => {
    expect(kinds("La sesión expira después de 30 minutos de inactividad.")).toContain("boundary");
    expect(kinds("The amount must be at most 5000 per day.")).toContain("boundary");
    const evidence = techniqueSignals("The link expires after 24 hours.").find((signal) => signal.kind === "boundary")!.evidence;
    expect(evidence).toContain("24 hours");
  });

  it("raises a decision signal when conditions are joined or several rule words appear", () => {
    expect(kinds("Si el cliente es gold y el cupón es válido, se aplica el descuento.")).toContain("decision");
    expect(kinds("Gold members get a discount; coupons cannot be combined.")).toContain("decision");
    expect(kinds("The user signs in.")).not.toContain("decision");
  });

  it("asks more for a state signal than the router does for its module: two everyday words are not a state model", () => {
    const weak = "The balance is available after the transfer.";
    expect(detectSignals(weak).state.length).toBe(2);
    expect(route({ story: weak }).modules.map((module) => module.id)).toContain("state-transition");
    expect(kinds(weak)).not.toContain("state");
    // A word that is about states by definition, or three state words, is enough.
    expect(kinds("The account status changes when it is deactivated.")).toContain("state");
    expect(kinds("The seat is booked, then cancelled, and becomes available again.")).toContain("state");
  });

  it("is empty for a text without limits, rules or states", () => {
    expect(techniqueSignals("As a user I want to see my profile.")).toEqual([]);
    expect(techniqueSignals("")).toEqual([]);
  });

  it("agrees with the router on boundary and decision: where it raises one, the router chooses that module", () => {
    for (const text of ["The session expires after 30 minutes.", "Gold members get a discount; coupons cannot be combined.", "Si el cliente es gold y el cupón es válido, se aplica el descuento."]) {
      const signals = kinds(text);
      const chosen = route({ story: text }).modules.map((module) => module.id);
      if (signals.includes("boundary")) expect(chosen).toContain("boundary-value-analysis");
      if (signals.includes("decision")) expect(chosen).toContain("decision-table");
    }
  });
});
