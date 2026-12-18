import {
  ImproveRequestSchema,
  ImproveResponseSchema,
  ReviewRequestSchema,
  ReviewResponseSchema,
  VerifyRequestSchema,
  VerifyResponseSchema,
  type ErrorCode,
} from "@hackaton/qa-agent";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { abortWhenClientLeaves } from "./abortOnClientLeave.js";
import { OPERATION_BODY_LIMIT_BYTES } from "./bodyLimits.js";
import type { ConcurrencyLimiter } from "./concurrencyLimiter.js";
import {
  contractFailure,
  improveMessages,
  messages,
  reviewMessages,
  sanitizeFailure,
  verifyMessages,
  type FailedResponse,
  type OperationMessages,
} from "./contractFailure.js";
import type { ContractResponse, ImproveFn, OperationFn, ReviewFn, VerifyFn } from "./ports.js";
import { modelNotAvailableMessage } from "./models.js";

const MAX_REPORTED_ISSUES = 5;
const MAX_MESSAGE_LENGTH = 500;

export interface SchemaIssue {
  readonly path: PropertyKey[];
  readonly message: string;
  readonly code?: string;
  readonly keys?: readonly string[];
}

/** The slice of a zod schema this module needs, so the server does not depend on zod directly. */
interface SafeParser<T> {
  safeParse(
    input: unknown,
  ): { readonly success: true; readonly data: T } | { readonly success: false; readonly error: { readonly issues: readonly SchemaIssue[] } };
}

export interface FailureDetail {
  readonly path: string;
  readonly code: ErrorCode;
  /** The message the agent produced, before the server replaces it for the browser. */
  readonly message: string;
}

export interface OperationRouteDeps {
  readonly limiter: ConcurrencyLimiter;
  /** Models a request may name. Anything else is refused with a 400 before a slot is taken. */
  readonly selectableModels: readonly string[];
  /** Controllers of the operations in flight, so a shutdown can stop all of them. */
  readonly inFlight: Set<AbortController>;
  readonly recordOutcome: (
    request: FastifyRequest,
    status: ContractResponse["status"],
    errorCode?: ErrorCode,
  ) => void;
  /** Opt-in, for the operator's terminal only: the real reason of a failure. Never reaches the browser. */
  readonly logFailureDetail?: (detail: FailureDetail) => void;
}

export interface OperationAgents {
  readonly review: ReviewFn;
  readonly improve: ImproveFn;
  readonly verify: VerifyFn;
}

interface OperationSpec<TRequest, TResponse extends ContractResponse> {
  readonly path: string;
  readonly request: SafeParser<TRequest>;
  /** The model the request asks for, when it names one. */
  readonly requestedModel: (request: TRequest) => string | undefined;
  readonly response: SafeParser<TResponse>;
  readonly run: OperationFn<TResponse>;
  readonly messages: OperationMessages;
}

const MAX_KEY_LENGTH = 40;
const MAX_FAILURE_DETAIL_LENGTH = 1500;

/** Names of fields only, sanitized: a key name comes from the client, so it never carries anything but word characters. */
function safeKeyName(key: string): string {
  return key.replace(/[^\w.-]/g, "?").slice(0, MAX_KEY_LENGTH);
}

function describeIssue(issue: SchemaIssue): string {
  if (issue.code === "unrecognized_keys" && issue.keys !== undefined && issue.keys.length > 0) {
    const names = issue.keys.slice(0, MAX_REPORTED_ISSUES).map(safeKeyName).join(", ");
    const where = issue.path.length > 0 ? ` en ${issue.path.map(String).join(".")}` : "";
    return `el servidor no reconoce estos campos${where}: ${names}. Suele ocurrir cuando la aplicación y el servidor son de versiones distintas: detenga el servidor y arránquelo de nuevo con «npm start»`;
  }
  return `${issue.path.map(String).join(".") || "(raíz)"}: ${issue.message}`;
}

