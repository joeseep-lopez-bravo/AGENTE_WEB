import type { Clock, RunService } from "./ports";
import {
  EVIDENCE_IMAGE_TIMEOUT_MS,
  HTML_REPORT_TOO_LARGE_MESSAGE,
  MAX_CONCURRENT_IMAGE_READS,
  MAX_HTML_REPORT_BYTES,
  type InlinedImages,
} from "../domain/executionHtmlReport";

/**
 * Reads the images of a run for the HTML report (X-77): through the run service (so through the evidence address of the
 * same origin), at most four at a time, each with its own time limit, reporting progress. An image that cannot be read
 * is `null`: the report says «Imagen no disponible» in its place. A report that would pass 100 MB is refused with a Spanish
 * message; nothing is ever dropped silently. Only an abort of the person rejects (with an `AbortError`).
 */

export type InlineImagesOutcome =
  | { readonly ok: true; readonly images: InlinedImages; readonly unavailable: number }
  | { readonly ok: false; readonly kind: "too_large"; readonly message: string };

export interface InlineImagesRequest {
  readonly service: Pick<RunService, "readEvidenceImage">;
  readonly clock: Clock;
  readonly runId: string;
  /** Evidence ids, without repeats. */
  readonly ids: readonly string[];
  readonly signal: AbortSignal;
  readonly onProgress?: (done: number, total: number) => void;
  readonly concurrency?: number;
  readonly timeoutMs?: number;
  /** Counted against the data URIs' own length, plus a margin for the document around them. */
  readonly maxBytes?: number;
  /** Bytes the rest of the document takes. */
  readonly overheadBytes?: number;
}

const abortError = () => new DOMException("The report was cancelled.", "AbortError");

export async function inlineEvidenceImages(request: InlineImagesRequest): Promise<InlineImagesOutcome> {
  const { ids, signal, service, clock, runId } = request;
  const concurrency = Math.max(1, request.concurrency ?? MAX_CONCURRENT_IMAGE_READS);
  const timeoutMs = request.timeoutMs ?? EVIDENCE_IMAGE_TIMEOUT_MS;
  const maxBytes = request.maxBytes ?? MAX_HTML_REPORT_BYTES;
  const images = new Map<string, string | null>();
  let total = request.overheadBytes ?? 0;
  let done = 0;
  let unavailable = 0;
  let tooLarge = false;
  let next = 0;

  if (signal.aborted) {
    throw abortError();
  }
  request.onProgress?.(0, ids.length);

  const readOne = async (id: string): Promise<string | null> => {
    // The person leaving and the time limit both stop this image; only the first rejects the whole report.
    const own = new AbortController();
    const forward = () => own.abort();
    signal.addEventListener("abort", forward, { once: true });
    const timer = clock.setTimeout(() => own.abort(), timeoutMs);
    try {
      const outcome = await service.readEvidenceImage(runId, id, own.signal);
      return outcome.ok ? outcome.dataUri : null;
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      return null;
    } finally {
      clock.clearTimeout(timer);
      signal.removeEventListener("abort", forward);
    }
  };

  const worker = async (): Promise<void> => {
    while (!tooLarge) {
      if (signal.aborted) {
        throw abortError();
      }
      const position = next;
      next += 1;
      const id = ids[position];
      if (id === undefined) {
        return;
      }
      const uri = await readOne(id);
      if (signal.aborted) {
        throw abortError();
      }
      if (uri === null) {
        unavailable += 1;
      } else {
        total += uri.length;
        if (total > maxBytes) {
          tooLarge = true;
          return;
        }
      }
      images.set(id, uri);
      done += 1;
      request.onProgress?.(done, ids.length);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(ids.length, 1)) }, () => worker()));
  if (tooLarge) {
    return { ok: false, kind: "too_large", message: HTML_REPORT_TOO_LARGE_MESSAGE };
  }
  return { ok: true, images, unavailable };
}
