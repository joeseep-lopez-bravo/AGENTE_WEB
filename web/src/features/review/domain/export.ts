import {
  CONTRACT_VERSION,
  featureFileName,
  renderFeature,
  renderScenario,
  type Assumption,
  type CompletedResponse,
  type CoverageItem,
  type Finding,
  type OpenItem,
  type ReviewRequest,
  type StoryChange,
  type TestCase,
} from "@contract";
import {
  EMPTY_CHAIN,
  analysisOf,
  hasCases,
  isImprovementCurrent,
  type ChainState,
  type ClosedBy,
  type IdentifiedNewProblem,
} from "./chain";
import {
  buildAcceptedLimitationViews,
  describeChange,
  describeDependencies,
  summarizeVerification,
  type AcceptedLimitationView,
  type VerificationSummary,
} from "./chainView";
import { computeStoryClosure, isClosureConfirmed } from "./closure";
import { buildCoverageOverview, coverageMetaOf, describeCoverageChecks, MAIN_FLOW_COVERED_TEXT, MAIN_FLOW_MISSING_TEXT, type CoverageOverview } from "./coverageItems";
import { effectiveExamples, hasGherkin, withExamples, withoutExampleData, type ExamplesByCase } from "./gherkinCases";
import {
  EXECUTION_TEST_DATA_FILE_NOTICE,
  EXECUTION_TEST_DATA_HEADING,
  validateExecutionTestData,
  type ExecutionTestDataEntry,
} from "./executionTestData";
import {
  ASSESSMENT_LABEL,
  ASSUMPTION_STATE_LABEL,
  CATEGORY_LABEL,
  CHAIN_LABEL,
  CHANGE_KIND_LABEL,
  COVERAGE_KIND_LABEL,
  DECISION_LABEL,
  FINDING_DECISION_LABEL,
  PRIORITY_LABEL,
  PROBLEM_WITHOUT_QUESTION_LABEL,
  QUESTION_STATUS_LABEL,
  RISK_LABEL,
  SEVERITY_LABEL,
  TECHNIQUE_LABEL,
  TEST_TYPE_LABEL,
  VERDICT_STATUS_LABEL,
  formatSourceRef,
} from "./labels";
import {
  buildQuestionIdMap,
  buildQuestionItems,
  questionStatus,
  type AssumptionCounts,
  type AssumptionReview,
  type QuestionCounts,
  type QuestionItem,
  type QuestionStatus,
} from "./questions";
import {
  countAssumptions,
  countDecisions,
  countQuestions,
  getAssumptionReview,
  getFindingReview,
  getQuestionReview,
  getTestCaseReview,
  effectiveTestCase,
  reviewProgress,
  type ReviewDecision,
  type ReviewProgress,
  type ReviewState,
} from "./reviewState";

/** `full`: the whole review. `approved_test_cases`: only approved cases (W-20). */
export type ExportScope = "full" | "approved_test_cases";

export interface ExportInput {
  readonly request: ReviewRequest;
  readonly response: CompletedResponse;
  readonly review: ReviewState;
  /** Optional free text; blank means not provided. */
  readonly reviewerName: string;
  readonly exportedAt: Date;
  readonly scope: ExportScope;
  /** Review round (W-35). Defaults to 1. */
  readonly round?: number;
  /** Improvement, verification, closure and cases of the session. Defaults to an empty chain. */
  readonly chain?: ChainState;
  /**
   * The execution test data, written in plain text in the file ONLY when the person asked for it in the export dialog
   * (X-84, X-85). Absent or empty: the file is exactly what it was before this existed.
   */
  readonly executionTestData?: readonly ExecutionTestDataEntry[];
  /**
   * The Examples tables the person completed (G-13, G-15), written in the file ONLY together with the test data, when the
   * person ticked the same export option. Absent: every Examples table of the file keeps its header and its rows with
   * empty cells, and the file carries no value the person typed.
   */
  readonly executionExamples?: ExamplesByCase;
}

export interface ExportedModels {
  readonly analysis: string;
  readonly improvement?: string;
  readonly verification?: string;
  readonly cases?: string;
}

export interface ExportHeader {
  readonly reviewer: string | null;
  /** `YYYY-MM-DD` in the exporter's local time zone. `exportedAt` is the same instant in UTC. */
  readonly date: string;
  readonly exportedAt: string;
  readonly model: string;
  /**
   * The model that produced each stage that exists: the analysis always, the improvement and its verification when
   * they completed, and the cases once generated. Stages can differ when the model was changed between steps (M-08).
   */
  readonly models: ExportedModels;
  readonly contractVersion: string;
  readonly dataClassification: "synthetic";
  readonly aiGenerated: true;
  /** True only when every finding and test case has a decision. */
  readonly reviewedByHuman: boolean;
  readonly reviewProgress: ReviewProgress;
  /** Statement required by W-21, in Spanish. It never claims more review than there was. */
  readonly statement: string;
  readonly scope: ExportScope;
  /** 1 for the first review; each "review again" adds one (W-35). */
  readonly round: number;
  /** `none` while no test case exists; `provisional` when the story was not closed when they were generated. */
  readonly casesStatus: "none" | "closed" | "provisional";
}

