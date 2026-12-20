import type { KnowledgeModule } from "../types.js";
import { AcceptanceCriteria } from "./acceptance-criteria.js";
import { BoundaryValueAnalysis } from "./boundary-value-analysis.js";
import { DecisionTable } from "./decision-table.js";
import { EquivalencePartitioning } from "./equivalence-partitioning.js";
import { ExperienceBased } from "./experience-based.js";
import { NonFunctional } from "./non-functional.js";
import { ProcessAndTraceability } from "./process-and-traceability.js";
import { RiskBasedPrioritization } from "./risk-based-prioritization.js";
import { StateTransition } from "./state-transition.js";
import { StaticReview } from "./static-review.js";
import { TestCaseQuality } from "./test-case-quality.js";

/** The curated modules, in the order the router prefers them. They are authored from the ISTQB CTFL v4.0 syllabus. */
export const KNOWLEDGE_MODULES: readonly KnowledgeModule[] = [
  ProcessAndTraceability,
  AcceptanceCriteria,
  TestCaseQuality,
  EquivalencePartitioning,
  BoundaryValueAnalysis,
  DecisionTable,
  StateTransition,
  StaticReview,
  RiskBasedPrioritization,
  ExperienceBased,
  NonFunctional,
];

/** Bump it when the content of any module changes: responses record it (K-10). */
export const KNOWLEDGE_VERSION = "1.0.0";