/** Field paths and rule names only: the submitted text is never echoed back. */
export function describeInvalidRequest(issues: readonly SchemaIssue[]): string {
  const fields = issues.slice(0, MAX_REPORTED_ISSUES).map(describeIssue);
  return `${messages.invalidRequest} ${fields.join("; ")}`.slice(0, MAX_MESSAGE_LENGTH);
}

/**
 * One POST route that runs an agent operation. Order matters:
 * 1. validate the request (400), including that its model is one the server offers, before anything is spent,
 * 2. take a slot (429),
 * 3. run the agent, which stops if the client disconnects, 4. validate the outgoing body.
 * HTTP 200 carries every agent outcome (completed, blocked or failed); the status code says only
 * whether the server could run the operation at all. All routes share one limiter and one in-flight set.
 */
function registerOperationRoute<TRequest, TResponse extends ContractResponse>(
  app: FastifyInstance,
  spec: OperationSpec<TRequest, TResponse>,
  deps: OperationRouteDeps,
): void {
  app.post(spec.path, { bodyLimit: OPERATION_BODY_LIMIT_BYTES }, async (request, reply) => {
    const parsedRequest = spec.request.safeParse(request.body);
    if (!parsedRequest.success) {
      return reply.code(400).send(
        contractFailure("input_invalid", describeInvalidRequest(parsedRequest.error.issues), false),
      );
    }

    const requestedModel = spec.requestedModel(parsedRequest.data);
    if (requestedModel !== undefined && !deps.selectableModels.includes(requestedModel)) {
      return reply.code(400).send(
        contractFailure("input_invalid", modelNotAvailableMessage(requestedModel, deps.selectableModels), false),
      );
    }
    const release = deps.limiter.tryAcquire();
    if (release === null) {
      return reply.code(429).send(contractFailure("ica_unavailable", spec.messages.busy, true));
    }

    const controller = new AbortController();
    deps.inFlight.add(controller);
    const stopWatching = abortWhenClientLeaves(reply.raw, controller);

    let response: TResponse | FailedResponse;
    let httpStatus = 200;
    try {
      const result = await spec.run(request.body, { signal: controller.signal });
      const checked = spec.response.safeParse(result);
      if (checked.success) {
        if (checked.data.status === "failed") {
          deps.logFailureDetail?.({
            path: spec.path,
            code: checked.data.error.code,
            message: checked.data.error.message.slice(0, MAX_FAILURE_DETAIL_LENGTH),
          });
        }
        response = sanitizeFailure(checked.data, spec.messages.internal);
      } else {
        // Safety net: nothing that violates the contract, or carries extra data, ever leaves the server.
        httpStatus = 500;
        response = contractFailure("internal_error", spec.messages.internal, false);
      }
    } catch {
      httpStatus = 500;
      response = contractFailure("internal_error", spec.messages.internal, false);
    } finally {
      stopWatching();
      deps.inFlight.delete(controller);
      release();
    }

    deps.recordOutcome(request, response.status, response.status === "failed" ? response.error.code : undefined);
    return reply.code(httpStatus).send(response);
  });
}

/** POST /api/review, /api/improve and /api/verify. */
export function registerOperationRoutes(app: FastifyInstance, agents: OperationAgents, deps: OperationRouteDeps): void {
  registerOperationRoute(
    app,
    {
      path: "/api/review",
      request: ReviewRequestSchema,
      requestedModel: (request) => request.model,
      response: ReviewResponseSchema,
      run: agents.review,
      messages: reviewMessages,
    },
    deps,
  );
  registerOperationRoute(
    app,
    {
      path: "/api/improve",
      request: ImproveRequestSchema,
      requestedModel: (request) => request.original.model,
      response: ImproveResponseSchema,
      run: agents.improve,
      messages: improveMessages,
    },
    deps,
  );
  registerOperationRoute(
    app,
    {
      path: "/api/verify",
      request: VerifyRequestSchema,
      requestedModel: (request) => request.original.model,
      response: VerifyResponseSchema,
      run: agents.verify,
      messages: verifyMessages,
    },
    deps,
  );
}
