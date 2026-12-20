import { describe, expect, it } from "vitest";
import { ReviewRequestSchema, ReviewResponseSchema, type CompletedResponse } from "@contract";
import { EXAMPLE_STORIES, RESPONSE_FIXTURES } from "./index";
import { SCENARIOS, getScenario } from "../features/review/adapters/scenarios";
import { INPUT_LIMITS, requestToDraft, validateDraft } from "../features/review/domain/input";
import { findQuote, locateQuote } from "../features/review/domain/quoteMatcher";
import { buildQuestionItems, findQuestionForFinding } from "../features/review/domain/questions";
import { buildTraceability } from "../features/review/domain/traceability";

const conforming = {
  completedRich: RESPONSE_FIXTURES.completedRich,
  completedEs: RESPONSE_FIXTURES.completedEs,
  completedUnknownExpected: RESPONSE_FIXTURES.completedUnknownExpected,
  completedMinorOnly: RESPONSE_FIXTURES.completedMinorOnly,
  completedMajorNoQuestion: RESPONSE_FIXTURES.completedMajorNoQuestion,
  notTestable: RESPONSE_FIXTURES.notTestable,
  blockedAuthorization: RESPONSE_FIXTURES.blockedAuthorization,
  failedRetryable: RESPONSE_FIXTURES.failedRetryable,
  failedPermanent: RESPONSE_FIXTURES.failedPermanent,
  completedSaucedemoBasic: RESPONSE_FIXTURES.completedSaucedemoBasic,
  completedSaucedemoAdvanced: RESPONSE_FIXTURES.completedSaucedemoAdvanced,
};

function parseCompleted(body: unknown): CompletedResponse {
  const parsed = ReviewResponseSchema.parse(body);
  if (parsed.status !== "completed") {
    throw new Error("Expected a completed response.");
  }
  return parsed;
}

describe("response fixtures against the contract (W-15, W-29)", () => {
  it.each(Object.entries(conforming))("%s conforms", (_name, body) => {
    expect(ReviewResponseSchema.safeParse(body).success).toBe(true);
  });

  it("the contract-violating fixture does not parse", () => {
    expect(ReviewResponseSchema.safeParse(RESPONSE_FIXTURES.invalidContract).success).toBe(false);
  });

  it("covers the required shapes", () => {
    expect(parseCompleted(RESPONSE_FIXTURES.completedRich).testCases.length).toBeGreaterThanOrEqual(10);

    const notTestable = parseCompleted(RESPONSE_FIXTURES.notTestable);
    expect(notTestable.assessment).toBe("not_testable");
    expect(notTestable.testCases).toEqual([]);

    expect(ReviewResponseSchema.parse(RESPONSE_FIXTURES.blockedAuthorization)).toMatchObject({
      status: "blocked",
      reason: "authorization_missing",
    });
    // The agent no longer emits credentials_detected (product decision: test data), but the contract keeps parsing it.
    expect(ReviewResponseSchema.parse({ status: "blocked", contractVersion: "0.5.0", reason: "credentials_detected", requiredValidation: ["x"] })).toMatchObject({
      reason: "credentials_detected",
    });
    expect(ReviewResponseSchema.parse(RESPONSE_FIXTURES.failedRetryable)).toMatchObject({
      status: "failed",
      error: { code: "timeout", retryable: true },
    });
    expect(ReviewResponseSchema.parse(RESPONSE_FIXTURES.failedPermanent)).toMatchObject({
      status: "failed",
      error: { code: "ica_bad_request", retryable: false },
    });
  });

  it("the Spanish review answers in Spanish", () => {
    const es = parseCompleted(RESPONSE_FIXTURES.completedEs);
    expect(es.findings.some((finding) => /[áéíóúñ¿]/.test(finding.explanation))).toBe(true);
  });

  it("every fixture is synthetic: no secret-like values", () => {
    const secretLike = [/sk-[A-Za-z0-9_-]{8,}/, /AKIA[0-9A-Z]{16}/, /-----BEGIN/, /bearer\s+\S{8,}/i, /(password|secret|api[_-]?key)\s*[:=]\s*\S+/i];
    for (const [name, body] of [...Object.entries(RESPONSE_FIXTURES)]) {
      const text = JSON.stringify(body);
      for (const pattern of secretLike) {
        expect(text, `${name} matches ${pattern}`).not.toMatch(pattern);
      }
    }
    for (const scenario of SCENARIOS) {
      expect(JSON.stringify(scenario.request)).not.toMatch(/sk-[A-Za-z0-9_-]{8,}/);
    }
  });
});

describe("completed-minor-only scenario (CH-35, CH-37)", () => {
  it("has only minor findings, no question and no assumption, and every quote is in the story", () => {
    const scenario = getScenario("completed-minor-only");
    const response = parseCompleted(scenario.behavior.kind === "respond" ? scenario.behavior.body : null);
    expect(response.findings.length).toBeGreaterThan(0);
    expect(response.findings.every((finding) => finding.severity === "minor")).toBe(true);
    expect(response.questions).toEqual([]);
    expect(response.assumptions).toEqual([]);
    expect(response.findings.every((finding) => finding.question === undefined)).toBe(true);
    for (const finding of response.findings) {
      expect(locateQuote(scenario.request, finding.sourceRef, finding.quote).match, finding.id).not.toBeNull();
    }
  });
});

