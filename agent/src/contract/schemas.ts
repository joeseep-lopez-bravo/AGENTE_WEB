import { z } from "zod";
import { GherkinCaseSchema } from "./gherkin.js";
import { MAX_ASKED_QUESTIONS, MAX_ASKED_QUESTION_LENGTH, MAX_ROUND } from "./rounds.js";

export const CONTRACT_VERSION = "0.6.0" as const;
/**
 * Responses written under earlier versions (stored results, fixtures, exported files) stay readable: v0.3.0 only
 * added optional fields, v0.4.0 added the execution operations, v0.5.0 replaces them with the adaptive loop
 * (`decideNextAction`) and its run shapes, and v0.6.0 adds the two-stage case design (coverage items, `coverageItemId`
 * and `riskLevel` on a case, and the knowledge and coverage summary in `meta`), all optional. The review, improve and
 * verify shapes did not change. The Gherkin cases (`gherkin` on a request, a test case and the meta) are one more optional
 * field of the same kind: additive, so the version stays 0.6.0 and no pinned export changes.
 */
export const SUPPORTED_CONTRACT_VERSIONS = ["0.2.0", "0.3.0", "0.4.0", "0.5.0", CONTRACT_VERSION] as const;
const ContractVersionSchema = z.enum(SUPPORTED_CONTRACT_VERSIONS);

export const REVIEW_MODES = ["full", "analysis", "cases"] as const;

const text = z.string().trim().min(1);

/**
 * Models of the phase 2 evaluation (docs/features/qa-agent/phase2-evaluation.md). Only these were scored
 * with the quality set; any other model a deployment offers is "not validated".
 */
export const VALIDATED_MODELS = ["gpt-6.1-terra", "claude-sonnet-5-5"] as const;

export const MODEL_ID_MAX_LENGTH = 100;
/** Letters, digits and `._:/-`: enough for every ICA model id, and nothing that can carry markup or whitespace. */
export const MODEL_ID_PATTERN = /^[A-Za-z0-9._:/-]+$/;

export const ModelIdSchema = z.string().trim().min(1).max(MODEL_ID_MAX_LENGTH).regex(MODEL_ID_PATTERN);

/** The same rule the request applies to `model`, for callers that read model ids from configuration. */
export function isValidModelId(model: string): boolean {
  return ModelIdSchema.safeParse(model).success;
}

export const SourceRefSchema = z.strictObject({
  kind: z.enum(["story", "acceptance_criterion", "context"]),
  id: z.string().min(1).optional(),
});

export const AcceptanceCriterionSchema = z.strictObject({
  id: z.string().min(1),
  text,
});

export const DataAuthorizationSchema = z.discriminatedUnion("classification", [
  z.strictObject({ classification: z.literal("synthetic") }),
  z.strictObject({
    classification: z.literal("authorized"),
    authorizationRef: text,
  }),
]);

/**
 * A finding without the ambiguity rule. In `analysis` mode an ambiguity finding may carry no question (CH-31,
 * CH-33), so everything that carries findings from an analysis uses this shape. `FindingSchema` adds the rule.
 */
export const FindingShapeSchema = z.strictObject({
  id: z.string().regex(/^F-\d{3,}$/),
  severity: z.enum(["blocker", "major", "minor"]),
  category: z.enum(["ambiguity", "incomplete", "inconsistency", "untestable", "missing_rule"]),
  sourceRef: SourceRefSchema,
  quote: text,
  explanation: text,
  question: text.optional(),
});

const AMBIGUITY_NEEDS_QUESTION = "An ambiguity finding must include a question for the responsible person.";

/** The `full` rule: an ambiguity finding must carry a question. */
export const FindingSchema = FindingShapeSchema.superRefine((finding, ctx) => {
  if (finding.category === "ambiguity" && finding.question === undefined) {
    ctx.addIssue({ code: "custom", path: ["question"], message: AMBIGUITY_NEEDS_QUESTION });
  }
});

