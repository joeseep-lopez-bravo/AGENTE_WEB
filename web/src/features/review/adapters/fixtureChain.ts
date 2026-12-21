import {
  CONTRACT_VERSION,
  CompletedResponseSchema,
  deriveFromGherkin,
  type CompletedResponse,
  type ImproveCompleted,
  type ImproveRequest,
  type ReviewRequest,
  type StoryChange,
  type TestCase,
  type VerifyCompleted,
  type VerifyRequest,
} from "@contract";

/**
 * Developer-only derivations: they turn a scenario's `full`-style response into the response the
 * requested mode would get, and write a plausible improvement and verification for any request.
 * They exist so the fixture service honors `mode`; nothing here is a product rule.
 */

const FIXTURE_META = { model: "fixture-model", attempts: 1, latencyMs: 0 } as const;

const DEPENDENCY_ID = /^[QFA]-\d{3,}$/;

/** The `analysis` response: the same findings, questions, assumptions and gaps, and no test cases. */
export function deriveAnalysis(body: unknown): unknown {
  const parsed = CompletedResponseSchema.safeParse(body);
  // A body that is not a valid completed response (the invalid-contract scenario) is returned as it is.
  return parsed.success ? { ...parsed.data, mode: "analysis", testCases: [] } : body;
}

function plain(testCase: TestCase): TestCase {
  const { provisional: _provisional, dependsOn: _dependsOn, ...rest } = testCase;
  return rest;
}

/**
 * The `cases` response: the scenario's cases and gaps with no findings or questions. In a closed story no
 * case is provisional. Otherwise a case is provisional when it declares missing information or relies on an
 * assumption nobody confirmed, citing ids that exist in the request (CH-24).
 */
export function deriveCases(body: unknown, request: ReviewRequest): unknown {
  const parsed = CompletedResponseSchema.safeParse(body);
  const input = request.casesInput;
  if (!parsed.success || input === undefined) {
    return body;
  }
  const response: CompletedResponse = parsed.data;
  const decisions = new Map(input.assumptions.map((assumption) => [assumption.id, assumption.decision]));
  const existing = new Set([
    ...input.questions.map((item) => item.id),
    ...input.findings.map((item) => item.id),
    ...input.assumptions.map((item) => item.id),
  ]);
  const openId =
    input.questions.find((question) => question.state === "unanswered")?.id ??
    input.openItems.find((item) => DEPENDENCY_ID.test(item.sourceId) && existing.has(item.sourceId))?.sourceId;

  const testCases = response.testCases.map((original, index): TestCase => {
    const base = plain(original);
    if (input.closed) {
      return base;
    }
    const dependsOn = base.assumptionIds.filter((id) => existing.has(id) && decisions.get(id) !== "confirmed");
    const incomplete = base.missingInformation.length > 0 || base.expectedResult === null;
    // The first case also cites an open item, so a provisional run always shows the label.
    if (openId !== undefined && (incomplete || (index === 0 && dependsOn.length === 0))) {
      dependsOn.push(openId);
    }
    return dependsOn.length > 0 ? { ...base, provisional: true, dependsOn: [...new Set(dependsOn)] } : base;
  });

  const withGherkin = request.gherkin === true;
  return {
    ...response,
    mode: "cases",
    findings: [],
    questions: [],
    testCases: withGherkin ? gherkinDemo(testCases) : testCases,
    ...(withGherkin ? { meta: { ...response.meta, gherkin: true } } : {}),
  };
}

/**
 * The cases as Gherkin, for the demo (the box «Escribir los casos en Gherkin»): each case becomes Given / When / Then from
 * its own preconditions, steps and expected result, and the first one becomes a Scenario Outline over the users of the
 * SauceDemo examples, with one cell left empty to show «falta dato». Nothing here is a product rule.
 */
