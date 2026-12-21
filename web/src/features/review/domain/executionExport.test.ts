import { describe, expect, it } from "vitest";
import type { CaseResult, ExecutionStep } from "@contract";
import { RUN_NOTICE } from "./execution";
import { EDITED_SPEC_MARK, buildPlaywrightSpecFile, buildRunReportJson, buildRunReportText, runExportFileName, tracedCasesOf } from "./executionExport";
import { RUN_ID, makeCaseProgress, makeFinishedSnapshot, makeRunSnapshot, makeTraceEntry } from "../../../test/runService";

const AT = new Date(2026, 11, 17, 12, 0, 0);
const BASE_URL = "https://www.saucedemo.com/";
const input = (run = makeFinishedSnapshot(), source?: "review" | "file") => ({ run, baseUrl: BASE_URL, exportedAt: AT, ...(source === undefined ? {} : { source }) });

describe("Playwright spec from the trace (X-06, X-23, X-45)", () => {
  it("builds the file from what the agent did, with environment reads and no value", () => {
    const spec = buildPlaywrightSpecFile(input());
    expect(spec.ok).toBe(true);
    if (!spec.ok) return;
    expect(spec.cases).toBe(1);
    expect(spec.content).toContain('import { test, expect } from "@playwright/test";');
    expect(spec.content).toContain('test("TC-001 - Caso TC-001"');
    expect(spec.content).toContain('requireTestData("TEST_DATA_USERNAME")');
    expect(spec.content).toContain("// Case step 1: Razón del paso 1.");
    expect(spec.content).toContain(BASE_URL);
    expect(spec.content).not.toContain("{{");
    expect(spec.content).toContain("Pending human review");
  });

  it("writes only the steps that worked and the checks that were accepted: not a failed action nor a refused proposal", () => {
    const base = makeFinishedSnapshot();
    const [original] = base.result!.cases;
    const click = (name: string): ExecutionStep => ({ action: "click", advances: 2, target: { role: "button", name } });
    const trace = [
      makeTraceEntry(1, click("Ingresar")),
      makeTraceEntry(2, click("Botón que no existe"), { status: "failed", observed: "no se encontró" }),
      makeTraceEntry(3, click("Comprar ahora"), { status: "refused" }),
      makeTraceEntry(4, { action: "expect_visible", advances: 3, target: { text: "Envío gratis" } }, { status: "refused" }),
      makeTraceEntry(5, { action: "expect_visible", advances: 3, target: { text: "Inicio" } }),
    ];
    const run = { ...base, result: { ...base.result!, cases: [{ ...original!, trace }] } };
    expect(tracedCasesOf(run.result)).toHaveLength(1);
    const spec = buildPlaywrightSpecFile(input(run));
    expect(spec.ok).toBe(true);
    if (!spec.ok) return;
    expect(spec.content).toContain('name: "Ingresar"');
    for (const left of ["Botón que no existe", "Comprar ahora", "Envío gratis"]) expect(spec.content).not.toContain(left);
  });

  it("says so when no case ran a step, and when the address is not valid", () => {
    const blocked = makeRunSnapshot({ status: "completed" });
    expect(buildPlaywrightSpecFile(input(blocked))).toMatchObject({ ok: false });
    const empty = makeFinishedSnapshot();
    const noSteps = { ...empty, result: { ...empty.result!, cases: [{ ...empty.result!.cases[0]!, trace: [] }] } };
    expect(buildPlaywrightSpecFile(input(noSteps))).toMatchObject({ ok: false, reason: expect.stringContaining("ningún caso llegó a ejecutar un paso") });
    expect(buildPlaywrightSpecFile({ ...input(), baseUrl: "no es una dirección" })).toMatchObject({ ok: false });
  });
});