describe("completed-major-no-question scenario (CH-44)", () => {
  it("has one major finding with no question, no listed question, and its quote is in the story", () => {
    const scenario = getScenario("completed-major-no-question");
    const response = parseCompleted(scenario.behavior.kind === "respond" ? scenario.behavior.body : null);
    expect(response.findings).toHaveLength(1);
    expect(response.findings[0]).toMatchObject({ severity: "major", category: "missing_rule", sourceRef: { kind: "story" } });
    expect(response.findings[0]?.question).toBeUndefined();
    expect(response.findings[0]?.explanation).toContain("coupon becomes available at checkout");
    expect(response.questions).toEqual([]);
    const items = buildQuestionItems(response);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ origin: "finding_without_question", findingId: "F-001" });
    for (const finding of response.findings) {
      expect(locateQuote(scenario.request, finding.sourceRef, finding.quote).match, finding.id).not.toBeNull();
    }
  });
});

describe("fixture quotes against their matching request", () => {
  it.each(["completed-rich", "completed-es", "not-testable"] as const)(
    "%s: every finding quote is found in its source",
    (id) => {
      const scenario = getScenario(id);
      const body = scenario.behavior.kind === "respond" ? scenario.behavior.body : null;
      const response = parseCompleted(body);
      for (const finding of response.findings) {
        const { match } = locateQuote(scenario.request, finding.sourceRef, finding.quote);
        expect(match, `${finding.id} in ${id}`).not.toBeNull();
      }
    },
  );

  it("completed-unknown-expected exercises tolerant matching, a missing quote and an uncovered criterion", () => {
    const scenario = getScenario("completed-unknown-expected");
    const response = parseCompleted(RESPONSE_FIXTURES.completedUnknownExpected);
    const found = Object.fromEntries(
      response.findings.map((finding) => {
        const { sourceText, match } = locateQuote(scenario.request, finding.sourceRef, finding.quote);
        return [finding.id, match === null || sourceText === null ? null : sourceText.slice(match.start, match.end)];
      }),
    );

    expect(found["F-001"]).toBe("El sistema debe responder rápido al iniciar sesión.");
    expect(found["F-002"]).toBe("Tras varios intentos fallidos\nla cuenta   se bloquea.");
    expect(found["F-003"]).toBe('La sesión expira después de "30 minutos" de inactividad.');
    expect(found["F-004"]).toBeNull();
    // The F-004 quote exists in no submitted text at all.
    expect(findQuote(scenario.request.story, response.findings[3]?.quote ?? "")).toBeNull();

    const unknown = response.testCases.filter((testCase) => testCase.expectedResult === null);
    expect(unknown).toHaveLength(1);
    expect(unknown[0]?.missingInformation.length).toBeGreaterThan(0);

    const trace = buildTraceability(scenario.request, response);
    const row = (key: string) => trace.rows.find((item) => item.key === key);
    expect(row("AC-1")).toMatchObject({ status: "uncovered", flagged: true });
    expect(row("AC-4")).toMatchObject({ status: "gap_declared", flagged: true });
    expect(row("AC-2")).toMatchObject({ status: "covered", flagged: false });
    expect(row("AC-3")).toMatchObject({ status: "covered", flagged: false });
  });
});