export interface ExportedFinding extends Finding {
  readonly review: {
    readonly decision: ReviewDecision;
    readonly comment: string;
    /** Present (true) only when the person discarded the problem (CH-55). `decision` stays `rejected`. */
    readonly discarded?: true;
  };
}

export interface ExportedTestCase extends TestCase {
  readonly review: {
    readonly decision: ReviewDecision;
    readonly comment: string;
    readonly edited: boolean;
    /** The agent's original proposal, present only when the case was edited. */
    readonly original: TestCase | null;
  };
}

/** A question with the user's answer (W-20, W-31). `findingId` links it to the finding it belongs to. */
export interface ExportedQuestion extends Omit<QuestionItem, "listedByAgent"> {
  readonly status: QuestionStatus;
  readonly answer: string;
  /** The id the chain used for this question (`Q-nnn`); equal to `id` unless only a finding carried it. */
  readonly contractId: string;
}

export type ExportedChange = StoryChange & {
  /** The reason line the screen shows, for example "Aplica su respuesta a Q-001". */
  readonly description: string;
};

/** The agent's improved story. It is a proposal: no person approves it in this tool (CH-18, CH-19). */
export interface ExportedImprovement {
  readonly status: "proposed";
  readonly reviewedByHuman: false;
  readonly statement: string;
  readonly title: string;
  readonly story: string;
  readonly acceptanceCriteria: ReviewRequest["acceptanceCriteria"];
  readonly changes: readonly ExportedChange[];
  /** Still undecided: each item with the question or assumption it comes from, as the screens name it. */
  readonly openItems: readonly (OpenItem & { readonly id: string })[];
  /** False when an answer or assumption decision changed after the proposal was written. */
  readonly upToDate: boolean;
}

export interface ExportedVerification {
  readonly status: VerificationSummary["status"];
  /** "N de M problemas resueltos, K nuevos, P sin resolver", or the not-verified notice. */
  readonly summary: string;
  readonly error: { readonly code: string; readonly message: string } | null;
  readonly verdicts: readonly { readonly findingId: string; readonly status: string; readonly quote: string | null }[];
  readonly newProblems: readonly (IdentifiedNewProblem & { readonly decision: ReviewDecision })[];
}

export interface ExportedClosure {
  /** Ready to close: a suggestion. */
  readonly ready: boolean;
  /** The human closed the story and nothing changed since. */
  readonly confirmed: boolean;
  /**
   * Who closed the story: `auto` when the application generated the cases by itself because nothing was left open
   * (CH-48), `manual` when a person closed it. Omitted while no closure act exists.
   */
  readonly by?: ClosedBy;
  readonly missing: readonly { readonly kind: string; readonly count: number; readonly ids: readonly string[] }[];
  /**
   * Questions marked "No aplica" (`not_applicable_question`) and open minor findings (`minor_finding`): the story
   * is closed without deciding them.
   */
  readonly acceptedLimitations: readonly AcceptedLimitationView[];
}

export interface ExportedAssumption extends Assumption {
  readonly review: AssumptionReview;
}

/** What the two-stage design covered (K-11): the summary and each coverage item with the cases that cover it. */
export interface ExportedCoverage {
  /** What the agent reported: `partial` when a check still failed after its repair, `unknown` when it gave no summary. */
  readonly status: CoverageOverview["status"];
  readonly items: number;
  /** Items with at least one case. */
  readonly covered: number;
  readonly mainFlowCovered: boolean;
  /** The checks that failed, as the agent wrote them. */
  readonly failedChecks?: readonly string[];
  readonly knowledgeVersion?: string;
  readonly knowledgeModules?: readonly string[];
  readonly coverageItems: readonly (CoverageItem & { readonly testCaseIds: readonly string[] })[];
}

export interface ExportDocument {
  readonly header: ExportHeader;
  readonly request: {
    readonly title: string;
    readonly story: string;
    readonly acceptanceCriteria: ReviewRequest["acceptanceCriteria"];
    readonly context: string | null;
    readonly language: ReviewRequest["language"];
  };
  readonly assessment: CompletedResponse["assessment"];
  /** The story the test cases are about, when they exist: the improved one or the original. */
  readonly casesBasis?: "original" | "improved";
  readonly counts: {
    readonly findings: ReturnType<typeof countDecisions>;
    readonly testCases: ReturnType<typeof countDecisions>;
    /** Omitted when the scope is `approved_test_cases`. `discarded` is written only when some question was discarded. */
    readonly questions?: Omit<QuestionCounts, "discarded"> & { readonly discarded?: number };
    /** Omitted when the scope is `approved_test_cases`. */
    readonly assumptions?: AssumptionCounts;
  };
  /** Omitted when the scope is `approved_test_cases`. */
  readonly findings?: readonly ExportedFinding[];
  /** Every question with its status and answer; omitted when the scope is `approved_test_cases`. */
  readonly questions?: readonly ExportedQuestion[];
  readonly coverageGaps?: CompletedResponse["coverageGaps"];
  /** Only with the two-stage design and the full scope: the coverage items and which cases cover them (K-11). */
  readonly coverage?: ExportedCoverage;
  /** Omitted with the approved-only scope, and when there is no improvement. */
  readonly improvedStory?: ExportedImprovement;
  readonly verification?: ExportedVerification;
  /** Omitted when the scope is `approved_test_cases`. */
  readonly closure?: ExportedClosure;
  /** With the approved-only scope, just the assumptions the exported cases rely on. Each carries its confirmation (W-36). */
  readonly assumptions: readonly ExportedAssumption[];
  readonly testCases: readonly ExportedTestCase[];
  /** Only when the person asked for it (X-85): the execution test data, in plain text, and the warning that says so. */
  readonly executionTestData?: readonly ExecutionTestDataEntry[];
  readonly executionTestDataNotice?: string;
}

