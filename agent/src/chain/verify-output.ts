import {
  CONTRACT_VERSION,
  VerifyCompletedSchema,
  type ResponseMeta,
  type VerifyCompleted,
  type VerifyRequest,
} from "../contract/index.js";
import { dropNulls, extractJson, normalizeForQuote } from "../review/output.js";
import type { Parsed } from "./runner.js";

const OUTPUT_KEYS = ["verdicts", "newProblems"] as const;
const MAX_REPORTED_ERRORS = 8;

// A model often writes an empty string for "no quote". That means the same as leaving it out.
function dropEmptyQuotes(verdicts: unknown): unknown {
  if (!Array.isArray(verdicts)) return verdicts;
  return verdicts.map((verdict) => {
    if (typeof verdict !== "object" || verdict === null) return verdict;
    const { quote, ...rest } = verdict as Record<string, unknown>;
    return typeof quote === "string" && quote.trim() === "" ? rest : verdict;
  });
}

/** Checks that every finding has one verdict, that quotes are verbatim, and that nothing unanswered is "resolved". */
export function verifyErrors(response: VerifyCompleted, request: VerifyRequest): string[] {
  const errors: string[] = [];
  const { improved } = request;

  const parts = [improved.title, improved.story, ...improved.acceptanceCriteria.map((criterion) => criterion.text)].map(
    normalizeForQuote,
  );
  const isVerbatim = (quote: string) => {
    const wanted = normalizeForQuote(quote);
    return parts.some((part) => part.includes(wanted));
  };

  const findings = new Map(request.findings.map(({ finding, questionState }) => [finding.id, questionState]));
  const counts = new Map<string, number>();
  for (const verdict of response.verdicts) counts.set(verdict.findingId, (counts.get(verdict.findingId) ?? 0) + 1);

  for (const id of findings.keys()) {
    if (!counts.has(id)) errors.push(`Finding ${id} has no verdict: classify every original finding exactly once.`);
  }
  for (const [id, count] of counts) {
    if (!findings.has(id)) errors.push(`Verdict for ${id}, which is not a finding of the input.`);
    else if (count > 1) errors.push(`Finding ${id} has ${count} verdicts: classify it exactly once.`);
  }

  for (const verdict of response.verdicts) {
    if (verdict.quote !== undefined && !isVerbatim(verdict.quote)) {
      errors.push(`The quote of the verdict for ${verdict.findingId} is not found verbatim in one part of the improved story.`);
    }
    const state = findings.get(verdict.findingId);
    if (verdict.status === "resolved" && (state === "unanswered" || state === "not_applicable")) {
      errors.push(
        `Finding ${verdict.findingId} cannot be resolved: its question was ${state === "unanswered" ? "left unanswered" : "marked not applicable"}, so nothing was decided. Use still_open.`,
      );
    }
  }

  response.newProblems.forEach((problem, index) => {
    if (!isVerbatim(problem.quote)) {
      errors.push(`The quote of new problem ${index + 1} is not found verbatim in one part of the improved story.`);
    }
  });
  return errors;
}

export function parseVerifyOutput(
  content: string,
  request: VerifyRequest,
  meta: ResponseMeta,
): Parsed<VerifyCompleted> {
  const raw = extractJson(content);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ["The reply is not a single valid JSON object."] };
  }
  const output = raw as Record<string, unknown>;

  const unexpected = Object.keys(output).filter((key) => !(OUTPUT_KEYS as readonly string[]).includes(key));
  if (unexpected.length > 0) {
    return { ok: false, errors: [`Unexpected keys: ${unexpected.join(", ")}. Use only the specified keys.`] };
  }

  const parsed = VerifyCompletedSchema.safeParse({
    status: "completed",
    contractVersion: CONTRACT_VERSION,
    reviewStatus: "proposed",
    verdicts: dropEmptyQuotes(dropNulls(output["verdicts"])),
    newProblems: dropNulls(output["newProblems"] ?? []),
    meta,
  });
  if (!parsed.success) {
    const errors = parsed.error.issues
      .slice(0, MAX_REPORTED_ERRORS)
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
    return { ok: false, errors };
  }

  const errors = verifyErrors(parsed.data, request);
  if (errors.length > 0) return { ok: false, errors: errors.slice(0, MAX_REPORTED_ERRORS) };
  return { ok: true, value: parsed.data };
}