export const QuestionSchema = z.strictObject({
  id: z.string().regex(/^Q-\d{3,}$/),
  text,
  sourceRef: SourceRefSchema,
});

export const AssumptionSchema = z.strictObject({
  id: z.string().regex(/^A-\d{3,}$/),
  statement: text,
  sourceRef: SourceRefSchema,
});

export const QUESTION_STATES = ["answered", "not_applicable", "unanswered"] as const;
export const ASSUMPTION_DECISIONS = ["confirmed", "incorrect", "undecided"] as const;

/** A question as the human left it: answered, marked "No aplica", or still unanswered. */
export const QuestionAnswerSchema = z
  .strictObject({
    id: z.string().regex(/^Q-\d{3,}$/),
    text,
    state: z.enum(QUESTION_STATES),
    answer: text.optional(),
    comment: text.optional(),
  })
  .superRefine((question, ctx) => {
    if (question.state === "answered" && question.answer === undefined) {
      ctx.addIssue({ code: "custom", path: ["answer"], message: "An answered question must carry the answer text." });
    }
    if (question.state !== "answered" && question.answer !== undefined) {
      ctx.addIssue({ code: "custom", path: ["answer"], message: "Only an answered question can carry an answer." });
    }
  });

/** An assumption plus the human decision about it. */
export const AssumptionDecisionSchema = z.strictObject({
  id: z.string().regex(/^A-\d{3,}$/),
  statement: text,
  sourceRef: SourceRefSchema,
  decision: z.enum(ASSUMPTION_DECISIONS),
  comment: text.optional(),
});

/** Something the story still leaves undecided, traced to the question or assumption it comes from. */
export const OpenItemSchema = z.strictObject({
  sourceId: z.string().min(1),
  text,
});

/** What the `cases` mode needs besides the story itself (CH-21). */
export const CasesInputSchema = z
  .strictObject({
    closed: z.boolean(),
    questions: z.array(QuestionAnswerSchema).default([]),
    findings: z.array(FindingShapeSchema).default([]),
    assumptions: z.array(AssumptionDecisionSchema).default([]),
    openItems: z.array(OpenItemSchema).default([]),
  })
  .superRefine((input, ctx) => {
    const collections = {
      questions: input.questions.map((item) => item.id),
      findings: input.findings.map((item) => item.id),
      assumptions: input.assumptions.map((item) => item.id),
    };
    for (const [name, ids] of Object.entries(collections)) {
      if (new Set(ids).size !== ids.length) {
        ctx.addIssue({ code: "custom", path: [name], message: `${name} ids must be unique.` });
      }
    }
  });

export const ReviewRequestSchema = z
  .strictObject({
    title: text,
    story: text,
    acceptanceCriteria: z.array(AcceptanceCriterionSchema).default([]),
    context: z.string().optional(),
    language: z.enum(["es", "en"]).default("en"),
    dataAuthorization: DataAuthorizationSchema,
    /** Absent means `full`: today's behavior. */
    mode: z.enum(REVIEW_MODES).optional(),
    casesInput: CasesInputSchema.optional(),
    /** Review round, from 1 (CH-30). Only the `analysis` mode uses it; the other modes accept and ignore it. */
    round: z.number().int().min(1).max(MAX_ROUND).optional(),
    /** Every question already asked in earlier rounds (CH-30, CH-34). Only the `analysis` mode uses it. */
    askedQuestions: z.array(z.string().trim().min(1).max(MAX_ASKED_QUESTION_LENGTH)).max(MAX_ASKED_QUESTIONS).optional(),
    /** ICA model for this request in every mode. Absent means the configured model. The gate applies to it. */
    model: ModelIdSchema.optional(),
    /**
     * Write the test cases in Gherkin (G-01). Only the `cases` mode of the two-stage pipeline uses it; absent or false is
     * exactly today's behavior (the same prompts, tokens and output). The single-call pipeline ignores it.
     */
    gherkin: z.boolean().optional(),
  })
  .superRefine((request, ctx) => {
    const ids = request.acceptanceCriteria.map((criterion) => criterion.id);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({
        code: "custom",
        path: ["acceptanceCriteria"],
        message: "Acceptance criterion ids must be unique.",
      });
    }
    if (request.mode === "cases" && request.casesInput === undefined) {
      ctx.addIssue({ code: "custom", path: ["casesInput"], message: "The cases mode requires casesInput." });
    }
    if (request.mode !== "cases" && request.casesInput !== undefined) {
      ctx.addIssue({ code: "custom", path: ["casesInput"], message: "casesInput is only valid in the cases mode." });
    }
    if (request.mode !== "cases" && request.gherkin !== undefined) {
      ctx.addIssue({ code: "custom", path: ["gherkin"], message: "gherkin is only valid in the cases mode." });
    }
  });