function reviewerOrNull(name: string): string | null {
  const trimmed = name.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** What the export says about the human review. The wording follows the real progress, not the intent. */
export function buildStatement(reviewerName: string, progress: ReviewProgress): string {
  const who = reviewerOrNull(reviewerName) ?? "la persona que exporta, sin nombre indicado";
  const proposals = "Todos los elementos son propuestas; el estado de cada uno es la decisión de quien revisa.";
  if (progress.total === 0) {
    return "Contenido generado por IA. No hay elementos que revisar.";
  }
  if (progress.decided === 0) {
    return `Contenido generado por IA, sin revisión humana todavía: los ${progress.total} elementos están pendientes. ${proposals}`;
  }
  if (progress.decided < progress.total) {
    return `Contenido generado por IA. Revisión parcial por ${who}: ${progress.decided} de ${progress.total} elementos tienen decisión y el resto sigue pendiente. ${proposals}`;
  }
  return `Contenido generado por IA y revisado por ${who}. ${proposals}`;
}

/** `YYYY-MM-DD` in the local time zone. `toISOString()` is UTC and shows tomorrow's date in the evening west of Greenwich. */
function localDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function exportImprovement(
  response: CompletedResponse,
  review: ReviewState,
  chain: ChainState,
): { improvedStory: ExportedImprovement; verification: ExportedVerification } | null {
  const { improvement } = chain;
  if (improvement === null) {
    return null;
  }
  const { improved, verification } = improvement;
  const analysis = analysisOf(response, chain);
  const ids = buildQuestionIdMap(analysis);
  const summary = summarizeVerification(improvement);
  return {
    improvedStory: {
      status: "proposed",
      reviewedByHuman: false,
      statement: `${CHAIN_LABEL.improvedPending}. Ninguna persona la ha aprobado: se puede copiar, ignorar o revisar de nuevo.`,
      title: improved.title,
      story: improved.story,
      acceptanceCriteria: improved.acceptanceCriteria,
      changes: improved.changes.map((change) => ({ ...change, description: describeChange(analysis, change) })),
      openItems: improved.openItems.map((item) => ({ ...item, id: ids.toItem(item.sourceId) })),
      upToDate: isImprovementCurrent(response, chain, review),
    },
    verification:
      verification.status === "verified"
        ? {
            status: "verified",
            summary: summary.sentence,
            error: null,
            verdicts: verification.verdicts.map((verdict) => ({
              findingId: verdict.findingId,
              status: verdict.status,
              quote: verdict.quote ?? null,
            })),
            newProblems: verification.newProblems.map((problem) => ({
              ...problem,
              decision: chain.newProblemDecisions[problem.id] ?? "pending",
            })),
          }
        : {
            status: "unverified",
            summary: summary.sentence,
            error: { code: verification.error.code, message: verification.error.message },
            verdicts: [],
            newProblems: [],
          },
  };
}

function exportClosure(response: CompletedResponse, review: ReviewState, chain: ChainState): ExportedClosure {
  const analysis = analysisOf(response, chain);
  const closure = computeStoryClosure(response, review, chain);
  const confirmed = isClosureConfirmed(response, review, chain);
  const by: ClosedBy | null = chain.cases?.closed === true ? chain.cases.closedBy : confirmed ? "manual" : null;
  return {
    ready: closure.ready,
    confirmed,
    ...(by === null ? {} : { by }),
    missing: closure.missing,
    acceptedLimitations: buildAcceptedLimitationViews(analysis, closure),
  };
}

/** The model of each stage, from the `meta` of the response that produced it. A stage that did not complete has none. */
export function stageModels(response: CompletedResponse, chain: ChainState): ExportedModels {
  const { improvement, cases } = chain;
  return {
    analysis: response.meta.model,
    ...(improvement === null ? {} : { improvement: improvement.improved.meta.model }),
    ...(improvement?.verification.status === "verified" ? { verification: improvement.verification.meta.model } : {}),
    ...(cases === null ? {} : { cases: cases.meta.model }),
  };
}

export function buildExportDocument(input: ExportInput): ExportDocument {
  const document = buildBaseExportDocument(input);
  const data = exportedTestData(input);
  return data.length === 0 ? document : { ...document, executionTestData: data, executionTestDataNotice: EXECUTION_TEST_DATA_FILE_NOTICE };
}

/** The test data that goes in the file: only the valid entries, and none when there is nothing to write (X-84). */
function exportedTestData(input: ExportInput): readonly ExecutionTestDataEntry[] {
  return input.executionTestData === undefined ? [] : validateExecutionTestData(input.executionTestData).valid;
}

function buildBaseExportDocument(input: ExportInput): ExportDocument {
  const { request, response, review, scope } = input;
  const chain = input.chain ?? EMPTY_CHAIN;
  const withCases = hasCases(response, chain);
  const iso = input.exportedAt.toISOString();
  const progress = reviewProgress(review, response);
  const approvedOnly = scope === "approved_test_cases";
  const shape = caseShaper(input);

  const testCases: ExportedTestCase[] = response.testCases
    .filter((original) => !approvedOnly || getTestCaseReview(review, original.id).decision === "approved")
    .map((original) => {
      const item = getTestCaseReview(review, original.id);
      return {
        ...shape(effectiveTestCase(original, review)),
        review: {
          decision: item.decision,
          comment: item.comment,
          edited: item.edited !== null,
          original: item.edited !== null ? shape(original) : null,
        },
      };
    });

  const header: ExportHeader = {
    reviewer: reviewerOrNull(input.reviewerName),
    date: localDate(input.exportedAt),
    exportedAt: iso,
    model: response.meta.model,
    models: stageModels(response, chain),
    contractVersion: CONTRACT_VERSION,
    dataClassification: "synthetic",
    aiGenerated: true,
    reviewedByHuman: progress.total > 0 && progress.decided === progress.total,
    reviewProgress: progress,
    statement: buildStatement(input.reviewerName, progress),
    scope,
    round: input.round ?? 1,
    casesStatus: !withCases ? "none" : chain.cases?.closed === false ? "provisional" : "closed",
  };

  const exportedAssumptions = (assumptions: readonly Assumption[]): ExportedAssumption[] =>
    assumptions.map((assumption) => ({ ...assumption, review: getAssumptionReview(review, assumption.id) }));

  const base = {
    header,
    request: {
      title: request.title,
      story: request.story,
      acceptanceCriteria: request.acceptanceCriteria,
      context: request.context ?? null,
      language: request.language,
    },
    assessment: response.assessment,
    ...(chain.cases === null ? {} : { casesBasis: chain.improvement === null ? ("original" as const) : ("improved" as const) }),
    counts: {
      findings: countDecisions(review, "finding"),
      testCases: countDecisions(review, "testCase"),
    },
  };

  if (approvedOnly) {
    const used = new Set(testCases.flatMap((testCase) => testCase.assumptionIds));
    return {
      ...base,
      assumptions: exportedAssumptions(response.assumptions.filter((assumption) => used.has(assumption.id))),
      testCases,
    };
  }

  const improvement = exportImprovement(response, review, chain);
  const ids = buildQuestionIdMap(response);
  const coverage = buildCoverageOverview(coverageMetaOf(response, chain.cases?.meta), response.testCases);
  return {
    ...base,
    ...(improvement ?? {}),
    closure: exportClosure(response, review, chain),
    counts: { ...base.counts, questions: exportedQuestionCounts(review), assumptions: countAssumptions(review) },
    findings: response.findings.map((finding) => {
      const item = getFindingReview(review, finding.id);
      return {
        ...finding,
        review: {
          decision: item.decision,
          comment: item.comment,
          ...(item.decision === "rejected" ? { discarded: true as const } : {}),
        },
      };
    }),
    questions: buildQuestionItems(response).map(({ listedByAgent: _listedByAgent, ...question }) => {
      const item = getQuestionReview(review, question.id);
      return { ...question, status: questionStatus(item), answer: item.answer, contractId: ids.toContract(question.id) };
    }),
    assumptions: exportedAssumptions(response.assumptions),
    testCases,
    coverageGaps: response.coverageGaps,
    ...(coverage === null ? {} : { coverage: exportedCoverage(coverage) }),
  };
}

/** The coverage as it goes in the JSON: what the screen shows, without a sentence of ours in place of the agent's checks. */
function exportedCoverage(overview: CoverageOverview): ExportedCoverage {
  return {
    status: overview.status,
    items: overview.itemCount,
    covered: overview.coveredCount,
    mainFlowCovered: overview.mainFlow === "covered",
    ...(overview.failedChecks.length === 0 ? {} : { failedChecks: overview.failedChecks }),
    ...(overview.knowledgeVersion === undefined ? {} : { knowledgeVersion: overview.knowledgeVersion }),
    ...(overview.knowledgeModules.length === 0 ? {} : { knowledgeModules: overview.knowledgeModules }),
    coverageItems: overview.rows.map(({ item, testCaseIds }) => ({ ...item, testCaseIds })),
  };
}

/** Question counts as written in the file: `discarded` appears only when there is one, so older shapes stay as they were. */
function exportedQuestionCounts(review: ReviewState): NonNullable<ExportDocument["counts"]["questions"]> {
  const { discarded, ...counts } = countQuestions(review);
  return discarded > 0 ? { ...counts, discarded } : counts;
}

/**
 * How a case goes into a file (G-15): a case without an Examples table is written as it is; a Scenario Outline keeps its
 * header and its rows, with empty cells, unless the person ticked the option that writes the test data: then it carries the
 * table they completed (and the values they saved as execution test data, in the first row).
 */
function caseShaper(input: ExportInput): (testCase: TestCase) => TestCase {
  return (testCase) =>
    input.executionExamples === undefined
      ? withoutExampleData(testCase)
      : withExamples(testCase, effectiveExamples(testCase, input.executionExamples, input.executionTestData ?? []));
}

/** The Gherkin cases a file would carry for this input (the scope already applied): what decides whether ".feature" is offered. */
export function gherkinCasesToExport(input: ExportInput): ExportedTestCase[] {
  return buildExportDocument(input).testCases.filter((testCase) => hasGherkin(testCase));
}

/**
 * The `.feature` file (G-06, G-15): the Gherkin cases of the export, in the language of the story, with the Examples tables
 * empty unless the test data option is on. `null` when no case has Gherkin: there is nothing to write.
 */
export function buildFeatureExport(input: ExportInput): { readonly fileName: string; readonly content: string } | null {
  const cases = gherkinCasesToExport(input);
  if (cases.length === 0) {
    return null;
  }
  const content = renderFeature(cases, {
    language: input.request.language,
    storyTitle: input.request.title,
    story: input.request.story,
    includeData: input.executionExamples !== undefined,
  });
  return { fileName: featureFileName(input.request.title), content };
}

export function buildJsonExport(input: ExportInput): string {
  return `${JSON.stringify(buildExportDocument(input), null, 2)}\n`;
}

const MARKDOWN_SPECIALS = /[\\`*_{}[\]()<>|~&#!]/g;

function escapeLine(line: string): string {
  return line
    .replace(MARKDOWN_SPECIALS, "\\$&")
    .replace(/^([+=-])/, "\\$1")
    .replace(/^(\d+)([.)])(?=\s|$)/, "$1\\$2");
}

/**
 * Escapes untrusted text for inline Markdown. Line breaks collapse to a space so
 * the text can never start a new block (heading, list, quote, table row).
 */
export function escapeMarkdown(text: string): string {
  return escapeLine(text.replace(/\s+/g, " ").trim());
}

/**
 * Escapes a test-data VALUE with the same specials as the rest of the export. Unlike `escapeMarkdown` it keeps the spaces as
 * they are (no trimming, no collapsing): a value that comes back from the file must be identical. A valid value has no line
 * breaks or other control characters, so it can never start a new block.
 */
export function escapeMarkdownValue(value: string): string {
  return escapeLine(value);
}

/** Escapes untrusted multi-line text as a blockquote, one escaped line per source line. */
export function escapeMarkdownQuote(text: string): string {
  return text
    .split(/\r\n|\r|\n/)
    .map((line) => {
      const escaped = escapeLine(line.replace(/\s+/g, " ").trim());
      return escaped.length === 0 ? ">" : `> ${escaped}`;
    })
    .join("\n");
}

function statusLine(decision: ReviewDecision, comment: string, labels: Readonly<Record<ReviewDecision, string>> = DECISION_LABEL): string[] {
  const lines = [`- Estado de la revisión: **${labels[decision]}**`];
  lines.push(comment.trim().length > 0 ? `- Comentario: ${escapeMarkdown(comment)}` : "- Comentario: (sin comentario)");
  return lines;
}

function list(items: readonly string[]): string[] {
  return items.length === 0 ? ["  - (ninguno)"] : items.map((item) => `  - ${escapeMarkdown(item)}`);
}

function renderFinding(finding: Finding, state: ReviewState): string[] {
  const item = getFindingReview(state, finding.id);
  const lines = [
    `### ${finding.id}: ${CATEGORY_LABEL[finding.category]}, severidad ${SEVERITY_LABEL[finding.severity]}`,
    "",
    ...statusLine(item.decision, item.comment, FINDING_DECISION_LABEL),
    `- Fuente: ${escapeMarkdown(formatSourceRef(finding.sourceRef))}`,
    "- Cita:",
    "",
    escapeMarkdownQuote(finding.quote),
    "",
    `- Explicación: ${escapeMarkdown(finding.explanation)}`,
  ];
  if (finding.question !== undefined) {
    lines.push(`- Pregunta: ${escapeMarkdown(finding.question)}`);
  }
  return [...lines, ""];
}

