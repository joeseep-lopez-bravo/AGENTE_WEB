import type { FastifyInstance } from "fastify";
import { checkUrl } from "../browser/hostGuard.js";
import { contractFailure } from "../contractFailure.js";
import { describeInvalidRequest } from "../operationRoutes.js";
import { modelNotAvailableMessage } from "../models.js";
import { OPERATION_BODY_LIMIT_BYTES } from "../bodyLimits.js";
import { parseCreateRun } from "./runRequest.js";
import type { RunsService } from "./runsService.js";

export const runMessages = {
  notFound: "La ejecución solicitada no existe o ya no está disponible.",
  busy: "Ya hay una ejecución en curso. Espere a que termine, o cancélela, e inténtelo de nuevo.",
  internal: "No se pudo iniciar la ejecución por un error interno del servicio.",
} as const;

export interface RunRouteDeps {
  /** Models a request may name. Anything else is refused with a 400 before anything is opened. */
  readonly selectableModels: readonly string[];
}

/**
 * The execution routes (X-18). Order of POST /api/runs: validate the body (400), validate the model (400), check the
 * site against the allowlist and its DNS answer (400), take the single slot (409), and only then start the run in
 * the background (202). Nothing is launched before every check passed.
 */
export function registerRunRoutes(app: FastifyInstance, runs: RunsService, deps: RunRouteDeps): void {
  // Registered as a static path: it wins over `/api/runs/:id`.
  app.get("/api/runs/config", async () => runs.config());

  app.post("/api/runs", { bodyLimit: OPERATION_BODY_LIMIT_BYTES }, async (request, reply) => {
    const parsed = parseCreateRun(request.body);
    if (!parsed.ok) {
      return reply.code(400).send(contractFailure("input_invalid", describeInvalidRequest(parsed.issues), false));
    }
    const input = parsed.data;

    if (input.model !== undefined && !deps.selectableModels.includes(input.model)) {
      return reply.code(400).send(contractFailure("input_invalid", modelNotAvailableMessage(input.model, deps.selectableModels), false));
    }

    const verdict = await checkUrl(input.baseUrl, runs.allowed, runs.resolver);
    if (!verdict.ok) {
      return reply.code(400).send(contractFailure("input_invalid", verdict.message, false));
    }

    try {
      const created = await runs.create(input, verdict.url.href);
      if (!created.ok) return reply.code(409).send(contractFailure("input_invalid", runMessages.busy, true));
      return reply.code(202).send({ runId: created.runId, status: "running" });
    } catch {
      return reply.code(500).send(contractFailure("internal_error", runMessages.internal, false));
    }
  });

  app.get<{ Params: { id: string } }>("/api/runs/:id", async (request, reply) => {
    const snapshot = runs.get(request.params.id);
    if (snapshot === undefined) return reply.code(404).send(contractFailure("input_invalid", runMessages.notFound, false));
    return snapshot;
  });

  app.delete<{ Params: { id: string } }>("/api/runs/:id", async (request, reply) => {
    const snapshot = await runs.cancel(request.params.id);
    if (snapshot === undefined) return reply.code(404).send(contractFailure("input_invalid", runMessages.notFound, false));
    return snapshot;
  });

  app.get<{ Params: { id: string; file: string } }>("/api/runs/:id/evidence/:file", async (request, reply) => {
    const bytes = await runs.evidence(request.params.id, request.params.file);
    if (bytes === undefined) return reply.code(404).send(contractFailure("input_invalid", runMessages.notFound, false));
    // `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` are added to every API response by the hooks.
    // Images are written by the driver as JPEG and only that extension is served; the content type never comes from the file.
    return reply.type("image/jpeg").send(bytes);
  });
}