describe("example stories (W-04, W-02): the SauceDemo set", () => {
  const LEVEL = /^(Básico|Intermedio|Avanzado) - /;
  const SITE = "https://www.saucedemo.com/";
  const levelOf = (label: string) => ["Básico", "Intermedio", "Avanzado"].indexOf(LEVEL.exec(label)?.[1] ?? "");

  it("offers the six SauceDemo examples, from basic to advanced", () => {
    expect(EXAMPLE_STORIES.map((story) => story.id)).toEqual([
      "saucedemo-login-exitoso",
      "saucedemo-errores-login",
      "saucedemo-logout-acceso",
      "saucedemo-catalogo-carrito",
      "saucedemo-checkout-datos",
      "saucedemo-compra-completa",
    ]);
    const levels = EXAMPLE_STORIES.map((story) => levelOf(story.label));
    expect(levels.every((level) => level >= 0)).toBe(true);
    expect(levels).toEqual([...levels].sort((left, right) => left - right));
    expect(levels[0]).toBe(0);
    expect(levels.at(-1)).toBe(2);
  });

  it("has no duplicate ids or labels, and every label starts with its level", () => {
    const ids = EXAMPLE_STORIES.map((story) => story.id);
    const labels = EXAMPLE_STORIES.map((story) => story.label);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(labels).size).toBe(labels.length);
    for (const story of EXAMPLE_STORIES) {
      expect(story.label, story.id).toMatch(LEVEL);
      expect(story.id, story.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }
  });

  it.each(EXAMPLE_STORIES.map((story) => [story.id, story.request] as const))(
    "%s is Spanish, names the site, the test user and the shared password, and has consecutive criteria",
    (_id, request) => {
      expect(request.language).toBe("es");
      expect(request.context ?? "").toContain(SITE);
      expect(request.context ?? "").toContain("standard_user");
      expect(request.context ?? "").toContain("secret_sauce");
      expect(request.acceptanceCriteria.map((criterion) => criterion.id)).toEqual(request.acceptanceCriteria.map((_, index) => `AC-${index + 1}`));
      expect(request.acceptanceCriteria.length).toBeGreaterThanOrEqual(5);
      const texts = request.acceptanceCriteria.map((criterion) => criterion.text);
      expect(new Set(texts).size).toBe(texts.length);
    },
  );

  it("quotes the exact messages that were observed on the live site", () => {
    const text = (id: string) => JSON.stringify(EXAMPLE_STORIES.find((story) => story.id === id)?.request);
    for (const message of [
      "Epic sadface: Username is required",
      "Epic sadface: Password is required",
      "Epic sadface: Username and password do not match any user in this service",
      "Epic sadface: Sorry, this user has been locked out.",
    ]) {
      expect(text("saucedemo-errores-login")).toContain(message);
    }
    for (const message of ["Error: First Name is required", "Error: Last Name is required", "Error: Postal Code is required"]) {
      expect(text("saucedemo-checkout-datos")).toContain(message);
    }
    for (const path of ["/inventory.html", "/cart.html", "/checkout-step-one.html"]) {
      expect(text("saucedemo-logout-acceso")).toContain(`You can only access '${path}' when you are logged in.`);
    }
    for (const phrase of ["Thank you for your order!", "Checkout: Complete!", "Back Home", "Item total: $53.97", "Tax: $4.32", "Total: $58.29"]) {
      expect(text("saucedemo-compra-completa")).toContain(phrase);
    }
  });

  it.each(EXAMPLE_STORIES.map((story) => [story.id, story.request] as const))(
    "%s passes the request schema as synthetic data and fits the limits",
    (_id, request) => {
      const parsed = ReviewRequestSchema.safeParse(request);
      expect(parsed.success).toBe(true);
      expect(request.dataAuthorization).toEqual({ classification: "synthetic" });
      expect(validateDraft(requestToDraft(request))).toEqual([]);
      expect(request.acceptanceCriteria.length).toBeLessThanOrEqual(INPUT_LIMITS.maxCriteria);
    },
  );

  it("every scenario request is a valid synthetic request", () => {
    for (const scenario of SCENARIOS) {
      expect(ReviewRequestSchema.safeParse(scenario.request).success, scenario.id).toBe(true);
      expect(scenario.request.dataAuthorization.classification).toBe("synthetic");
    }
  });
});

describe("SauceDemo simulated scenarios (basic and advanced)", () => {
  it.each([
    ["completed-saucedemo-basic", "saucedemo-login-exitoso", 4],
    ["completed-saucedemo-advanced", "saucedemo-compra-completa", 10],
  ] as const)("%s answers the picker example %s: quotes are in the story and every criterion has a case", (scenarioId, exampleId, caseCount) => {
    const scenario = getScenario(scenarioId);
    const example = EXAMPLE_STORIES.find((story) => story.id === exampleId);
    expect(scenario.request).toBe(example?.request);
    const response = parseCompleted(scenario.behavior.kind === "respond" ? scenario.behavior.body : null);
    expect(response.testCases).toHaveLength(caseCount);
    for (const finding of response.findings) {
      expect(locateQuote(scenario.request, finding.sourceRef, finding.quote).match, finding.id).not.toBeNull();
    }
    const covered = new Set(response.testCases.flatMap((testCase) => testCase.sourceRefs.map((ref) => (ref.kind === "acceptance_criterion" ? ref.id : ref.kind))));
    for (const criterion of scenario.request.acceptanceCriteria) {
      expect(covered.has(criterion.id), criterion.id).toBe(true);
    }
  });
});

describe("question list of the recorded responses (W-11, CH-44)", () => {
  const cases = [
    ["completed-rich", RESPONSE_FIXTURES.completedRich, 8],
    ["completed-es", RESPONSE_FIXTURES.completedEs, 7],
    ["completed-unknown-expected", RESPONSE_FIXTURES.completedUnknownExpected, 5],
    ["not-testable", RESPONSE_FIXTURES.notTestable, 2],
  ] as const;

  it.each(cases)("%s: every finding question, listed question and blocker or major problem without a question shows once, with unique ids", (_name, body, expected) => {
    const response = parseCompleted(body);
    const items = buildQuestionItems(response);
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
    expect(items).toHaveLength(expected);
    for (const finding of response.findings) {
      const item = findQuestionForFinding(items, finding.id);
      if (finding.question !== undefined) {
        expect(item, finding.id).toBeDefined();
        expect(item?.text).toBe(finding.question);
      } else if (finding.severity !== "minor") {
        expect(item?.origin, finding.id).toBe("finding_without_question");
        expect(item?.text).toBe(finding.explanation.trim());
      } else {
        expect(item, finding.id).toBeUndefined();
      }
    }
    for (const listed of response.questions) {
      expect(items.some((item) => item.id === listed.id)).toBe(true);
    }
  });
});