function renderQuestion(question: ExportedQuestion): string[] {
  const links = [`Fuente: ${formatSourceRef(question.sourceRef)}`];
  if (question.findingId !== null) {
    links.push(`hallazgo ${question.findingId}`);
  }
  if (question.origin === "finding_without_question") {
    links.unshift(PROBLEM_WITHOUT_QUESTION_LABEL);
  }
  return [
    `- ${question.id} (${escapeMarkdown(links.join(", "))}): ${escapeMarkdown(question.text)}`,
    `  - Estado: **${QUESTION_STATUS_LABEL[question.status]}**`,
    question.answer.trim().length > 0
      ? `  - Respuesta: ${escapeMarkdown(question.answer)}`
      : "  - Respuesta: (sin respuesta)",
  ];
}

function renderAssumption(assumption: ExportedAssumption): string[] {
  const { review } = assumption;
  const lines = [
    `- ${assumption.id} (${escapeMarkdown(formatSourceRef(assumption.sourceRef))}): ${escapeMarkdown(assumption.statement)}`,
    `  - Confirmación: **${ASSUMPTION_STATE_LABEL[review.state]}**`,
  ];
  if (review.state === "incorrect" && review.correction.trim().length > 0) {
    lines.push(`  - Corrección: ${escapeMarkdown(review.correction)}`);
  }
  return lines;
}

