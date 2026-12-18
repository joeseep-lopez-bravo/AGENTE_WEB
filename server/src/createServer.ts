import { CONTRACT_VERSION, type ErrorCode } from "@hackaton/qa-agent";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { consoleAccessLog, type AccessLogger } from "./accessLog.js";
import type { AppConfig } from "./appConfig.js";
import { DEFAULT_BODY_LIMIT_BYTES } from "./bodyLimits.js";
import { createLimiter } from "./concurrencyLimiter.js";
import { contractFailure, messages } from "./contractFailure.js";
import { registerOperationRoutes, type FailureDetail } from "./operationRoutes.js";
import { buildModelCatalog } from "./models.js";
import type { ContractResponse, ImproveFn, ReviewFn, VerifyFn } from "./ports.js";
import { registerRunRoutes } from "./runs/routes.js";
import type { RunsService } from "./runs/runsService.js";
import { SECURITY_HEADERS, isApiPath, pathnameOf, registerSecurityHeaders } from "./securityHeaders.js";
import { deriveServerTimeouts } from "./timeouts.js";

export interface CreateServerOptions {
  /** The agent operations, injected so tests use fakes and never reach the network. */
  readonly review: ReviewFn;
  readonly improve: ImproveFn;
  readonly verify: VerifyFn;
  readonly config: AppConfig;
  readonly accessLog?: AccessLogger;
  /**
   * Opt-in diagnostics for the operator's terminal: receives the real reason of a failed operation (for example the
   * contract rules a model reply broke). It can contain text taken from the story, so it is off unless asked for.
   */
  readonly failureDetailLog?: (detail: FailureDetail) => void;
  /**
   * Host names the server answers to (no port). Set it when bound to loopback: a web page the user visits
   * could otherwise point its own domain at 127.0.0.1 (DNS rebinding) and use the API as same-origin.
   * Leave it unset for a deliberate non-loopback bind, where the names are not known.
   */
  readonly allowedHosts?: readonly string[];
  /**
   * Web execution of test cases (X-18). Absent: the `/api/runs` routes do not exist. The server initializes it
   * (creates its temporary folder) and disposes it (stops the active run, deletes the folders) when it closes.
   */
  readonly runs?: RunsService;
}

const hasFileExtension = (pathname: string): boolean => (pathname.split("/").pop() ?? "").includes(".");

/** Maps framework errors (body too large, wrong media type, bad JSON, bad address) to contract failures. */
function handleError(error: FastifyError) {
  const status = typeof error.statusCode === "number" ? error.statusCode : 500;
  if (status === 413) return { status, body: contractFailure("input_invalid", messages.bodyTooLarge, false) };
  if (status === 415) {
    return { status, body: contractFailure("input_invalid", messages.unsupportedMediaType, false) };
  }
  if (error.code === "FST_ERR_BAD_URL") {
    return { status: 400, body: contractFailure("input_invalid", messages.badAddress, false) };
  }
  if (status >= 400 && status < 500) {
    return { status: 400, body: contractFailure("input_invalid", messages.malformedBody, false) };
  }
  return { status: 500, body: contractFailure("internal_error", messages.internal, false) };
}