export const TEST_TECHNIQUES = [
  "equivalence_partitioning",
  "boundary_value_analysis",
  "decision_table",
  "state_transition",
  "acceptance_criteria_based",
  "error_guessing",
  "checklist_based",
  "exploratory",
] as const;

export const TEST_RISK_LEVELS = ["high", "medium", "low"] as const;

export const TestCaseSchema = z
  .strictObject({
    id: z.string().regex(/^TC-\d{3,}$/),
    title: text,
    sourceRefs: z.array(SourceRefSchema).min(1),
    technique: z.enum(TEST_TECHNIQUES),
    techniqueRationale: text,
    type: z.enum(["positive", "negative", "boundary"]),
    priority: z.enum(["high", "medium", "low"]),
    preconditions: z.array(text),
    testData: z.array(text),
    steps: z.array(text).min(1),
    expectedResult: text.nullable(),
    missingInformation: z.array(text),
    assumptionIds: z.array(z.string()),
    reviewStatus: z.literal("proposed"),
    /** Only the `cases` mode sets these (CH-24). */
    provisional: z.boolean().optional(),
    dependsOn: z.array(z.string().regex(/^[QFA]-\d{3,}$/)).optional(),
    /** The coverage item this case covers (K-06, v0.6.0). The two-stage design writes exactly one case per item. */
    coverageItemId: z.string().regex(/^CI-\d{3,}$/).optional(),
    /** The risk of the coverage item the case comes from (v0.6.0). */
    riskLevel: z.enum(TEST_RISK_LEVELS).optional(),
    /**
     * The case written in Gherkin (qa-agent-gherkin). It is the source of truth: `preconditions`, `steps`, `expectedResult`
     * and `testData` are derived from it (`deriveFromGherkin`). Absent on a case that was not written in Gherkin.
     */
    gherkin: GherkinCaseSchema.optional(),
  })
  .superRefine((testCase, ctx) => {
    const hasDependencies = (testCase.dependsOn?.length ?? 0) > 0;
    if (testCase.provisional === true && !hasDependencies) {
      ctx.addIssue({
        code: "custom",
        path: ["dependsOn"],
        message: "A provisional case must cite, in dependsOn, the question, finding or assumption ids it depends on.",
      });
    }
    if (hasDependencies && testCase.provisional !== true) {
      ctx.addIssue({
        code: "custom",
        path: ["dependsOn"],
        message: "Only a provisional case can have dependsOn.",
      });
    }
    if (testCase.expectedResult === null && testCase.missingInformation.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["missingInformation"],
        message: "An unknown expected result must be explained in missingInformation.",
      });
    }
  });

export const CoverageGapSchema = z.strictObject({
  sourceRef: SourceRefSchema,
  reason: text,
});

export const COVERAGE_ITEM_KINDS = [
  "main_flow",
  "acceptance",
  "partition",
  "boundary",
  "decision_rule",
  "transition",
  "negative",
] as const;

/**
 * Something a test must cover (K-05): the result of the test analysis, before any case is written. `group` is optional
 * and only meaningful for `boundary` items: the items of one limit share the same `group` text (for example
 * "age >= 18"), and each group must have at least two items, the two sides of the boundary.
 */
