import {
  CONTRACT_VERSION,
  ImproveCompletedSchema,
  type ImproveCompleted,
  type ImproveRequest,
  type ResponseMeta,
} from "../contract/index.js";
import { dropNulls, extractJson, normalizeForQuote } from "../review/output.js";
import { findInventedValues, type InventionPart } from "./invention.js";
import type { Parsed } from "./runner.js";

const OUTPUT_KEYS = ["title", "story", "acceptanceCriteria", "changes", "openItems"] as const;
const MAX_REPORTED_ERRORS = 8;

/** Everything the human decided or wrote is a legitimate source of values for the improved text. */
function allowedSources(request: ImproveRequest): string[] {
  const { original } = request;
  return [
    original.title,
    original.story,
    ...original.acceptanceCriteria.map((criterion) => criterion.text),
    ...(original.context === undefined ? [] : [original.context]),
    ...request.questions.flatMap((question) => [question.answer, question.comment]),
    ...request.assumptions.flatMap((assumption) => [
      assumption.decision === "confirmed" ? assumption.statement : undefined,
      assumption.comment,
    ]),
  ].filter((value): value is string => value !== undefined);
}

function improvedParts(response: ImproveCompleted): InventionPart[] {
  return [
    { where: "title", text: response.title, isTitle: true },
    { where: "story", text: response.story },
    ...response.acceptanceCriteria.map((criterion) => ({
      where: `acceptance criterion ${criterion.id}`,
      text: criterion.text,
    })),
  ];
}

/** Checks the improved story against what the human decided: traced changes, open items and no invented values. */
export function improveErrors(response: ImproveCompleted, request: ImproveRequest): string[] {
  const errors: string[] = [];
  const { original } = request;

  const originalText = new Map<string, string>([
    ["title", original.title],
    ["story", original.story],
    ...original.acceptanceCriteria.map((criterion): [string, string] => [criterion.id, criterion.text]),
  ]);
  const improvedText = new Map<string, string>([
    ["title", response.title],
    ["story", response.story],
    ...response.acceptanceCriteria.map((criterion): [string, string] => [criterion.id, criterion.text]),
  ]);

  const originalIds = original.acceptanceCriteria.map((criterion) => criterion.id);
  for (const id of originalIds) {
    if (!improvedText.has(id)) {
      errors.push(`Acceptance criterion ${id} is missing: return every original criterion with its id.`);
    }
  }
  for (const criterion of response.acceptanceCriteria) {
    if (!originalIds.includes(criterion.id)) {
      errors.push(
        `Acceptance criterion ${criterion.id} does not exist in the original: do not add criteria, put the information in an existing one.`,
      );
    }
  }

  const questions = new Map(request.questions.map((question) => [question.id, question]));
  const assumptions = new Map(request.assumptions.map((assumption) => [assumption.id, assumption]));

  response.changes.forEach((change, index) => {
    const label = `Change ${index + 1} (${change.kind} on ${change.targetRef})`;
    const before = originalText.get(change.targetRef);
    if (before === undefined) {
      errors.push(`${label}: targetRef must be "title", "story" or an original acceptance criterion id.`);
    } else {
      if (!normalizeForQuote(before).includes(normalizeForQuote(change.before))) {
        errors.push(`${label}: "before" is not found verbatim in the original ${change.targetRef}.`);
      }
      const after = improvedText.get(change.targetRef);
      if (after !== undefined && !normalizeForQuote(after).includes(normalizeForQuote(change.after))) {
        errors.push(`${label}: "after" is not found verbatim in the improved ${change.targetRef}.`);
      }
    }

    if (change.kind === "answer") {
      const question = questions.get(change.sourceId);
      if (question === undefined) {
        errors.push(`${label} cites question ${change.sourceId}, which does not exist in the input.`);
      } else if (question.state !== "answered") {
        errors.push(`${label} cites question ${change.sourceId}, but the human did not answer it. Keep it as an open item.`);
      }
    }
    if (change.kind === "assumption") {
      const assumption = assumptions.get(change.sourceId);
      if (assumption === undefined) {
        errors.push(`${label} cites assumption ${change.sourceId}, which does not exist in the input.`);
      } else if (assumption.decision !== "confirmed") {
        errors.push(`${label} cites assumption ${change.sourceId}, but the human did not confirm it.`);
      }
    }
  });

  const explained = new Set(response.changes.map((change) => change.targetRef));
  for (const [ref, before] of originalText) {
    const after = improvedText.get(ref);
    if (after !== undefined && normalizeForQuote(after) !== normalizeForQuote(before) && !explained.has(ref)) {
      errors.push(`The ${ref} text was modified but no change explains it. Add a change for it or keep the original text.`);
    }
  }

  const openIds = new Set(response.openItems.map((item) => item.sourceId));
  for (const item of response.openItems) {
    if (!questions.has(item.sourceId) && !assumptions.has(item.sourceId)) {
      errors.push(`Open item cites ${item.sourceId}, which is not a question or an assumption of the input.`);
    }
  }
  for (const question of request.questions) {
    if (question.state !== "answered" && !openIds.has(question.id)) {
      const reason = question.state === "unanswered" ? "unanswered" : "marked not applicable";
      errors.push(`Question ${question.id} is ${reason} and must appear in openItems.`);
    }
  }

  for (const invented of findInventedValues(improvedParts(response), allowedSources(request))) {
    const kind = invented.kind === "number" ? "number" : "name";
    errors.push(
      `The improved ${invented.where} contains the ${kind} "${invented.token}", which is not in the original story, criteria, context or the human answers. Remove it.`,
    );
  }
  return errors;
}

export function parseImproveOutput(
  content: string,
  request: ImproveRequest,
  meta: ResponseMeta,
): Parsed<ImproveCompleted> {
  const raw = extractJson(content);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ["The reply is not a single valid JSON object."] };
  }
  const output = raw as Record<string, unknown>;

  const unexpected = Object.keys(output).filter((key) => !(OUTPUT_KEYS as readonly string[]).includes(key));
  if (unexpected.length > 0) {
    return { ok: false, errors: [`Unexpected keys: ${unexpected.join(", ")}. Use only the specified keys.`] };
  }

  const parsed = ImproveCompletedSchema.safeParse({
    status: "completed",
    contractVersion: CONTRACT_VERSION,
    reviewStatus: "proposed",
    title: output["title"],
    story: output["story"],
    acceptanceCriteria: dropNulls(output["acceptanceCriteria"]),
    changes: dropNulls(output["changes"] ?? []),
    openItems: dropNulls(output["openItems"] ?? []),
    meta,
  });
  if (!parsed.success) {
    const errors = parsed.error.issues
      .slice(0, MAX_REPORTED_ERRORS)
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
    return { ok: false, errors };
  }

  const errors = improveErrors(parsed.data, request);
  if (errors.length > 0) return { ok: false, errors: errors.slice(0, MAX_REPORTED_ERRORS) };
  return { ok: true, value: parsed.data };
}
