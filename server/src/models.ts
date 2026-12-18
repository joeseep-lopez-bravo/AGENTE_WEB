import { VALIDATED_MODELS } from "@hackaton/qa-agent";

export interface ModelOption {
  readonly id: string;
  readonly label: string;
  /** True only for the models of the phase 2 evaluation. */
  readonly validated: boolean;
}

export interface ModelCatalog {
  readonly default: string;
  readonly models: readonly ModelOption[];
}

const MODEL_LABELS: ReadonlyMap<string, string> = new Map([
  ["gpt-6.1-terra", "GPT-6.1 Terra"],
  ["claude-sonnet-5-5", "Claude Sonnet 5.5"],
]);

const MAX_NAMED_MODEL_LENGTH = 60;

/** The answer of GET /api/models. It is built from the server's own list, never from anything a client sent. */
export function buildModelCatalog(defaultModel: string, selectableModels: readonly string[]): ModelCatalog {
  const validated: readonly string[] = VALIDATED_MODELS;
  return {
    default: defaultModel,
    models: selectableModels.map((id) => ({
      id,
      label: MODEL_LABELS.get(id) ?? id,
      validated: validated.includes(id),
    })),
  };
}

/** The model name as the client wrote it, reduced to word characters so it can be shown back without risk. */
function sanitizedModelName(model: string): string {
  return model.replace(/\W/g, "?").slice(0, MAX_NAMED_MODEL_LENGTH);
}

export function modelNotAvailableMessage(model: string, selectableModels: readonly string[]): string {
  return `El modelo «${sanitizedModelName(model)}» no está disponible. Modelos permitidos: ${selectableModels.join(", ")}.`;
}