export const CoverageItemSchema = z.strictObject({
  id: z.string().regex(/^CI-\d{3,}$/),
  sourceRefs: z.array(SourceRefSchema).min(1),
  technique: z.enum(TEST_TECHNIQUES),
  kind: z.enum(COVERAGE_ITEM_KINDS),
  description: text,
  risk: z.enum(TEST_RISK_LEVELS),
  group: text.max(80).optional(),
});

/** What the two-stage design records in `meta` (v0.6.0): which knowledge it used and how complete the coverage is. */
export const CoverageSummarySchema = z.strictObject({
  items: z.number().int().min(0),
  covered: z.number().int().min(0),
  mainFlowCovered: z.boolean(),
  /** `partial` when a validator still failed after its one targeted repair: the response says which checks. */
  status: z.enum(["complete", "partial"]),
  failedChecks: z.array(text).optional(),
  /**
   * Items the analysis proposed and the program removed as redundant (v0.6.0, additive): one line each, `code: description`.
   * Never silent: what is not here was kept.
   */
  pruned: z.array(text).optional(),
});

export const ERROR_CODES = [
  "input_invalid",
  "ica_auth_failed",
  "ica_unavailable",
  "ica_bad_request",
  "timeout",
  "invalid_model_output",
  "internal_error",
] as const;

export const ResponseMetaSchema = z.strictObject({
  model: text,
  attempts: z.number().int().min(1),
  /**
   * Extra calls the operation made only because a reply had to be fixed: the one repair of a reply that did not meet the
   * contract, and each targeted repair of the two-stage design (v0.6.0, additive). It is NOT the number of calls: the two
   * stages of the design are `attempts: 2` with `repairs: 0`. Absent on responses that do not count it.
   */
  repairs: z.number().int().min(0).optional(),
  /**
   * HTTP calls ICA's security scan refused and the client repeated once (v0.6.0, additive). They are not attempts and not
   * repairs: nothing was generated, so they cost no tokens. Absent when there were none.
   */
  retries: z.number().int().min(1).optional(),
  /** Wall-clock time of the whole operation, repair attempts included. */
  latencyMs: z.number().int().nonnegative().optional(),
  usage: z
    .strictObject({
      promptTokens: z.number().int().nonnegative(),
      completionTokens: z.number().int().nonnegative(),
      totalTokens: z.number().int().nonnegative(),
    })
    .optional(),
  /** The version of the knowledge pack the call used (K-10). Absent when no knowledge was placed in the prompt. */
  knowledgeVersion: text.optional(),
  /** The ids of the knowledge modules that were placed in the prompt, in order. */
  knowledgeModules: z.array(text).optional(),
  /** The coverage items of the test analysis, in canonical order. */
  coverageItems: z.array(CoverageItemSchema).optional(),
  coverage: CoverageSummarySchema.optional(),
  /** `true` when the cases were written in Gherkin (G-01). Absent otherwise: a response that was not asked for it is unchanged. */
  gherkin: z.boolean().optional(),
  /** How the call was sampled. `temperatureRejected` means ICA refused the parameter and the call ran without it. */
  sampling: z
    .strictObject({
      temperature: z.number().min(0).max(2).optional(),
      temperatureRejected: z.boolean().optional(),
    })
    .optional(),
});