function renderTestCase(
  original: TestCase,
  state: ReviewState,
  response: CompletedResponse,
  shape: (testCase: TestCase) => TestCase,
  language: ReviewRequest["language"],
): string[] {
  const assumptions = response.assumptions;
  const item = getTestCaseReview(state, original.id);
  const testCase = shape(effectiveTestCase(original, state));
  const lines = [
    `### ${testCase.id}: ${escapeMarkdown(testCase.title)}`,
    "",
    ...statusLine(item.decision, item.comment),
  ];
  if (testCase.provisional === true) {
    const dependencies = describeDependencies(response, testCase.dependsOn ?? []);
    lines.push(
      `- **${CHAIN_LABEL.provisional}**: puede cambiar cuando se resuelva lo que falta.`,
      `- Depende de: ${escapeMarkdown(dependencies.map((dependency) => dependency.id).join(", "))}`,
    );
  }
  if (item.edited !== null) {
    lines.push("- Editado por la persona revisora: sí. El original del agente está en la exportación JSON.");
  }
  lines.push(
    `- Fuentes: ${escapeMarkdown(testCase.sourceRefs.map(formatSourceRef).join(", "))}`,
    `- Técnica: ${TECHNIQUE_LABEL[testCase.technique]}. ${escapeMarkdown(testCase.techniqueRationale)}`,
  );
  if (testCase.coverageItemId !== undefined) {
    lines.push(`- Elemento de cobertura: ${escapeMarkdown(testCase.coverageItemId)}`);
  }
  if (testCase.riskLevel !== undefined) {
    lines.push(`- Riesgo: ${RISK_LABEL[testCase.riskLevel]}`);
  }
  lines.push(
    `- Tipo: ${TEST_TYPE_LABEL[testCase.type]}`,
    `- Prioridad: ${PRIORITY_LABEL[testCase.priority]}`,
    "- Precondiciones:",
    ...list(testCase.preconditions),
    "- Datos de prueba:",
    ...list(testCase.testData),
    "- Pasos:",
    ...(testCase.steps.length === 0
      ? ["  1. (ninguno)"]
      : testCase.steps.map((step, index) => `  ${index + 1}. ${escapeMarkdown(step)}`)),
    testCase.expectedResult === null
      ? "- Resultado esperado: **desconocido**"
      : `- Resultado esperado: ${escapeMarkdown(testCase.expectedResult)}`,
  );
  if (testCase.missingInformation.length > 0) {
    lines.push("- Información faltante:", ...list(testCase.missingInformation));
  }
  const used = assumptions.filter((assumption) => testCase.assumptionIds.includes(assumption.id));
  if (used.length > 0) {
    lines.push(
      "- Supuestos de los que depende:",
      ...used.map((assumption) => `  - ${assumption.id}: ${escapeMarkdown(assumption.statement)}`),
    );
  }
  if (hasGherkin(testCase)) {
    // A fenced block, indented under its bullet: the importer reads it back (G-10). A longer fence when the text has backticks.
    const block = renderScenario(testCase, { language, includeData: true }).trimEnd();
    const fence = block.includes("```") ? "````" : "```";
    lines.push("- Gherkin:", `  ${fence}gherkin`, ...block.split("\n").map((line) => `  ${line}`), `  ${fence}`);
  }
  return [...lines, ""];
}

