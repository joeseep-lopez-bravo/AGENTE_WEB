import type { ImproveRequest, ReviewRequest, VerifyRequest } from "@contract";

/** One model the server lets the person pick. The browser never adds to this list. */
export interface ModelOption {
  readonly id: string;
  readonly label: string;
  /** True only for a model the project evaluated with its quality set. */
  readonly validated: boolean;
}

/** What `GET /api/models` answers. `default` is the model the server uses when a request names none. */
export interface ModelCatalog {
  readonly default: string;
  readonly models: readonly ModelOption[];
}

/** One short line shown under the selector when a model that was not evaluated is chosen (AC-M7). */
export const UNVALIDATED_MODEL_HINT =
  "Este modelo no se evaluó con el conjunto de calidad del proyecto: revise sus resultados con más cuidado.";

/** The selector is useful only when there is something to choose from (AC-M6). */
export function hasModelChoice(catalog: ModelCatalog | null): catalog is ModelCatalog {
  return catalog !== null && catalog.models.length >= 2;
}

/** The text of one option: its label, plus whether it is the default and whether it was evaluated. */
export function modelOptionLabel(catalog: ModelCatalog, option: ModelOption): string {
  const marks = [
    ...(option.id === catalog.default ? ["(predeterminado)"] : []),
    ...(option.validated ? [] : ["(sin validar)"]),
  ];
  return [option.label, ...marks].join(" ");
}

/** The label of a listed model, else its id: a response may come from a model the list no longer has. */
export function modelDisplayName(catalog: ModelCatalog | null, id: string): string {
  return catalog?.models.find((option) => option.id === id)?.label ?? id;
}

/**
 * The model a request must name: the chosen one, unless there is no choice, no catalog or it is the
 * default. Absent means the server default.
 */
export function modelToSend(catalog: ModelCatalog | null, selected: string | null): string | undefined {
  if (catalog === null || selected === null || selected === catalog.default) {
    return undefined;
  }
  return selected;
}

export function reviewRequestWithModel(request: ReviewRequest, model: string | undefined): ReviewRequest {
  return model === undefined ? request : { ...request, model };
}

/**
 * The Gherkin box (G-01): only the cases request carries it, and only when it is on, so with it off the request is exactly
 * the one that was sent before the option existed. A review or an analysis never carries it.
 */
export function reviewRequestWithGherkin(request: ReviewRequest, gherkin: boolean): ReviewRequest {
  return gherkin && request.mode === "cases" ? { ...request, gherkin: true } : request;
}

export function improveRequestWithModel(request: ImproveRequest, model: string | undefined): ImproveRequest {
  return model === undefined ? request : { ...request, original: reviewRequestWithModel(request.original, model) };
}

export function verifyRequestWithModel(request: VerifyRequest, model: string | undefined): VerifyRequest {
  return model === undefined ? request : { ...request, original: reviewRequestWithModel(request.original, model) };
}