export const CompletedResponseSchema = z
  .strictObject({
    status: z.literal("completed"),
    contractVersion: ContractVersionSchema,
    reviewStatus: z.literal("proposed"),
    /** Present only for `analysis` and `cases`; a `full` review carries no mode, as before. */
    mode: z.enum(["analysis", "cases"]).optional(),
    assessment: z.enum(["ready", "needs_changes", "not_testable"]),
    findings: z.array(FindingShapeSchema),
    questions: z.array(QuestionSchema),
    assumptions: z.array(AssumptionSchema),
    testCases: z.array(TestCaseSchema),
    coverageGaps: z.array(CoverageGapSchema),
    meta: ResponseMetaSchema,
  })
  .superRefine((response, ctx) => {
    // An analysis may leave an ambiguity without a question (CH-31, CH-33); the other modes may not.
    if (response.mode !== "analysis") {
      response.findings.forEach((finding, index) => {
        if (finding.category === "ambiguity" && finding.question === undefined) {
          ctx.addIssue({ code: "custom", path: ["findings", index, "question"], message: AMBIGUITY_NEEDS_QUESTION });
        }
      });
    }
    if (response.mode === "analysis" && response.testCases.length > 0) {
      ctx.addIssue({ code: "custom", path: ["testCases"], message: "An analysis never carries test cases." });
    }
    const collections = {
      findings: response.findings.map((item) => item.id),
      questions: response.questions.map((item) => item.id),
      assumptions: response.assumptions.map((item) => item.id),
      testCases: response.testCases.map((item) => item.id),
    };
    for (const [name, ids] of Object.entries(collections)) {
      if (new Set(ids).size !== ids.length) {
        ctx.addIssue({ code: "custom", path: [name], message: `${name} ids must be unique.` });
      }
    }
    const assumptionIds = new Set(collections.assumptions);
    response.testCases.forEach((testCase, index) => {
      for (const assumptionId of testCase.assumptionIds) {
        if (!assumptionIds.has(assumptionId)) {
          ctx.addIssue({
            code: "custom",
            path: ["testCases", index, "assumptionIds"],
            message: `Unknown assumption id ${assumptionId}.`,
          });
        }
      }
    });
  });

export const FailedResponseSchema = z.strictObject({
  status: z.literal("failed"),
  contractVersion: ContractVersionSchema,
  error: z.strictObject({
    code: z.enum(ERROR_CODES),
    message: text,
    retryable: z.boolean(),
  }),
});

export const BlockedResponseSchema = z.strictObject({
  status: z.literal("blocked"),
  contractVersion: ContractVersionSchema,
  /**
   * `credentials_detected` is NEVER emitted any more (product decision: test data, so passwords, keys and tokens are
   * allowed everywhere). The value stays in the enum so that a response or a saved file from an older version still parses.
   */
  reason: z.enum(["authorization_missing", "credentials_detected", "model_not_permitted"]),
  requiredValidation: z.array(text).min(1),
});

export const ReviewResponseSchema = z.union([
  CompletedResponseSchema,
  FailedResponseSchema,
  BlockedResponseSchema,
]);

export type DataAuthorization = z.infer<typeof DataAuthorizationSchema>;
export type SourceRef = z.infer<typeof SourceRefSchema>;
export type ReviewRequest = z.infer<typeof ReviewRequestSchema>;
export type Finding = z.infer<typeof FindingSchema>;
export type Question = z.infer<typeof QuestionSchema>;
export type Assumption = z.infer<typeof AssumptionSchema>;
export type TestCase = z.infer<typeof TestCaseSchema>;
export type TestTechnique = (typeof TEST_TECHNIQUES)[number];
export type ReviewResponse = z.infer<typeof ReviewResponseSchema>;
export type ErrorCode = (typeof ERROR_CODES)[number];
export type CompletedResponse = z.infer<typeof CompletedResponseSchema>;
export type FailedResponse = z.infer<typeof FailedResponseSchema>;
export type BlockedResponse = z.infer<typeof BlockedResponseSchema>;
export type ResponseMeta = z.infer<typeof ResponseMetaSchema>;
export type ReviewMode = (typeof REVIEW_MODES)[number];
export type QuestionAnswer = z.infer<typeof QuestionAnswerSchema>;
export type AssumptionDecision = z.infer<typeof AssumptionDecisionSchema>;
export type OpenItem = z.infer<typeof OpenItemSchema>;
export type CasesInput = z.infer<typeof CasesInputSchema>;
export type CoverageItem = z.infer<typeof CoverageItemSchema>;
export type CoverageGap = z.infer<typeof CoverageGapSchema>;
export type CoverageItemKind = (typeof COVERAGE_ITEM_KINDS)[number];
export type CoverageSummary = z.infer<typeof CoverageSummarySchema>;
