import { describe, expect, it } from "vitest";
import { inlineEvidenceImages } from "./inlineEvidenceImages";
import type { EvidenceImageOutcome } from "../domain/executionHtmlReport";
import { HTML_REPORT_TOO_LARGE_MESSAGE } from "../domain/executionHtmlReport";
import { createFakeClock } from "../../../test/fakeClock";

const RUN = "ab".repeat(16);
const ids = (count: number) => Array.from({ length: count }, (_, index) => `TC-001-${index + 1}.jpg`);
const uri = (tag: string, size = 10) => `data:image/jpeg;base64,${tag.padEnd(size, "A")}`;
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

type Reader = (file: string, signal: AbortSignal) => Promise<EvidenceImageOutcome>;

function setup(read: Reader) {
  const started: string[] = [];
  let active = 0;
  let peak = 0;
  const service = {
    async readEvidenceImage(_runId: string, file: string, signal: AbortSignal) {
      started.push(file);
      active += 1;
      peak = Math.max(peak, active);
      try {
        return await read(file, signal);
      } finally {
        active -= 1;
      }
    },
  };
  return { service, started, peak: () => peak, clock: createFakeClock(0) };
}

const waitsForAbort = (signal: AbortSignal) =>
  new Promise<EvidenceImageOutcome>((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));

describe("reading the images of the report (X-77)", () => {
  it("reads at most four at a time, reports progress from 0 to the total and returns every image", async () => {
    const harness = setup(async (file) => {
      await tick();
      return { ok: true, dataUri: uri(file) };
    });
    const progress: Array<[number, number]> = [];
    const outcome = await inlineEvidenceImages({ ...harness, runId: RUN, ids: ids(10), signal: new AbortController().signal, onProgress: (done, total) => progress.push([done, total]) });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(harness.peak()).toBe(4);
    expect(outcome.images.size).toBe(10);
    expect(outcome.unavailable).toBe(0);
    expect(outcome.images.get("TC-001-3.jpg")).toBe(uri("TC-001-3.jpg"));
    expect(progress[0]).toEqual([0, 10]);
    expect(progress.at(-1)).toEqual([10, 10]);
    expect(progress.map(([done]) => done)).toEqual([...progress.map(([done]) => done)].sort((a, b) => a - b));
    expect(new Set(harness.started).size).toBe(10);
  });

  it("makes an image that cannot be read null, counts it, and still finishes the rest", async () => {
    const harness = setup(async (file) => {
      if (file === "TC-001-2.jpg") return { ok: false };
      if (file === "TC-001-3.jpg") throw new Error("network down");
      return { ok: true, dataUri: uri(file) };
    });
    const outcome = await inlineEvidenceImages({ ...harness, runId: RUN, ids: ids(5), signal: new AbortController().signal });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.unavailable).toBe(2);
    expect(outcome.images.get("TC-001-2.jpg")).toBeNull();
    expect(outcome.images.get("TC-001-3.jpg")).toBeNull();
    expect(outcome.images.get("TC-001-1.jpg")).toBe(uri("TC-001-1.jpg"));
    expect(outcome.images.size).toBe(5);
  });

  it("gives each image its own time limit: one that hangs becomes null while the others are read", async () => {
    const harness = setup((file, signal) => (file === "TC-001-2.jpg" ? waitsForAbort(signal) : Promise.resolve({ ok: true, dataUri: uri(file) })));
    const pending = inlineEvidenceImages({ ...harness, runId: RUN, ids: ids(4), signal: new AbortController().signal, timeoutMs: 15_000 });
    await tick();
    expect(harness.clock.pendingTimers()).toBeGreaterThan(0);
    harness.clock.advance(15_000);
    const outcome = await pending;
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.images.get("TC-001-2.jpg")).toBeNull();
    expect(outcome.unavailable).toBe(1);
    expect(outcome.images.get("TC-001-4.jpg")).toBe(uri("TC-001-4.jpg"));
    expect(harness.clock.pendingTimers()).toBe(0);
  });

  it("stops at once when the person cancels: it rejects with an abort and starts no further read", async () => {
    const controller = new AbortController();
    const harness = setup((_file, signal) => waitsForAbort(signal));
    const pending = inlineEvidenceImages({ ...harness, runId: RUN, ids: ids(20), signal: controller.signal });
    await tick();
    expect(harness.started).toHaveLength(4);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await tick();
    expect(harness.started).toHaveLength(4);
    expect(harness.clock.pendingTimers()).toBe(0);
  });

  it("does not read anything when it is already cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const harness = setup(async (file) => ({ ok: true, dataUri: uri(file) }));
    await expect(inlineEvidenceImages({ ...harness, runId: RUN, ids: ids(3), signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(harness.started).toEqual([]);
  });

  it("refuses a report over the size limit with the Spanish message, stops reading and drops nothing silently", async () => {
    const harness = setup(async (file) => ({ ok: true, dataUri: uri(file, 1000) }));
    const outcome = await inlineEvidenceImages({ ...harness, runId: RUN, ids: ids(40), signal: new AbortController().signal, maxBytes: 5000, overheadBytes: 1000 });
    expect(outcome).toEqual({ ok: false, kind: "too_large", message: HTML_REPORT_TOO_LARGE_MESSAGE });
    expect(HTML_REPORT_TOO_LARGE_MESSAGE).toContain("100 MB");
    expect(HTML_REPORT_TOO_LARGE_MESSAGE).toContain("menos casos");
    expect(HTML_REPORT_TOO_LARGE_MESSAGE).toContain("No se omite ninguna imagen");
    expect(harness.started.length).toBeLessThan(40);
  });

  it("counts the document around the images against the limit", async () => {
    const harness = setup(async (file) => ({ ok: true, dataUri: uri(file, 1000) }));
    const fits = await inlineEvidenceImages({ ...harness, runId: RUN, ids: ids(2), signal: new AbortController().signal, maxBytes: 2500, overheadBytes: 400 });
    expect(fits.ok).toBe(true);
    const tooMuch = await inlineEvidenceImages({ ...setup(async (file) => ({ ok: true, dataUri: uri(file, 1000) })), runId: RUN, ids: ids(2), signal: new AbortController().signal, maxBytes: 2500, overheadBytes: 600 });
    expect(tooMuch.ok).toBe(false);
  });

  it("handles a run with no images", async () => {
    const harness = setup(async (file) => ({ ok: true, dataUri: uri(file) }));
    const progress: Array<[number, number]> = [];
    const outcome = await inlineEvidenceImages({ ...harness, runId: RUN, ids: [], signal: new AbortController().signal, onProgress: (done, total) => progress.push([done, total]) });
    expect(outcome).toEqual({ ok: true, images: new Map(), unavailable: 0 });
    expect(progress).toEqual([[0, 0]]);
    expect(harness.started).toEqual([]);
  });
});
