import {
  ReviewRequestSchema,
  type ReviewRequest,
} from "@contract";

/** Provisional limits (W-02). Characters are counted as the string `length`. */
export const INPUT_LIMITS = {
  title: 200,
  story: 2000,
  criterion: 500,
  maxCriteria: 20,
  context: 4000,
} as const;

/**
 * Technical ceiling for the context once the answers of a review round are appended. The
 * form field keeps its own 4000-character limit; answers are not typed there, so they are
 * not held to it. This only keeps the request far inside the server body limit (256 KB)
 * and the model input.
 */
export const CLARIFIED_CONTEXT_LIMIT = 50_000;

export interface ValidationOptions {
  readonly contextLimit?: number;
}

export type ResultLanguage = "es" | "en";

/**
 * A criterion in the form. `key` is a stable identity for rendering and
 * validation; the contract id (`AC-n`) is derived from the position, so ids are
 * always consecutive and never stale after a removal.
 */
export interface CriterionDraft {
  readonly key: number;
  readonly text: string;
}

export interface RequestDraft {
  readonly title: string;
  readonly story: string;
  readonly criteria: readonly CriterionDraft[];
  readonly context: string;
  readonly language: ResultLanguage;
  /** Next criterion key to hand out. Keys are never reused. */
  readonly nextCriterionKey: number;
}

export type InputErrorField =
  | { readonly kind: "title" }
  | { readonly kind: "story" }
  | { readonly kind: "context" }
  | { readonly kind: "criteria" }
  | { readonly kind: "criterion"; readonly key: number };

export type InputErrorCode = "required" | "too_long" | "too_many";

export interface InputError {
  readonly field: InputErrorField;
  readonly code: InputErrorCode;
  /** Spanish, ready to show next to the field. */
  readonly message: string;
}

export type DraftToRequestResult =
  | { readonly ok: true; readonly request: ReviewRequest }
  | { readonly ok: false; readonly errors: readonly InputError[] };

export function emptyDraft(): RequestDraft {
  return {
    title: "",
    story: "",
    criteria: [],
    context: "",
    language: "es",
    nextCriterionKey: 1,
  };
}

/** Contract id of the criterion at a zero-based position: 0 -> AC-1. */
export function criterionIdAt(index: number): string {
  return `AC-${index + 1}`;
}

export function addCriterion(draft: RequestDraft, text = ""): RequestDraft {
  if (draft.criteria.length >= INPUT_LIMITS.maxCriteria) {
    return draft;
  }
  return {
    ...draft,
    criteria: [...draft.criteria, { key: draft.nextCriterionKey, text }],
    nextCriterionKey: draft.nextCriterionKey + 1,
  };
}

export function updateCriterion(draft: RequestDraft, key: number, text: string): RequestDraft {
  return {
    ...draft,
    criteria: draft.criteria.map((criterion) =>
      criterion.key === key ? { ...criterion, text } : criterion,
    ),
  };
}

export function removeCriterion(draft: RequestDraft, key: number): RequestDraft {
  return { ...draft, criteria: draft.criteria.filter((criterion) => criterion.key !== key) };
}

function tooLong(label: string, limit: number): string {
  return `${label} supera el máximo de ${limit} caracteres.`;
}