/**
 * The coverage items of the two-stage design as a table (K-11), with the state of the main flow and, when the result
 * is partial, what could not be satisfied in plain Spanish. Every string that came from the agent is escaped.
 */
function renderCoverage(coverage: ExportedCoverage): string[] {
  const problems = describeCoverageChecks(coverage.failedChecks ?? []);
  return [
    "## Cobertura",
    "",
    ...(coverage.status === "unknown" ? [] : [`- Estado: ${coverage.status === "partial" ? "parcial" : "completa"}`]),
    `- ${coverage.mainFlowCovered ? MAIN_FLOW_COVERED_TEXT : MAIN_FLOW_MISSING_TEXT}`,
    `- Elementos de cobertura: ${coverage.items}, con caso de prueba: ${coverage.covered}`,
    ...(coverage.knowledgeModules === undefined
      ? []
      : [`- Conocimiento usado${coverage.knowledgeVersion === undefined ? "" : ` (versión ${escapeMarkdown(coverage.knowledgeVersion)})`}: ${escapeMarkdown(coverage.knowledgeModules.join(", "))}`]),
    ...(problems.length === 0 ? [] : ["- Comprobaciones que no se cumplieron:", ...problems.map((problem) => `  - ${escapeMarkdown(problem)}`)]),
    "",
    "| Elemento | Tipo | Técnica | Riesgo | Descripción | Casos de prueba |",
    "| --- | --- | --- | --- | --- | --- |",
    ...coverage.coverageItems.map(
      (item) =>
        `| ${escapeMarkdown(item.id)} | ${COVERAGE_KIND_LABEL[item.kind]} | ${TECHNIQUE_LABEL[item.technique]} | ${RISK_LABEL[item.risk]} | ${escapeMarkdown(item.description)} | ${item.testCaseIds.length === 0 ? "(ninguno)" : escapeMarkdown(item.testCaseIds.join(", "))} |`,
    ),
    "",
  ];
}

