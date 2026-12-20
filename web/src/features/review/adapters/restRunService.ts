import { FailedResponseSchema } from "@contract";
import type { RunService } from "../application/ports";
import {
  RUN_ID_PATTERN,
  RunConfigSchema,
  RunSnapshotSchema,
  StartRunAcceptedSchema,
  type GetRunOutcome,
  type StartRunOutcome,
} from "../domain/execution";
import { MAX_EVIDENCE_IMAGE_BYTES, type EvidenceImageOutcome } from "../domain/executionHtmlReport";

/** Same origin as the page, like every other endpoint. */
export const RUNS_ENDPOINT = "/api/runs";

const EVIDENCE_FILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}\.(jpg|png)$/;
const MAX_SERVER_MESSAGE_LENGTH = 500;

export interface RestRunServiceOptions {
  /** Defaults to the global `fetch`. Injected in tests. */
  readonly fetch?: typeof fetch;
  readonly endpoint?: string;
}

function isAbortError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";
}

/** Base64 in chunks: one `String.fromCharCode(...bytes)` over a whole image would overflow the call stack. */
export function toBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK));
  }
  return btoa(binary);
}

/**
 * REST implementation of the `RunService` port against the server's `/api/runs` routes. Every body is untrusted:
 * it is parsed with a strict schema (the run result with the agent's own) and anything that does not fit is an
 * `invalid_response`, never something the screen shows. Test data values go out in the body of the start request
 * and nowhere else; no cookies, no HTTP cache.
 */
export function createRestRunService(options: RestRunServiceOptions = {}): RunService {
  const endpoint = options.endpoint ?? RUNS_ENDPOINT;

  const send = (path: string, init: RequestInit, signal: AbortSignal) =>
    // Resolved per call so a test (or a polyfill) installed after import is honored.
    (options.fetch ?? fetch)(`${endpoint}${path}`, {
      ...init,
      headers: { Accept: "application/json", ...(init.body === undefined ? {} : { "Content-Type": "application/json" }) },
      signal,
      credentials: "omit",
      cache: "no-store",
    });

  async function readSnapshot(response: Response, runId: string): Promise<GetRunOutcome> {
    if (response.status === 404) {
      return { ok: false, kind: "not_found" };
    }
    if (response.status !== 200) {
      return { ok: false, kind: "invalid_response" };
    }
    const parsed = RunSnapshotSchema.safeParse((await response.json()) as unknown);
    // A snapshot of another run would put someone else's results on this screen.
    return parsed.success && parsed.data.runId === runId ? { ok: true, run: parsed.data } : { ok: false, kind: "invalid_response" };
  }

  async function snapshotCall(method: "GET" | "DELETE", runId: string, signal: AbortSignal): Promise<GetRunOutcome> {
    if (!RUN_ID_PATTERN.test(runId)) {
      return { ok: false, kind: "invalid_response" };
    }
    try {
      return await readSnapshot(await send(`/${runId}`, { method }, signal), runId);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      // A network error and a body that is not JSON look the same from here: the server cannot be read.
      return { ok: false, kind: "unreachable" };
    }
  }

  return {
    async getConfig(signal) {
      try {
        const response = await send("/config", { method: "GET" }, signal);
        if (response.status !== 200) {
          return null;
        }
        const parsed = RunConfigSchema.safeParse((await response.json()) as unknown);
        return parsed.success ? parsed.data : null;
      } catch {
        return null;
      }
    },

    async startRun(request, signal): Promise<StartRunOutcome> {
      try {
        const response = await send("", { method: "POST", body: JSON.stringify(request) }, signal);
        const body = (await response.json()) as unknown;
        if (response.status === 202) {
          const accepted = StartRunAcceptedSchema.safeParse(body);
          return accepted.success ? { ok: true, runId: accepted.data.runId } : { ok: false, kind: "invalid_response" };
        }
        // Every refusal is a contract failure whose message is already in Spanish and names no value.
        const failure = FailedResponseSchema.safeParse(body);
        return failure.success
          ? { ok: false, kind: "rejected", status: response.status, message: failure.data.error.message.slice(0, MAX_SERVER_MESSAGE_LENGTH) }
          : { ok: false, kind: "invalid_response" };
      } catch (error) {
        if (isAbortError(error)) {
          throw error;
        }
        return { ok: false, kind: "unreachable" };
      }
    },

    getRun: (runId, signal) => snapshotCall("GET", runId, signal),
    cancelRun: (runId, signal) => snapshotCall("DELETE", runId, signal),

    evidenceUrl(runId, file) {
      return RUN_ID_PATTERN.test(runId) && EVIDENCE_FILE_PATTERN.test(file) ? `${endpoint}/${runId}/evidence/${file}` : "";
    },

    async readEvidenceImage(runId, file, signal): Promise<EvidenceImageOutcome> {
      const url = RUN_ID_PATTERN.test(runId) && EVIDENCE_FILE_PATTERN.test(file) ? `${endpoint}/${runId}/evidence/${file}` : "";
      if (url === "") {
        return { ok: false };
      }
      try {
        const response = await (options.fetch ?? fetch)(url, { method: "GET", headers: { Accept: "image/jpeg" }, signal, credentials: "omit", cache: "no-store" });
        const contentType = (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
        if (response.status !== 200 || contentType !== "image/jpeg") {
          return { ok: false };
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        // Only a JPEG of a sane size goes into the report: the server serves nothing else from this route.
        if (bytes.length < 4 || bytes.length > MAX_EVIDENCE_IMAGE_BYTES || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
          return { ok: false };
        }
        return { ok: true, dataUri: `data:image/jpeg;base64,${toBase64(bytes)}` };
      } catch (error) {
        if (isAbortError(error)) {
          throw error;
        }
        return { ok: false };
      }
    },
  };
}