export async function createServer(options: CreateServerOptions): Promise<FastifyInstance> {
  const { review, improve, verify, config } = options;
  const accessLog = options.accessLog ?? consoleAccessLog;
  const hasStaticSite = config.webDistDir !== null;

  // Fastify's own logger is off: its request lines are not under this module's control. `frameworkErrors`
  // covers errors raised before routing (a malformed address), which never reach the error handler below.
  // Default limit for every route without its own; the operation routes set theirs in `bodyLimits.ts`.
  const app = Fastify({
    logger: false,
    bodyLimit: DEFAULT_BODY_LIMIT_BYTES,
    ...deriveServerTimeouts(config.icaTimeoutMs),
    frameworkErrors: (error: FastifyError, _request: FastifyRequest, reply: FastifyReply) => {
      const { status, body } = handleError(error);
      // The onSend hook that adds these headers does not run for errors raised before routing.
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) reply.header(name, value);
      return reply.header("Cache-Control", "no-store").code(status).send(body);
    },
  });

  registerSecurityHeaders(app);

  if (options.allowedHosts !== undefined) {
    const allowedHosts = new Set(options.allowedHosts.map((host) => host.toLowerCase()));
    app.addHook("onRequest", async (request, reply) => {
      if (!allowedHosts.has(request.hostname.toLowerCase())) {
        return reply.code(403).send(contractFailure("input_invalid", messages.hostNotAllowed, false));
      }
    });
  }
  // Fastify also parses text/plain by default. This API takes JSON only: anything else is a 415.
  app.removeContentTypeParser("text/plain");

  // A browser marks where a request comes from. The API is for this application's own page only, so a request
  // from another site, or even another local port, is refused. Clients that send no mark (curl, the smoke check) pass.
  app.addHook("onRequest", async (request, reply) => {
    const site = request.headers["sec-fetch-site"];
    if (isApiPath(pathnameOf(request.url)) && site !== undefined && site !== "same-origin" && site !== "none") {
      return reply.code(403).send(contractFailure("input_invalid", messages.originNotAllowed, false));
    }
  });

  const outcomes = new WeakMap<FastifyRequest, { status: ContractResponse["status"]; errorCode?: ErrorCode }>();
  app.addHook("onResponse", async (request, reply) => {
    const outcome = outcomes.get(request);
    // A run id is a capability: whoever has it can read that run. Run routes are logged by pattern, never by id.
    const runPattern = request.routeOptions.url;
    const path = runPattern?.startsWith("/api/runs") === true ? runPattern : pathnameOf(request.url);
    accessLog({
      method: request.method,
      path,
      statusCode: reply.statusCode,
      durationMs: Math.round(reply.elapsedTime),
      ...(outcome === undefined ? {} : { reviewStatus: outcome.status }),
      ...(outcome?.errorCode === undefined ? {} : { errorCode: outcome.errorCode }),
    });
  });

  app.setErrorHandler((error: FastifyError, _request, reply) => {
    const { status, body } = handleError(error);
    return reply.code(status).send(body);
  });

  if (config.webDistDir !== null) {
    await app.register(fastifyStatic, { root: config.webDistDir });
  }

  app.get("/api/health", async () => ({ status: "ok", model: config.model, contractVersion: CONTRACT_VERSION }));

  const modelCatalog = buildModelCatalog(config.model, config.selectableModels);
  app.get("/api/models", async () => modelCatalog);

  const inFlight = new Set<AbortController>();
  registerOperationRoutes(
    app,
    { review, improve, verify },
    {
      // One limiter for all three operations: each is a paid ICA generation.
      limiter: createLimiter(config.maxConcurrentReviews),
      selectableModels: config.selectableModels,
      inFlight,
      ...(options.failureDetailLog === undefined ? {} : { logFailureDetail: options.failureDetailLog }),
      recordOutcome: (request, status, errorCode) =>
        outcomes.set(request, errorCode === undefined ? { status } : { status, errorCode }),
    },
  );

  // Stop the paid ICA calls of every operation in flight before the server waits for them to end.
  app.addHook("preClose", async () => {
    for (const controller of inFlight) controller.abort();
  });

  if (options.runs !== undefined) {
    const runs = options.runs;
    await runs.init();
    registerRunRoutes(app, runs, { selectableModels: config.selectableModels });
    // Stops the active run (and closes its browser) and deletes the temporary folders.
    app.addHook("onClose", async () => runs.dispose());
  }

  app.setNotFoundHandler((request, reply) => {
    const pathname = pathnameOf(request.url);
    if (isApiPath(pathname)) {
      return reply.code(404).send(contractFailure("input_invalid", messages.notFound, false));
    }
    const isPageRequest = request.method === "GET" || request.method === "HEAD";
    if (hasStaticSite && isPageRequest && !hasFileExtension(pathname)) {
      // Single-page app: client-side routes load the same page. A missing asset stays a 404.
      return reply.sendFile("index.html");
    }
    return reply.code(404).type("text/plain; charset=utf-8").send("No encontrado");
  });

  return app;
}
