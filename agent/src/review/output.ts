import {
  BLOCKER_ONLY_FROM_ROUND,
  CONTRACT_VERSION,
  CompletedResponseSchema,
  MAX_QUESTIONS_PER_ROUND,
  findRepeatedQuestion,
  type CasesInput,
  type CompletedResponse,
  type ResponseMeta,
  type ReviewRequest,
  type SourceRef,
} from "../contract/index.js";

const OUTPUT_KEYS = [
  "assessment",
  "findings",
  "questions",
  "assumptions",
  "testCases",
  "coverageGaps",
] as const;

const MAX_REPORTED_ERRORS = 8;

export type ParsedOutput =
  | { ok: true; response: CompletedResponse }
  | { ok: false; errors: string[] };

export function extractJson(content: string): unknown {
  const trimmed = content.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  let candidate = fenced?.[1] ?? trimmed;
  if (!candidate.startsWith("{")) {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start === -1 || end <= start) return undefined;
    candidate = candidate.slice(start, end + 1);
  }
  try {
    return JSON.parse(candidate);
  } catch {
    return undefined;
  }
}

// Models often write null for an optional field. Only expectedResult uses null on purpose (unknown outcome).
export function dropNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropNulls);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, item]) => item !== null || key === "expectedResult")
      .map(([key, item]) => [key, dropNulls(item)]),
  );
}

