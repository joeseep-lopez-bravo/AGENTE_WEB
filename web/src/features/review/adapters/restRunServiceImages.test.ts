import { describe, expect, it, vi } from "vitest";
import { createRestRunService, toBase64 } from "./restRunService";
import { MAX_EVIDENCE_IMAGE_BYTES } from "../domain/executionHtmlReport";
import { RUN_ID } from "../../../test/runService";

const signal = new AbortController().signal;
const jpeg = (length = 64): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(length);
  bytes.forEach((_unused, index) => {
    bytes[index] = index === 0 ? 0xff : index === 1 ? 0xd8 : index === 2 ? 0xff : index % 251;
  });
  return bytes;
};
const image = (bytes: Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}, status = 200) => new Response(bytes, { status, headers: { "Content-Type": "image/jpeg", ...headers } });

function serviceWith(response: Response | (() => Response | Promise<Response>)) {
  const fetchFake = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => (typeof response === "function" ? response() : response.clone()));
  return { service: createRestRunService({ fetch: fetchFake as unknown as typeof fetch }), fetchFake };
}

describe("REST run service: reading an evidence image for the HTML report (X-77)", () => {
  it("fetches the image from the evidence address of the same origin, without cookies or cache, and returns it as a JPEG data URI", async () => {
    const bytes = jpeg(300);
    const { service, fetchFake } = serviceWith(image(bytes));
    const outcome = await service.readEvidenceImage(RUN_ID, "TC-001-step-1-1.jpg", signal);
    expect(outcome).toEqual({ ok: true, dataUri: `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}` });
    const [url, init] = fetchFake.mock.calls[0]!;
    expect(url).toBe(`/api/runs/${RUN_ID}/evidence/TC-001-step-1-1.jpg`);
    expect(init).toMatchObject({ method: "GET", credentials: "omit", cache: "no-store" });
  });

  it("converts a large image in chunks without overflowing the stack", () => {
    const bytes = jpeg(3 * 1024 * 1024);
    expect(toBase64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
    expect(toBase64(new Uint8Array(0))).toBe("");
  });

  it("makes anything that is not a plain JPEG from the evidence route an unavailable image", async () => {
    expect(await serviceWith(image(jpeg(), { "Content-Type": "text/html" })).service.readEvidenceImage(RUN_ID, "a.jpg", signal)).toEqual({ ok: false });
    expect(await serviceWith(image(jpeg(), { "Content-Type": "image/png" })).service.readEvidenceImage(RUN_ID, "a.jpg", signal)).toEqual({ ok: false });
    expect(await serviceWith(image(jpeg(), {}, 404)).service.readEvidenceImage(RUN_ID, "a.jpg", signal)).toEqual({ ok: false });
    expect(await serviceWith(image(new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c]))).service.readEvidenceImage(RUN_ID, "a.jpg", signal)).toEqual({ ok: false });
    expect(await serviceWith(image(new Uint8Array(0))).service.readEvidenceImage(RUN_ID, "a.jpg", signal)).toEqual({ ok: false });
    expect(await serviceWith(image(jpeg(MAX_EVIDENCE_IMAGE_BYTES + 1))).service.readEvidenceImage(RUN_ID, "a.jpg", signal)).toEqual({ ok: false });
    expect(await serviceWith(image(jpeg(), { "Content-Type": "image/jpeg; charset=binary" })).service.readEvidenceImage(RUN_ID, "a.jpg", signal)).toMatchObject({ ok: true });
  });

  it("never calls the network for a run id or a file name that is not valid", async () => {
    const { service, fetchFake } = serviceWith(image(jpeg()));
    for (const [runId, file] of [["zz", "a.jpg"], [RUN_ID, "../secret.jpg"], [RUN_ID, "a.jpg?x=1"], [RUN_ID, "a.gif"], [RUN_ID, ""]] as const) {
      expect(await service.readEvidenceImage(runId, file, signal)).toEqual({ ok: false });
    }
    expect(fetchFake).not.toHaveBeenCalled();
  });

  it("answers an unavailable image for a network error and rejects only for an abort", async () => {
    expect(await serviceWith(() => { throw new Error("offline"); }).service.readEvidenceImage(RUN_ID, "a.jpg", signal)).toEqual({ ok: false });
    await expect(serviceWith(() => { throw new DOMException("aborted", "AbortError"); }).service.readEvidenceImage(RUN_ID, "a.jpg", signal)).rejects.toMatchObject({ name: "AbortError" });
  });
});