describe("report (X-23, AC-X12)", () => {
  it("the JSON report carries the notice, the agent's reasons and the budget, and leaves out the run id and any test data", () => {
    const text = buildRunReportJson(input());
    const report = JSON.parse(text) as {
      notice: string;
      reviewStatus: string;
      totals: unknown;
      cases: { reachedSteps: number; totalSteps: number; steps: { reason: string; status: string; advances: number | string }[] }[];
      run: Record<string, unknown>;
    };
    expect(report.notice).toBe(RUN_NOTICE);
    expect(report.reviewStatus).toBe("proposed");
    expect(report.totals).toEqual({ passed: 1, failed: 0, blocked: 0 });
    expect(report.run).toMatchObject({ tokenBudget: 400_000, budgetExhausted: false, usage: { totalTokens: 15 } });
    expect(report.cases[0]!.steps[0]).toMatchObject({ reason: "Razón del paso 1.", status: "ok", advances: 1, image: "TC-001-step-1-1.jpg" });
    expect(report.cases[0]).toMatchObject({ reachedSteps: 2, totalSteps: 3 });
    expect(text).not.toContain(RUN_ID);
    expect(report.cases).toHaveLength(1);
  });

  it("the text report says that a failed case is not a confirmed defect, lists the failure and the reasons", () => {
    const check: ExecutionStep = { action: "expect_text", advances: 3, target: { text: "Hola" }, text: "Hola" };
    const result: CaseResult = {
      caseId: "TC-002",
      title: "Falla",
      verdict: "failed",
      trace: [makeTraceEntry(3, check, { status: "failed", observed: "Bienvenido", reason: "Compruebo el saludo." })],
      reached: 2,
      totalSteps: 3,
      durationMs: 1,
      failure: { stepIndex: 3, caseStep: 3, description: "Expect text", expected: "Hola", observed: "Bienvenido", screenshot: "TC-002-step-3-1.png" },
    };
    const run = makeRunSnapshot({
      status: "completed",
      progress: { totalCases: 1, exploration: "failed", pagesExplored: 0, cases: [makeCaseProgress("TC-002", "failed", { result })] },
      result: { ...makeFinishedSnapshot().result!, cases: [result], totals: { passed: 0, failed: 1, blocked: 0 } },
    });
    const text = buildRunReportText(input(run));
    expect(text).toContain("no es un defecto confirmado");
    expect(text).toContain("Esperado: Hola");
    expect(text).toContain("Observado: Bienvenido");
    expect(text).toContain("Razón del agente: Compruebo el saludo.");
    expect(text).toContain("pendiente de revisión humana");
    expect(text).not.toContain("Tokens:");
    expect(text).not.toContain("Presupuesto de tokens");
    expect(text).not.toContain(RUN_ID);
  });

  it("lists the image file of each step, says «sin imagen» when a step has none, and warns that images may show test data values (X-56, AC-X33)", () => {
    const withImages = buildRunReportText(input());
    expect(withImages).toContain("Imagen: TC-001-step-1-1.jpg");
    expect(withImages).toContain("pueden mostrar los valores de datos de prueba");
    const without = makeFinishedSnapshot({ images: false });
    expect(buildRunReportText(input(without))).toContain("Imagen: sin imagen");
    const json = JSON.parse(buildRunReportJson(input(without))) as { imagesNotice: string; cases: { steps: { image: string | null }[] }[] };
    expect(json.cases[0]!.steps.every((step) => step.image === null)).toBe(true);
    expect(json.imagesNotice).toContain("pueden mostrar los valores de datos de prueba");
    // Only the file name: no address of the server and no run id.
    expect(JSON.stringify(json)).not.toContain("/api/runs");
  });

  it("marks the cases the person edited before running in the report and in the exported script (X-64, AC-X41)", () => {
    const run = makeFinishedSnapshot();
    const marked = { ...input(run), editedCaseIds: ["TC-001"] };
    const json = JSON.parse(buildRunReportJson(marked)) as { cases: { caseId: string; edited: boolean }[] };
    expect(json.cases.map((item) => [item.caseId, item.edited])).toEqual([["TC-001", true]]);
    expect(JSON.parse(buildRunReportJson(input(run))).cases[0].edited).toBe(false);

    const text = buildRunReportText(marked);
    expect(text).toContain("Editado por la persona antes de ejecutar: sí");
    expect(buildRunReportText(input(run))).not.toContain("Editado por la persona");

    const spec = buildPlaywrightSpecFile(marked);
    expect(spec.ok && spec.content).toContain(`TC-001 - Caso TC-001 ${EDITED_SPEC_MARK}`);
    const plain = buildPlaywrightSpecFile(input(run));
    expect(plain.ok && plain.content).not.toContain(EDITED_SPEC_MARK);
  });

  it("says where the cases came from in both reports (X-36)", () => {
    expect(buildRunReportText(input(undefined, "file"))).toContain("Origen de los casos: Casos cargados desde archivo");
    expect(JSON.parse(buildRunReportJson(input(undefined, "file"))).run).toMatchObject({ source: "file", sourceLabel: "Casos cargados desde archivo" });
    expect(JSON.parse(buildRunReportJson(input())).run).toMatchObject({ source: "review" });
  });

  it("names the files by local date", () => {
    expect(runExportFileName("spec", AT)).toBe("ejecucion-2026-12-17.spec.ts");
    expect(runExportFileName("json", AT)).toBe("informe-ejecucion-2026-12-17.json");
    expect(runExportFileName("txt", AT)).toBe("informe-ejecucion-2026-12-17.txt");
  });
});