/** The comparison used for every "verbatim" check: case, quote characters and whitespace are ignored. */
export const normalizeForQuote = (value: string) =>
  value
    .toLowerCase()
    .replace(/[“”"'`]/g, "")
    .replace(/\s+/g, " ")
    .trim();

const normalize = normalizeForQuote;

function sourceText(ref: SourceRef, request: ReviewRequest): string | undefined {
  if (ref.kind === "story") return `${request.title}\n${request.story}`;
  if (ref.kind === "context") return request.context;
  return request.acceptanceCriteria.find((criterion) => criterion.id === ref.id)?.text;
}

function describeRef(ref: SourceRef): string {
  return ref.id === undefined ? ref.kind : `${ref.kind} ${ref.id}`;
}

/** Checks that everything the model cites exists in the request and that coverage is accounted for. */
export function groundingErrors(response: CompletedResponse, request: ReviewRequest): string[] {
  const errors: string[] = [];
  const mode = request.mode ?? "full";

  const checkRef = (ref: SourceRef, where: string) => {
    if (ref.kind === "acceptance_criterion" && sourceText(ref, request) === undefined) {
      errors.push(`${where} references ${describeRef(ref)}, which does not exist in the input.`);
    }
    if (ref.kind === "context" && !request.context?.trim()) {
      errors.push(`${where} references context, but the input has none.`);
    }
  };

  response.findings.forEach((finding) => {
    checkRef(finding.sourceRef, `Finding ${finding.id}`);
    const text = sourceText(finding.sourceRef, request);
    if (text !== undefined && !normalize(text).includes(normalize(finding.quote))) {
      errors.push(
        `Finding ${finding.id} quote is not found verbatim in ${describeRef(finding.sourceRef)}.`,
      );
    }
  });
  response.questions.forEach((question) => checkRef(question.sourceRef, `Question ${question.id}`));
  response.assumptions.forEach((assumption) =>
    checkRef(assumption.sourceRef, `Assumption ${assumption.id}`),
  );
  response.testCases.forEach((testCase) =>
    testCase.sourceRefs.forEach((ref) => checkRef(ref, `Test case ${testCase.id}`)),
  );
  response.coverageGaps.forEach((gap) => checkRef(gap.sourceRef, "A coverage gap"));

  const accounted = new Set<string | undefined>([
    ...response.testCases.flatMap((testCase) =>
      testCase.sourceRefs.filter((ref) => ref.kind === "acceptance_criterion").map((ref) => ref.id),
    ),
    ...response.coverageGaps
      .filter((gap) => gap.sourceRef.kind === "acceptance_criterion")
      .map((gap) => gap.sourceRef.id),
  ]);
  // An analysis writes no cases, so there is nothing to cover: its coverage gaps and findings carry that.
  if (mode !== "analysis") {
    for (const criterion of request.acceptanceCriteria) {
      if (!accounted.has(criterion.id)) {
        errors.push(
          `Acceptance criterion ${criterion.id} is neither covered by a test case nor listed in coverageGaps.`,
        );
      }
    }
  }

  if (mode === "cases" && request.casesInput !== undefined) {
    errors.push(...casesErrors(response, request.casesInput));
  }
  if (mode === "full") {
    for (const testCase of response.testCases) {
      if (testCase.provisional === true || (testCase.dependsOn?.length ?? 0) > 0) {
        errors.push(`Test case ${testCase.id} is marked provisional, but this review has no closure context.`);
      }
    }
  }
  return errors;
}

const SEVERITY_RANK = { blocker: 0, major: 1, minor: 2 } as const;

const withoutQuestion = (finding: CompletedResponse["findings"][number]): CompletedResponse["findings"][number] => {
  const { question: _removed, ...rest } = finding;
  return rest;
};

const questionKey = (text: string): string => normalize(text);

/**
 * Makes an `analysis` round obey the convergence rules (CH-31, CH-33, CH-34) by trimming instead of failing. A
 * round that only asks too much is still a useful review, and a model asked to repair it can swing between "too
 * many questions" and "an ambiguity without a question". Nothing is invented: only questions are removed, the
 * findings and their explanations stay.
 *
 * - A question carried by a minor finding is removed; from round 3 on so is one carried by a major finding.
 * - A question that repeats one in `askedQuestions` is removed, from a finding and from the list.
 * - At most 5 findings keep a question: the most severe first, then in the order the model gave them.
 * - The `questions` list loses the entries of every removed finding question, the repeated ones, and is cut to
 *   5 (and, from round 3, to the number of blocker findings), keeping the model's order, which is by impact.
 */
export function trimRound(response: CompletedResponse, request: ReviewRequest): CompletedResponse {
  const round = request.round ?? 1;
  const blockerOnly = round >= BLOCKER_ONLY_FROM_ROUND;
  const asked = request.askedQuestions ?? [];
  const removed = new Set<string>();

  const mayKeep = (finding: CompletedResponse["findings"][number]): boolean =>
    finding.question !== undefined &&
    finding.severity !== "minor" &&
    !(blockerOnly && finding.severity !== "blocker") &&
    findRepeatedQuestion(finding.question, asked) === undefined;

  let findings = response.findings.flatMap((finding) => {
    if (finding.question === undefined) return [finding];
    // A question that repeats an earlier one re-reports a topic already asked: the finding goes with it (CH-43).
    if (findRepeatedQuestion(finding.question, asked) !== undefined) {
      removed.add(questionKey(finding.question));
      return [];
    }
    if (mayKeep(finding)) return [finding];
    removed.add(questionKey(finding.question));
    return [withoutQuestion(finding)];
  });

  const keeping = findings
    .map((finding, index) => ({ finding, index }))
    .filter(({ finding }) => finding.question !== undefined)
    .sort((a, b) => SEVERITY_RANK[a.finding.severity] - SEVERITY_RANK[b.finding.severity] || a.index - b.index);
  const kept = new Set(keeping.slice(0, MAX_QUESTIONS_PER_ROUND).map(({ index }) => index));
  findings = findings.map((finding, index) => {
    if (finding.question === undefined || kept.has(index)) return finding;
    removed.add(questionKey(finding.question));
    return withoutQuestion(finding);
  });

  const blockers = findings.filter((finding) => finding.severity === "blocker").length;
  const limit = blockerOnly ? Math.min(MAX_QUESTIONS_PER_ROUND, blockers) : MAX_QUESTIONS_PER_ROUND;
  const questions = response.questions
    .filter((item) => !removed.has(questionKey(item.text)) && findRepeatedQuestion(item.text, asked) === undefined)
    .slice(0, limit);

  return { ...response, findings, questions };
}

/**
 * The convergence rules of an `analysis` round (CH-31, CH-33, CH-34), as a safety net. `trimRound` already
 * enforces them, so after it nothing here can fire; it stays so a future change to `trimRound` cannot let a
 * round that breaks them through. Each error names what to fix, because it becomes the repair message.
 */
export function roundErrors(response: CompletedResponse, request: ReviewRequest): string[] {
  const errors: string[] = [];
  const round = request.round ?? 1;
  const blockerOnly = round >= BLOCKER_ONLY_FROM_ROUND;
  const asking = response.findings.filter((finding) => finding.question !== undefined);

  if (response.questions.length > MAX_QUESTIONS_PER_ROUND) {
    errors.push(
      `The reply has ${response.questions.length} questions; return at most ${MAX_QUESTIONS_PER_ROUND}, ordered by impact, and report the other problems as findings without a question.`,
    );
  }
  if (asking.length > MAX_QUESTIONS_PER_ROUND) {
    errors.push(
      `${asking.length} findings carry a question; at most ${MAX_QUESTIONS_PER_ROUND} may. Remove the question from the least important findings.`,
    );
  }

  for (const finding of asking) {
    if (finding.severity === "minor") {
      errors.push(`Finding ${finding.id} is minor, so it must not carry a question. Remove its question.`);
    } else if (blockerOnly && finding.severity !== "blocker") {
      errors.push(
        `Finding ${finding.id} is ${finding.severity}, and from round ${BLOCKER_ONLY_FROM_ROUND} only blocker findings may carry a question (this is round ${round}). Remove its question.`,
      );
    }
  }

  if (blockerOnly) {
    const blockers = response.findings.filter((finding) => finding.severity === "blocker").length;
    if (response.questions.length > blockers) {
      errors.push(
        `The reply has ${response.questions.length} questions but only ${blockers} blocker findings; from round ${BLOCKER_ONLY_FROM_ROUND} questions are only for blocker findings (this is round ${round}). Remove the others.`,
      );
    }
  }

  // The old rule "an ambiguity must carry a question" is gone for an analysis: with a cap on questions it contradicted
  // the cap (more ambiguities than the cap allows). An ambiguity may go without a question; its explanation stays.

  const asked = request.askedQuestions ?? [];
  if (asked.length > 0) {
    for (const item of response.questions) {
      const repeated = findRepeatedQuestion(item.text, asked);
      if (repeated !== undefined) {
        errors.push(`Question ${item.id} repeats an earlier question ("${repeated}"). Ask something new or remove it.`);
      }
    }
    for (const finding of asking) {
      const repeated = findRepeatedQuestion(finding.question!, asked);
      if (repeated !== undefined) {
        errors.push(`Finding ${finding.id} asks a question that repeats an earlier one ("${repeated}"). Remove its question or ask something new.`);
      }
    }
  }
  return errors;
}

/** The provisional rules of the `cases` mode (CH-24): what a case may depend on and when it must be provisional. */
function casesErrors(response: CompletedResponse, input: CasesInput): string[] {
  const errors: string[] = [];
  const existingIds = new Set([
    ...input.questions.map((item) => item.id),
    ...input.findings.map((item) => item.id),
    ...input.assumptions.map((item) => item.id),
  ]);
  const decisions = new Map(input.assumptions.map((item) => [item.id, item.decision]));

  for (const testCase of response.testCases) {
    const provisional = testCase.provisional === true;
    if (provisional && input.closed) {
      errors.push(`Test case ${testCase.id} is provisional, but the story is closed. In a closed story no case is provisional.`);
    }
    for (const id of testCase.dependsOn ?? []) {
      if (!existingIds.has(id)) {
        errors.push(`Test case ${testCase.id} depends on ${id}, which does not exist in the input.`);
      }
    }
    for (const id of testCase.assumptionIds) {
      if (decisions.get(id) === "incorrect") {
        errors.push(`Test case ${testCase.id} relies on assumption ${id}, which the human marked incorrect.`);
      }
    }
    if (provisional || input.closed) continue;
    if (testCase.missingInformation.length > 0 || testCase.expectedResult === null) {
      errors.push(
        `Test case ${testCase.id} declares missing information, so it must be provisional with dependsOn citing the ids it depends on.`,
      );
    }
    const unconfirmed = testCase.assumptionIds.filter((id) => decisions.get(id) === "undecided");
    if (unconfirmed.length > 0) {
      errors.push(
        `Test case ${testCase.id} relies on the unconfirmed assumption ${unconfirmed.join(", ")}, so it must be provisional with dependsOn citing it.`,
      );
    }
  }
  return errors;
}

export function parseModelOutput(
  content: string,
  request: ReviewRequest,
  meta: ResponseMeta,
): ParsedOutput {
  const mode = request.mode ?? "full";
  const raw = extractJson(content);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ["The reply is not a single valid JSON object."] };
  }
  const output = raw as Record<string, unknown>;

  const unexpected = Object.keys(output).filter(
    (key) => !(OUTPUT_KEYS as readonly string[]).includes(key),
  );
  if (unexpected.length > 0) {
    return { ok: false, errors: [`Unexpected keys: ${unexpected.join(", ")}. Use only the specified keys.`] };
  }

  // The `analysis` and `cases` modes leave one collection to the other step: it may be absent or empty. A round with
  // nothing left to ask (every question answered) also tends to omit its empty lists, so in those two modes any
  // absent or null list is an empty one. `full` stays strict: its golden set depends on that.
  const lenient = mode !== "full";
  const absentIsEmpty = (key: string, allowed: boolean) =>
    allowed && (output[key] === undefined || output[key] === null) ? [] : output[key];
  const modeErrors: string[] = [];
  // An analysis writes no cases. A model that writes some anyway loses them here instead of failing the round: they
  // are not part of this step and the cases step produces them once the story is closed.
  if (mode === "analysis" && Array.isArray(output["testCases"])) {
    output["testCases"] = [];
  }
  if (mode === "cases") {
    for (const key of ["findings", "questions"] as const) {
      if (Array.isArray(output[key]) && output[key].length > 0) {
        modeErrors.push(`In cases mode ${key} must be an empty array: the analysis already exists.`);
      }
    }
  }
  if (modeErrors.length > 0) return { ok: false, errors: modeErrors };

  // The agent, not the model, decides the review state: everything it returns is a proposal.
  const rawTestCases = absentIsEmpty("testCases", mode === "analysis");
  const testCases = Array.isArray(rawTestCases)
    ? rawTestCases.map((item) =>
        typeof item === "object" && item !== null
          ? { ...(item as Record<string, unknown>), reviewStatus: "proposed" }
          : item,
      )
    : rawTestCases;

  let assumptions = dropNulls(absentIsEmpty("assumptions", lenient));
  if (mode === "cases" && request.casesInput !== undefined) {
    // The assumptions of the analysis stay available to the cases and keep their ids; the model adds new ones.
    const inherited = request.casesInput.assumptions.map(({ id, statement, sourceRef }) => ({ id, statement, sourceRef }));
    const declared = Array.isArray(assumptions) ? assumptions : [];
    const clashes = declared
      .map((item) => (typeof item === "object" && item !== null ? (item as { id?: unknown }).id : undefined))
      .filter((id) => inherited.some((existing) => existing.id === id));
    if (clashes.length > 0) {
      return {
        ok: false,
        errors: [`Assumption ${clashes.join(", ")} already exists in the input. Declare only new assumptions with new ids.`],
      };
    }
    assumptions = Array.isArray(assumptions) || assumptions === undefined ? [...inherited, ...declared] : assumptions;
  }

  const candidate = {
    status: "completed",
    contractVersion: CONTRACT_VERSION,
    reviewStatus: "proposed",
    ...(mode === "full" ? {} : { mode }),
    assessment: output["assessment"],
    findings: dropNulls(absentIsEmpty("findings", lenient)),
    questions: dropNulls(absentIsEmpty("questions", lenient)),
    assumptions,
    testCases: dropNulls(testCases),
    coverageGaps: dropNulls(absentIsEmpty("coverageGaps", lenient)),
    meta,
  };

  const parsed = CompletedResponseSchema.safeParse(candidate);
  if (!parsed.success) {
    const errors = parsed.error.issues
      .slice(0, MAX_REPORTED_ERRORS)
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
    return { ok: false, errors };
  }

  const trimmed = mode === "analysis" ? trimRound(parsed.data, request) : parsed.data;
  const grounding = [
    ...groundingErrors(trimmed, request),
    ...(mode === "analysis" ? roundErrors(trimmed, request) : []),
  ];
  if (grounding.length > 0) return { ok: false, errors: grounding.slice(0, MAX_REPORTED_ERRORS) };
  return { ok: true, response: trimmed };
}