function gherkinDemo(testCases: readonly TestCase[]): TestCase[] {
  return testCases.map((testCase, index): TestCase => {
    const outline = index === 0;
    const gherkin = outline
      ? {
          given: ["la página de inicio de sesión está abierta"],
          when: ["el usuario inicia sesión con <usuario> y <clave>"],
          then: [testCase.expectedResult ?? "se muestra el resultado esperado"],
          examples: {
            columns: ["usuario", "clave"],
            rows: [["standard_user", "secret_sauce"], ["locked_out_user", "secret_sauce"], ["problem_user", ""]],
          },
        }
      : {
          given: testCase.preconditions.slice(0, 5),
          when: testCase.steps.slice(0, 12),
          then: [testCase.expectedResult ?? "se muestra el resultado esperado"],
        };
    const derived = deriveFromGherkin(gherkin);
    return { ...testCase, gherkin, preconditions: derived.preconditions, steps: derived.steps, expectedResult: derived.expectedResult, testData: outline ? derived.testData : testCase.testData };
  });
}

const WORDS = {
  es: { applies: "Aplica la respuesta a", rewordPrefix: "El sistema debe cumplir:", newProblem: "La propuesta no define el redondeo del importe." },
  en: { applies: "Applies the answer to", rewordPrefix: "The system must satisfy:", newProblem: "The proposal does not define how the amount is rounded." },
} as const;

/** An improvement that applies each answer and confirmed assumption, rewords the first criterion and lists what is still open. */
export function deriveImprovement(request: ImproveRequest): ImproveCompleted {
  const words = WORDS[request.original.language];
  let story = request.original.story;
  const changes: StoryChange[] = [];

  for (const question of request.questions) {
    if (question.state === "answered" && question.answer !== undefined) {
      const before = story;
      story = `${story} ${question.answer}`;
      changes.push({
        kind: "answer",
        sourceId: question.id,
        targetRef: "story",
        before,
        after: story,
        reason: `${words.applies} ${question.id}.`,
      });
    }
  }
  for (const assumption of request.assumptions) {
    if (assumption.decision === "confirmed") {
      const before = story;
      story = `${story} ${assumption.statement}`;
      changes.push({
        kind: "assumption",
        sourceId: assumption.id,
        targetRef: "story",
        before,
        after: story,
        reason: `${words.applies} ${assumption.id}.`,
      });
    }
  }

  const criteria = request.original.acceptanceCriteria.map((criterion) => ({ ...criterion }));
  const first = criteria[0];
  if (first !== undefined) {
    const before = first.text;
    first.text = `${words.rewordPrefix} ${before}`;
    changes.push({
      kind: "reword",
      targetRef: first.id,
      before,
      after: first.text,
      reason: request.original.language === "es" ? "Aclara la redacción." : "Clarifies the wording.",
    });
  }

  return {
    status: "completed",
    contractVersion: CONTRACT_VERSION,
    reviewStatus: "proposed",
    title: request.original.title,
    story,
    acceptanceCriteria: criteria,
    changes,
    openItems: [
      ...request.questions
        .filter((question) => question.state !== "answered")
        .map((question) => ({ sourceId: question.id, text: question.text })),
      ...request.assumptions
        .filter((assumption) => assumption.decision === "undecided")
        .map((assumption) => ({ sourceId: assumption.id, text: assumption.statement })),
    ],
    meta: FIXTURE_META,
  };
}

/** A verification: answered findings resolved, findings without a question partial, the rest still open. */
export function deriveVerification(request: VerifyRequest): VerifyCompleted {
  const quote = request.improved.story.trim().slice(0, 60).trim();
  const verdicts = request.findings.map(({ finding, questionState }) => {
    if (questionState === "answered") {
      return { findingId: finding.id, status: "resolved" as const, quote };
    }
    if (questionState === "none") {
      return { findingId: finding.id, status: "partially_resolved" as const, quote };
    }
    return { findingId: finding.id, status: "still_open" as const };
  });
  const anyResolved = verdicts.some((verdict) => verdict.status === "resolved");
  return {
    status: "completed",
    contractVersion: CONTRACT_VERSION,
    reviewStatus: "proposed",
    verdicts,
    newProblems: anyResolved
      ? [{ severity: "minor", explanation: WORDS[request.original.language].newProblem, quote }]
      : [],
    meta: FIXTURE_META,
  };
}
