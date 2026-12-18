import { isValidModelId } from "@contract";
import { z } from "zod";
import type { ModelCatalogService } from "../application/ports";
import type { ModelCatalog } from "../domain/models";

/** Same origin as the page, like the review endpoints. */
export const MODELS_ENDPOINT = "/api/models";

const ModelOptionSchema = z.strictObject({
  id: z.string().refine(isValidModelId),
  label: z.string().min(1).max(200),
  validated: z.boolean(),
});

/** Strict on purpose: a list the interface does not fully understand is not offered. */
const ModelCatalogSchema = z
  .strictObject({
    default: z.string().refine(isValidModelId),
    models: z.array(ModelOptionSchema).min(1).max(50),
  })
  .refine(
    (catalog) =>
      catalog.models.some((model) => model.id === catalog.default) &&
      new Set(catalog.models.map((model) => model.id)).size === catalog.models.length,
  );

export interface RestModelCatalogOptions {
  /** Defaults to the global `fetch`. Injected in tests. */
  readonly fetch?: typeof fetch;
  readonly endpoint?: string;
}

/**
 * REST implementation of the `ModelCatalogService` port. Any failure (network, abort, a status other than 200,
 * a body that is not JSON or not the expected shape) gives `null`: the person then gets no selector and the
 * server default, and nothing is blocked.
 */
export function createRestModelCatalog(options: RestModelCatalogOptions = {}): ModelCatalogService {
  const endpoint = options.endpoint ?? MODELS_ENDPOINT;
  return {
    async loadModels(signal) {
      try {
        // Resolved per call so a test (or a polyfill) installed after import is honored.
        const fetchImpl = options.fetch ?? fetch;
        const response = await fetchImpl(endpoint, {
          method: "GET",
          headers: { Accept: "application/json" },
          signal,
          credentials: "omit",
          cache: "no-store",
        });
        if (response.status !== 200) {
          return null;
        }
        const parsed = ModelCatalogSchema.safeParse((await response.json()) as unknown);
        return parsed.success ? (parsed.data satisfies ModelCatalog) : null;
      } catch {
        return null;
      }
    },
  };
}
