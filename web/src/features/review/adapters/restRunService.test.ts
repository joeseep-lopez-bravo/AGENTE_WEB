import { describe, expect, it, vi } from "vitest";
import { createRestRunService } from "./restRunService";
import { RUN_CONFIG, RUN_ID, makeFinishedSnapshot, makeRunSnapshot } from "../../../test/runService";
import type { StartRunRequest } from "../domain/execution";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const signal = new AbortController().signal;

function serviceWith(response: Response | (() => Response | Promise<Response>)) {
  const fetchFake = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => (typeof response === "function" ? response() : response.clone()));
  return { service: createRestRunService({ fetch: fetchFake as unknown as typeof fetch }), fetchFake };
}

const request: StartRunRequest = {
  baseUrl: "https://www.saucedemo.com/",
  cases: [],
  testData: [{ name: "usuario", value: "dato" }],
  headed: true,
  dataAuthorization: { classification: "synthetic" },
};

const failure = (message: string) => ({ status: "failed", contractVersion: "0.4.0", error: { code: "input_invalid", message, retryable: false } });

describe("REST run service: untrusted answers (X-18)", () => {
  it("reads the config and gives null for a body that does not fit or a status that is not 200", async () => {
    expect(await serviceWith(json(RUN_CONFIG)).service.getConfig(signal)).toEqual(RUN_CONFIG);
    expect(await serviceWith(json({ ...RUN_CONFIG, allowedHosts: "all" })).service.getConfig(signal)).toBeNull();
    expect(await serviceWith(json(RUN_CONFIG, 500)).service.getConfig(signal)).toBeNull();
    expect(await serviceWith(() => { throw new Error("offline"); }).service.getConfig(signal)).toBeNull();
  });

  it("starts a run with one POST, no cookies and no cache, and returns the id", async () => {
    const { service, fetchFake } = serviceWith(json({ runId: RUN_ID, status: "running" }, 202));
    expect(await service.startRun(request, signal)).toEqual({ ok: true, runId: RUN_ID });
    const [url, init] = fetchFake.mock.calls[0]!;
    expect(url).toBe("/api/runs");
    expect(init).toMatchObject({ method: "POST", credentials: "omit", cache: "no-store" });
    expect(JSON.parse(init!.body as string)).toMatchObject({ baseUrl: request.baseUrl, testData: request.testData });
  });

  it("shows the server's own Spanish message for a 400 and a 409", async () => {
    const refused = await serviceWith(json(failure("El sitio «evil.example» no está permitido."), 400)).service.startRun(request, signal);
    expect(refused).toEqual({ ok: false, kind: "rejected", status: 400, message: "El sitio «evil.example» no está permitido." });
    const busy = await serviceWith(json(failure("Ya hay una ejecución en curso."), 409)).service.startRun(request, signal);
    expect(busy).toMatchObject({ ok: false, kind: "rejected", status: 409 });
  });

  it.each([
    ["a 202 with another shape", () => json({ runId: "x", status: "running" }, 202)],
    ["a 200 where a 202 was expected", () => json({ runId: RUN_ID, status: "running" }, 200)],
    ["a refusal that is not a contract failure", () => json({ message: "<script>alert(1)</script>" }, 400)],
    ["a body that is not JSON", () => new Response("<html>proxy error</html>", { status: 502 })],
  ])("treats %s as an answer it cannot use", async (_name, make) => {
    const outcome = await serviceWith(make).service.startRun(request, signal);
    expect(outcome.ok).toBe(false);
    expect(outcome).not.toMatchObject({ kind: "rejected" });
  });

  it("reports a network error as unreachable and lets an abort through", async () => {
    expect(await serviceWith(() => { throw new TypeError("Failed to fetch"); }).service.startRun(request, signal)).toEqual({ ok: false, kind: "unreachable" });
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    await expect(serviceWith(() => { throw abort; }).service.startRun(request, signal)).rejects.toBe(abort);
    await expect(serviceWith(() => { throw abort; }).service.getRun(RUN_ID, signal)).rejects.toBe(abort);
  });

  it("validates a snapshot, and refuses one of another run or with unknown fields", async () => {
    const finished = makeFinishedSnapshot();
    expect(await serviceWith(json(finished)).service.getRun(RUN_ID, signal)).toEqual({ ok: true, run: finished });
    expect(await serviceWith(json({ ...finished, runId: "cd".repeat(16) })).service.getRun(RUN_ID, signal)).toEqual({ ok: false, kind: "invalid_response" });
    expect(await serviceWith(json({ ...finished, surprise: true })).service.getRun(RUN_ID, signal)).toEqual({ ok: false, kind: "invalid_response" });
    expect(await serviceWith(json({}, 404)).service.getRun(RUN_ID, signal)).toEqual({ ok: false, kind: "not_found" });
    expect(await serviceWith(json({}, 500)).service.getRun(RUN_ID, signal)).toEqual({ ok: false, kind: "invalid_response" });
  });

  it("cancels with DELETE and reads the partial result like any snapshot", async () => {
    const { service, fetchFake } = serviceWith(json(makeRunSnapshot({ status: "cancelled" })));
    expect(await service.cancelRun(RUN_ID, signal)).toMatchObject({ ok: true, run: { status: "cancelled" } });
    expect(fetchFake.mock.calls[0]![0]).toBe(`/api/runs/${RUN_ID}`);
    expect(fetchFake.mock.calls[0]![1]).toMatchObject({ method: "DELETE" });
  });

  it("never builds a path from an id that is not 128 bits of hex", async () => {
    const { service, fetchFake } = serviceWith(json({}));
    expect(await service.getRun("../../admin", signal)).toEqual({ ok: false, kind: "invalid_response" });
    expect(fetchFake).not.toHaveBeenCalled();
  });

  it("builds the evidence address only for a valid id and file name", () => {
    const { service } = serviceWith(json({}));
    // The exact shape the server writes (`<case>-step-<n>-<counter>.jpg`): a mismatch here hid every image once.
    expect(service.evidenceUrl(RUN_ID, "TC-001-step-1-1.jpg")).toBe(`/api/runs/${RUN_ID}/evidence/TC-001-step-1-1.jpg`);
    expect(service.evidenceUrl(RUN_ID, "TC-001-step-3-1.png")).toBe(`/api/runs/${RUN_ID}/evidence/TC-001-step-3-1.png`);
    expect(service.evidenceUrl(RUN_ID, "../secret.jpg")).toBe("");
    expect(service.evidenceUrl(RUN_ID, "a.jpg?x=1")).toBe("");
    expect(service.evidenceUrl(RUN_ID, "a.gif")).toBe("");
    expect(service.evidenceUrl("zz", "a.jpg")).toBe("");
  });
});
