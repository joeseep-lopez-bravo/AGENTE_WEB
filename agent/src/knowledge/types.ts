/**
 * A piece of expert test-design knowledge that can be placed in a prompt (K-01).
 * The content is written in English as imperative instructions for the model, paraphrased from the ISTQB CTFL v4.0
 * syllabus; it never copies a passage of more than 25 words. `sources` cite the syllabus section numbers.
 */
export interface KnowledgeModule {
  readonly id: KnowledgeModuleId;
  readonly title: string;
  /** Plain description of when the module is relevant: the router and the readers use it. */
  readonly appliesWhen: string;
  /** Estimated tokens of `content` (about characters / 4). The router budget counts these. */
  readonly tokensEstimate: number;
  readonly content: string;
  /** Syllabus section numbers this module is built from, for example "4.2.2". */
  readonly sources: readonly string[];
}

export const KNOWLEDGE_MODULE_IDS = [
  "process-and-traceability",
  "static-review",
  "acceptance-criteria",
  "equivalence-partitioning",
  "boundary-value-analysis",
  "decision-table",
  "state-transition",
  "experience-based",
  "risk-based-prioritization",
  "test-case-quality",
  "non-functional",
] as const;

export type KnowledgeModuleId = (typeof KNOWLEDGE_MODULE_IDS)[number];

/** Modules that every cases or analysis call receives (K-04). */
export const ALWAYS_INCLUDED: readonly KnowledgeModuleId[] = ["process-and-traceability", "acceptance-criteria", "test-case-quality"];
