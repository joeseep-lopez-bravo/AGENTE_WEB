import { z } from "zod";
import {
  AcceptanceCriterionSchema,
  BlockedResponseSchema,
  CONTRACT_VERSION,
  FailedResponseSchema,
  FindingShapeSchema,
  AssumptionDecisionSchema,
  QuestionAnswerSchema,
  OpenItemSchema,
  ResponseMetaSchema,
  ReviewRequestSchema,
} from "./schemas.js";

const text = z.string().trim().min(1);

const uniqueIds = (ids: readonly string[]) => new Set(ids).size === ids.length;

/** A story as the chain passes it around: the three parts the improvement can change. */
export const ImprovedStorySchema = z
  .strictObject({
    title: text,
    story: text,
    acceptanceCriteria: z.array(AcceptanceCriterionSchema),
  })
  .superRefine((improved, ctx) => {
    if (!uniqueIds(improved.acceptanceCriteria.map((criterion) => criterion.id))) {
      ctx.addIssue({ code: "custom", path: ["acceptanceCriteria"], message: "Acceptance criterion ids must be unique." });
    }
  });

/** The step 1 output plus the human decisions of step 2 (CH-01). */
export const ImproveRequestSchema = z
  .strictObject({
    original: ReviewRequestSchema,
    findings: z.array(FindingShapeSchema).default([]),
    questions: z.array(QuestionAnswerSchema).default([]),
    assumptions: z.array(AssumptionDecisionSchema).default([]),
  })
  .superRefine((request, ctx) => {
    const collections = {
      findings: request.findings.map((item) => item.id),
      questions: request.questions.map((item) => item.id),
      assumptions: request.assumptions.map((item) => item.id),
    };
    for (const [name, ids] of Object.entries(collections)) {
      if (!uniqueIds(ids)) ctx.addIssue({ code: "custom", path: [name], message: `${name} ids must be unique.` });
    }
  });

const changeBase = {
  /** "title", "story" or the id of an original acceptance criterion. */
  targetRef: z.string().min(1),
  before: text,
  after: text,
  reason: text,
};

/** `answer` and `assumption` must cite what they apply; a `reword` has no source (CH-02). */
export const StoryChangeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("answer"), sourceId: z.string().regex(/^Q-\d{3,}$/), ...changeBase }),
  z.strictObject({ kind: z.literal("assumption"), sourceId: z.string().regex(/^A-\d{3,}$/), ...changeBase }),
  z.strictObject({ kind: z.literal("reword"), ...changeBase }),
]);

export const ImproveCompletedSchema = z
  .strictObject({
    status: z.literal("completed"),
    contractVersion: z.literal(CONTRACT_VERSION),
    reviewStatus: z.literal("proposed"),
    title: text,
    story: text,
    acceptanceCriteria: z.array(AcceptanceCriterionSchema),
    changes: z.array(StoryChangeSchema),
    openItems: z.array(OpenItemSchema),
    meta: ResponseMetaSchema,
  })
  .superRefine((response, ctx) => {
    if (!uniqueIds(response.acceptanceCriteria.map((criterion) => criterion.id))) {
      ctx.addIssue({ code: "custom", path: ["acceptanceCriteria"], message: "Acceptance criterion ids must be unique." });
    }
  });

export const ImproveResponseSchema = z.union([ImproveCompletedSchema, FailedResponseSchema, BlockedResponseSchema]);

export const FINDING_QUESTION_STATES = ["answered", "not_applicable", "unanswered", "none"] as const;
export const VERDICT_STATUSES = ["resolved", "partially_resolved", "still_open"] as const;

/** A finding plus what happened to its question: `none` when the finding carries no question. */
export const VerifyFindingSchema = z.strictObject({
  finding: FindingShapeSchema,
  questionState: z.enum(FINDING_QUESTION_STATES),
});

export const VerifyRequestSchema = z
  .strictObject({
    original: ReviewRequestSchema,
    findings: z.array(VerifyFindingSchema).default([]),
    improved: ImprovedStorySchema,
  })
  .superRefine((request, ctx) => {
    if (!uniqueIds(request.findings.map((item) => item.finding.id))) {
      ctx.addIssue({ code: "custom", path: ["findings"], message: "findings ids must be unique." });
    }
  });

export const VerdictSchema = z
  .strictObject({
    findingId: z.string().regex(/^F-\d{3,}$/),
    status: z.enum(VERDICT_STATUSES),
    /** Verbatim from the improved story. Only a `still_open` verdict may omit it. */
    quote: text.optional(),
  })
  .superRefine((verdict, ctx) => {
    if (verdict.status !== "still_open" && verdict.quote === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["quote"],
        message: `A ${verdict.status} verdict must quote the improved story.`,
      });
    }
  });

export const NewProblemSchema = z.strictObject({
  severity: z.enum(["blocker", "major", "minor"]),
  explanation: text,
  quote: text,
});

export const VerifyCompletedSchema = z.strictObject({
  status: z.literal("completed"),
  contractVersion: z.literal(CONTRACT_VERSION),
  reviewStatus: z.literal("proposed"),
  verdicts: z.array(VerdictSchema),
  newProblems: z.array(NewProblemSchema),
  meta: ResponseMetaSchema,
});

export const VerifyResponseSchema = z.union([VerifyCompletedSchema, FailedResponseSchema, BlockedResponseSchema]);

export type ImprovedStory = z.infer<typeof ImprovedStorySchema>;
export type ImproveRequest = z.infer<typeof ImproveRequestSchema>;
export type StoryChange = z.infer<typeof StoryChangeSchema>;
export type ImproveCompleted = z.infer<typeof ImproveCompletedSchema>;
export type ImproveResponse = z.infer<typeof ImproveResponseSchema>;
export type VerifyFinding = z.infer<typeof VerifyFindingSchema>;
export type VerifyRequest = z.infer<typeof VerifyRequestSchema>;
export type Verdict = z.infer<typeof VerdictSchema>;
export type NewProblem = z.infer<typeof NewProblemSchema>;
export type VerifyCompleted = z.infer<typeof VerifyCompletedSchema>;
export type VerifyResponse = z.infer<typeof VerifyResponseSchema>;