export function validateDraft(draft: RequestDraft, options: ValidationOptions = {}): InputError[] {
  const errors: InputError[] = [];
  const contextLimit = options.contextLimit ?? INPUT_LIMITS.context;

  if (draft.title.trim().length === 0) {
    errors.push({ field: { kind: "title" }, code: "required", message: "El título es obligatorio." });
  } else if (draft.title.length > INPUT_LIMITS.title) {
    errors.push({
      field: { kind: "title" },
      code: "too_long",
      message: tooLong("El título", INPUT_LIMITS.title),
    });
  }

  if (draft.story.trim().length === 0) {
    errors.push({ field: { kind: "story" }, code: "required", message: "La historia es obligatoria." });
  } else if (draft.story.length > INPUT_LIMITS.story) {
    errors.push({
      field: { kind: "story" },
      code: "too_long",
      message: tooLong("La historia", INPUT_LIMITS.story),
    });
  }

  if (draft.criteria.length > INPUT_LIMITS.maxCriteria) {
    errors.push({
      field: { kind: "criteria" },
      code: "too_many",
      message: `Se permiten como máximo ${INPUT_LIMITS.maxCriteria} criterios de aceptación.`,
    });
  }

  draft.criteria.forEach((criterion, index) => {
    const label = `El criterio ${criterionIdAt(index)}`;
    if (criterion.text.trim().length === 0) {
      errors.push({
        field: { kind: "criterion", key: criterion.key },
        code: "required",
        message: `${label} está vacío. Escriba el criterio o elimínelo.`,
      });
    } else if (criterion.text.length > INPUT_LIMITS.criterion) {
      errors.push({
        field: { kind: "criterion", key: criterion.key },
        code: "too_long",
        message: tooLong(label, INPUT_LIMITS.criterion),
      });
    }
  });

  if (draft.context.length > contextLimit) {
    errors.push({
      field: { kind: "context" },
      code: "too_long",
      message: tooLong("El contexto", contextLimit),
    });
  }

  return errors;
}

export function isDraftValid(draft: RequestDraft): boolean {
  return validateDraft(draft).length === 0;
}

/** Builds the contract request. Data is always declared synthetic (W-03). */
export function draftToRequest(draft: RequestDraft, options: ValidationOptions = {}): DraftToRequestResult {
  const errors = validateDraft(draft, options);
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  const context = draft.context.trim();
  const request = ReviewRequestSchema.parse({
    title: draft.title.trim(),
    story: draft.story.trim(),
    acceptanceCriteria: draft.criteria.map((criterion, index) => ({
      id: criterionIdAt(index),
      text: criterion.text.trim(),
    })),
    ...(context.length > 0 ? { context } : {}),
    language: draft.language,
    dataAuthorization: { classification: "synthetic" },
  });
  return { ok: true, request };
}

/** Loads a request into the form. Criterion ids are re-derived from position. */
export function requestToDraft(request: ReviewRequest): RequestDraft {
  return {
    title: request.title,
    story: request.story,
    criteria: request.acceptanceCriteria.map((criterion, index) => ({
      key: index + 1,
      text: criterion.text,
    })),
    context: request.context ?? "",
    language: request.language,
    nextCriterionKey: request.acceptanceCriteria.length + 1,
  };
}

export type ImportRequestResult =
  | { readonly ok: true; readonly draft: RequestDraft; /** The "Escribir los casos en Gherkin" box the file asks for, when it says so. */ readonly gherkin?: boolean }
  | { readonly ok: false; readonly message: string };

/**
 * Parses a request file in the CLI format (W-05). The file is untrusted: it must
 * be valid JSON that satisfies the request schema, and it must declare synthetic
 * data because authorized data is not offered in the interface. A `gherkin` boolean
 * (G-01) is read apart: the contract allows it only in a cases request, and the form
 * keeps it as the box of the session.
 */
export function importRequestJson(rawText: string): ImportRequestResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, message: "El archivo no es un JSON válido." };
  }
  let gherkin: boolean | undefined;
  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && "gherkin" in parsed) {
    const { gherkin: flag, ...rest } = parsed as Record<string, unknown>;
    if (typeof flag !== "boolean") {
      return { ok: false, message: "El archivo no tiene el formato de solicitud esperado." };
    }
    gherkin = flag;
    parsed = rest;
  }
  const result = ReviewRequestSchema.safeParse(parsed);
  if (!result.success) {
    return { ok: false, message: "El archivo no tiene el formato de solicitud esperado." };
  }
  if (result.data.dataAuthorization.classification !== "synthetic") {
    return {
      ok: false,
      message: "Solo se admiten datos sintéticos. El archivo declara otra clasificación.",
    };
  }
  return { ok: true, draft: requestToDraft(result.data), ...(gherkin === undefined ? {} : { gherkin }) };
}
