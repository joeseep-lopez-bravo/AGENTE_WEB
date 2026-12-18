import { z } from "zod";
import { SourceRefSchema, TEST_TECHNIQUES } from "../contract/index.js";

const FindingCategory = z.enum(["ambiguity", "incomplete", "inconsistency", "untestable", "missing_rule"]);

export const PlantedDefectSchema = z.strictObject({
  id: z.string().min(1),
  description: z.string().min(1),
  /** A finding on any of these sources counts as detecting the defect. */
  refs: z.array(SourceRefSchema).min(1),
  /** Finding categories accepted as a correct diagnosis. */
  categories: z.array(FindingCategory).min(1),
});

export const GoldenKeySchema = z
  .strictObject({
    example: z.string().min(1),
    expectedStatus: z.enum(["completed", "blocked"]).default("completed"),
    expectedBlockedReason: z
      .enum(["authorization_missing", "credentials_detected", "model_not_permitted"])
      .optional(),
    expectedAssessments: z.array(z.enum(["ready", "needs_changes", "not_testable"])).default([]),
    plantedDefects: z.array(PlantedDefectSchema).default([]),
    expectedTechniques: z.array(z.enum(TEST_TECHNIQUES)).default([]),
    /** Criteria that must have at least one test case. */
    mustCoverCriteria: z.array(z.string()).default([]),
    /** Criteria that must be reported as coverage gaps and have no test case. */
    expectedGaps: z.array(z.string()).default([]),
    minBlockers: z.number().int().min(0).default(0),
    maxBlockers: z.number().int().min(0).optional(),
    maxTestCases: z.number().int().min(0).optional(),
  })
  .superRefine((key, ctx) => {
    if (key.expectedStatus === "completed" && key.expectedAssessments.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["expectedAssessments"],
        message: "A completed key must list the acceptable assessments.",
      });
    }
    if (key.expectedStatus === "blocked" && key.expectedBlockedReason === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["expectedBlockedReason"],
        message: "A blocked key must state the expected reason.",
      });
    }
  });

export type GoldenKey = z.output<typeof GoldenKeySchema>;

export const MEASURE_NAMES = [
  "completionRate",
  "assessmentOkRate",
  "recallMean",
  "stableVerdictRate",
  "techniquesOkRate",
  "coverageOkRate",
  "gapsOkRate",
  "blockersOkRate",
  "caseLimitOkRate",
  "repairRate",
  "p95LatencyMs",
] as const;

export const ThresholdsSchema = z.partialRecord(
  z.enum(MEASURE_NAMES),
  z
    .strictObject({ min: z.number().optional(), max: z.number().optional() })
    .refine((limit) => limit.min !== undefined || limit.max !== undefined, {
      message: "A threshold needs a min, a max, or both.",
    }),
);

export type Thresholds = z.output<typeof ThresholdsSchema>;