function renderImprovement(improved: ExportedImprovement, verification: ExportedVerification): string[] {
  const lines = [
    "## Historia mejorada",
    "",
    `> ${escapeMarkdown(improved.statement)}`,
    "",
    verification.status === "verified"
      ? `- Verificación: ${escapeMarkdown(verification.summary)}`
      : `- ${CHAIN_LABEL.notVerified}: ${escapeMarkdown(verification.error?.message ?? verification.summary)}`,
    ...(improved.upToDate ? [] : ["- Desactualizada: hubo respuestas o supuestos que cambiaron después de redactarla."]),
    `- Título: ${escapeMarkdown(improved.title)}`,
    "",
    escapeMarkdownQuote(improved.story),
    "",
  ];
  if (improved.acceptanceCriteria.length > 0) {
    lines.push("Criterios de aceptación:", "");
    for (const criterion of improved.acceptanceCriteria) {
      lines.push(`- ${escapeMarkdown(criterion.id)}: ${escapeMarkdown(criterion.text)}`);
    }
    lines.push("");
  }

  lines.push("### Cambios", "");
  if (improved.changes.length === 0) {
    lines.push("(ninguno)", "");
  }
  for (const change of improved.changes) {
    lines.push(
      `- ${CHANGE_KIND_LABEL[change.kind]} (${escapeMarkdown(change.targetRef)}): ${escapeMarkdown(change.description)}`,
      `  - Antes: ${escapeMarkdown(change.before)}`,
      `  - Después: ${escapeMarkdown(change.after)}`,
      `  - Motivo: ${escapeMarkdown(change.reason)}`,
    );
  }
  if (improved.changes.length > 0) {
    lines.push("");
  }

  lines.push(`### ${CHAIN_LABEL.stillUndecided}`, "");
  lines.push(
    ...(improved.openItems.length === 0
      ? ["(ninguno)", ""]
      : [...improved.openItems.map((item) => `- ${escapeMarkdown(item.id)}: ${escapeMarkdown(item.text)}`), ""]),
  );

  if (verification.status === "verified") {
    lines.push("### Verificación por problema", "");
    for (const verdict of verification.verdicts) {
      const label = VERDICT_STATUS_LABEL[verdict.status as keyof typeof VERDICT_STATUS_LABEL];
      lines.push(
        `- ${escapeMarkdown(verdict.findingId)}: ${label}${verdict.quote === null ? "" : `. Cita: ${escapeMarkdown(verdict.quote)}`}`,
      );
    }
    lines.push("", "### Problemas nuevos", "");
    lines.push(
      ...(verification.newProblems.length === 0
        ? ["(ninguno)", ""]
        : [
            ...verification.newProblems.map(
              (problem) =>
                `- ${escapeMarkdown(problem.id)} (${SEVERITY_LABEL[problem.severity]}, ${DECISION_LABEL[problem.decision]}): ${escapeMarkdown(problem.explanation)} Cita: ${escapeMarkdown(problem.quote)}`,
            ),
            "",
          ]),
    );
  }
  return lines;
}

function renderClosure(closure: ExportedClosure): string[] {
  const state = closure.confirmed
    ? "cerrada por la persona que revisa"
    : closure.ready
      ? "lista para cerrar, sin confirmar"
      : "abierta";
  const lines = ["## Cierre de la historia", "", `- Estado: **${state}**`];
  if (closure.by !== undefined) {
    lines.push(`- Cierre: ${closure.by === "auto" ? "automático" : "manual"}`);
  }
  for (const item of closure.missing) {
    lines.push(`- Falta (${item.kind}): ${item.count}: ${escapeMarkdown(item.ids.join(", "))}`);
  }
  lines.push("");
  const notApplicable = closure.acceptedLimitations.filter((limitation) => limitation.kind === "not_applicable_question");
  if (notApplicable.length > 0) {
    lines.push("Limitaciones aceptadas (preguntas marcadas como no aplica):", "");
    for (const limitation of notApplicable) {
      lines.push(`- ${escapeMarkdown(limitation.questionId)}: ${escapeMarkdown(limitation.text)}`);
    }
    lines.push("");
  }
  const minor = closure.acceptedLimitations.filter((limitation) => limitation.kind === "minor_finding");
  if (minor.length > 0) {
    lines.push("Limitaciones aceptadas (observaciones menores sin resolver):", "");
    for (const limitation of minor) {
      lines.push(`- Observación menor ${escapeMarkdown(limitation.findingId)}: ${escapeMarkdown(limitation.text)}`);
    }
    lines.push("");
  }
  return lines;
}

