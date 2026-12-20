import { z } from "zod";
import {
  AssumptionSchema,
  BlockedResponseSchema,
  CONTRACT_VERSION,
  CoverageGapSchema,
  CoverageItemSchema,
  FailedResponseSchema,
  ResponseMetaSchema,
} from "./schemas.js";

/**
 * Stage 1 of the two-stage case design (K-05, v0.6.0): the test analysis. Its input is the `cases` request (the story,
 * its criteria, the human answers and the closure state), so it has no request schema of its own. Its output is the
 * list of things the tests must cover, the criteria that cannot be tested as written, and the assumptions it needs.
 */
export const AnalyzeTestConditionsCompletedSchema = z
  .strictObject({
    status: z.literal("completed"),
    contractVersion: z.literal(CONTRACT_VERSION),
    reviewStatus: z.literal("proposed"),
    coverageItems: z.array(CoverageItemSchema),
    coverageGaps: z.array(CoverageGapSchema),
    assumptions: z.array(AssumptionSchema),
    meta: ResponseMetaSchema,
  })
  .superRefine((response, ctx) => {
    const ids = response.coverageItems.map((item) => item.id);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: "custom", path: ["coverageItems"], message: "Coverage item ids must be unique." });
    }
  });

export const AnalyzeTestConditionsResponseSchema = z.union([
  AnalyzeTestConditionsCompletedSchema,
  FailedResponseSchema,
  BlockedResponseSchema,
]);

export type AnalyzeTestConditionsCompleted = z.infer<typeof AnalyzeTestConditionsCompletedSchema>;
export type AnalyzeTestConditionsResponse = z.infer<typeof AnalyzeTestConditionsResponseSchema>;