/** Markdown export. Every untrusted string goes through the escaping helpers. */
export function buildMarkdownExport(input: ExportInput): string {
  const doc = buildExportDocument(input);
  const { header } = doc;
  const approvedOnly = header.scope === "approved_test_cases";
  const { request, response, review } = input;
  const chain = input.chain ?? EMPTY_CHAIN;
  const withCases = hasCases(response, chain);
  const findingCounts = doc.counts.findings;
  const caseCounts = doc.counts.testCases;

  const lines: string[] = [
    `# Revisión de historia: ${escapeMarkdown(request.title)}`,
    "",
    `> ${escapeMarkdown(header.statement)}`,
    "",
    `- Revisor: ${header.reviewer === null ? "(no indicado)" : escapeMarkdown(header.reviewer)}`,
    `- Fecha: ${header.date}`,
    `- Modelo: ${escapeMarkdown(header.model)}`,
    ...(header.models.improvement === undefined ? [] : [`- Modelo de la mejora: ${escapeMarkdown(header.models.improvement)}`]),
    ...(header.models.verification === undefined
      ? []
      : [`- Modelo de la verificación: ${escapeMarkdown(header.models.verification)}`]),
    ...(header.models.cases === undefined ? [] : [`- Modelo de los casos: ${escapeMarkdown(header.models.cases)}`]),
    `- Versión del contrato: ${escapeMarkdown(header.contractVersion)}`,
    "- Clasificación de datos: sintéticos",
    `- Alcance: ${approvedOnly ? "solo casos de prueba aprobados" : "revisión completa"}`,
    ...(header.round > 1 ? [`- Ronda de revisión: ${header.round}`] : []),
    "",
    "## Resumen",
    "",
    `- Valoración: ${ASSESSMENT_LABEL[response.assessment]}`,
    `- Hallazgos: ${findingCounts.approved > 0 ? `${findingCounts.approved} aprobados, ` : ""}${findingCounts.rejected} descartados, ${findingCounts.pending} pendientes (de ${findingCounts.total})`,
    withCases
      ? `- Casos de prueba${header.casesStatus === "provisional" ? " (provisionales)" : ""}: ${caseCounts.approved} aprobados, ${caseCounts.rejected} rechazados, ${caseCounts.pending} pendientes (de ${caseCounts.total})`
      : `- Casos de prueba: sin generar (${CHAIN_LABEL.casesLocked.toLowerCase()})`,
    ...(doc.counts.questions === undefined
      ? []
      : [
          `- Preguntas: ${doc.counts.questions.answered} respondidas, ${doc.counts.questions.notApplicable} no aplican, ${doc.counts.questions.pending} pendientes${doc.counts.questions.discarded === undefined ? "" : `, ${doc.counts.questions.discarded} descartadas`} (de ${doc.counts.questions.total})`,
        ]),
    "",
    "## Historia enviada",
    "",
    escapeMarkdownQuote(request.story),
    "",
  ];

  if (request.acceptanceCriteria.length > 0) {
    lines.push("Criterios de aceptación:", "");
    for (const criterion of request.acceptanceCriteria) {
      lines.push(`- ${escapeMarkdown(criterion.id)}: ${escapeMarkdown(criterion.text)}`);
    }
    lines.push("");
  }

  if (!approvedOnly && doc.improvedStory !== undefined && doc.verification !== undefined) {
    lines.push(...renderImprovement(doc.improvedStory, doc.verification));
  }

  if (!approvedOnly) {
    lines.push("## Hallazgos", "");
    lines.push(...(response.findings.length === 0 ? ["(ninguno)", ""] : response.findings.flatMap((f) => renderFinding(f, review))));

    lines.push("## Preguntas", "");
    const questions = doc.questions ?? [];
    lines.push(
      ...(questions.length === 0 ? ["(ninguna)", ""] : [...questions.flatMap(renderQuestion), ""]),
    );
  }

  const assumptions = doc.assumptions;
  lines.push("## Supuestos", "");
  lines.push(
    ...(assumptions.length === 0 ? ["(ninguno)", ""] : [...assumptions.flatMap(renderAssumption), ""]),
  );

  if (!approvedOnly && doc.closure !== undefined) {
    lines.push(...renderClosure(doc.closure));
  }

  lines.push("## Casos de prueba", "");
  if (withCases && doc.casesBasis !== undefined) {
    lines.push(
      doc.casesBasis === "improved"
        ? "Los casos se derivaron de la historia mejorada, no de la historia enviada."
        : "Los casos se derivaron de la historia enviada.",
      "",
    );
  }
  const exportedIds = new Set(doc.testCases.map((testCase) => testCase.id));
  const exportedCases = response.testCases.filter((testCase) => exportedIds.has(testCase.id));
  lines.push(
    ...(exportedCases.length === 0
      ? [
          approvedOnly
            ? "(ningún caso aprobado)"
            : withCases
              ? "(ninguno)"
              : `(todavía no se han generado: ${CHAIN_LABEL.casesLocked.toLowerCase()})`,
          "",
        ]
      : exportedCases.flatMap((testCase) => renderTestCase(testCase, review, response, caseShaper(input), request.language))),
  );

  if (!approvedOnly && withCases) {
    lines.push("## Brechas de cobertura", "");
    lines.push(
      ...(response.coverageGaps.length === 0
        ? ["(ninguna)", ""]
        : [
            ...response.coverageGaps.map(
              (gap) =>
                `- ${escapeMarkdown(formatSourceRef(gap.sourceRef))}: ${escapeMarkdown(gap.reason)}`,
            ),
            "",
          ]),
    );
  }

  if (doc.coverage !== undefined) {
    lines.push(...renderCoverage(doc.coverage));
  }

  const testData = exportedTestData(input);
  if (testData.length > 0) {
    lines.push(
      `## ${EXECUTION_TEST_DATA_HEADING}`,
      "",
      `> ${escapeMarkdown(EXECUTION_TEST_DATA_FILE_NOTICE)}`,
      "",
      ...testData.map((entry) => `- ${escapeMarkdown(entry.name)}: ${escapeMarkdownValue(entry.value)}`),
      "",
    );
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

export function exportFileName(format: "md" | "json", scope: ExportScope, date: Date): string {
  const day = localDate(date);
  const suffix = scope === "approved_test_cases" ? "-casos-aprobados" : "";
  return `revision-qa-${day}${suffix}.${format}`;
}
