import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RUN_REVIEW_NOTICE, type CaseResult, type RowResult } from "@contract";
import {
  buildRunReportHtml,
  buildRunReportJson,
  buildRunReportText,
  createExamplesStore,
  createGherkinChoice,
  createModelChoice,
  createRunController,
  createSessionController,
  createTestDataStore,
  evidenceIdsOf,
  reportGherkinMap,
  type RunSnapshot,
} from "../index";
import { AnnounceContext, SessionApiContext, type SessionApi } from "./context";
import { ExecutionTab } from "./ExecutionTab";
import { createFakeClock } from "../../../test/fakeClock";
import { PLAN, RUN_CONFIG, makeCaseProgress, makeRunSnapshot, makeStepProgress, makeTraceEntry, scriptedRunService } from "../../../test/runService";
import { makeTestCase } from "../../../test/builders";

/**
 * A Scenario Outline run on the Execution tab and in the reports (G-14, AC-G9): one section per row, «Ejemplo N de M», with
 * its own verdict, steps and failure; the Gherkin lines; and no cell value anywhere.
 */

const SENTINEL = "Zq7-ROW-VALUE-3319";
afterEach(() => {
  vi.restoreAllMocks();
});

const flush = () =>
  act(async () => {
    for (let turn = 0; turn < 12; turn += 1) {
      await Promise.resolve();
    }
  });

const outlineCase = makeTestCase("TC-001", {
  title: "Inicio de sesión con varias cuentas",
  gherkin: {
    given: ["la página está abierta"],
    when: ["el usuario inicia sesión con <usuario> y <clave>"],
    then: ["se muestra la cuenta"],
    examples: { columns: ["usuario", "clave"], rows: [["a", "b"], ["c", "d"], ["e", ""]] },
  },
});

const trace = (screenshot: boolean) => PLAN.map((step, offset) => makeTraceEntry(offset + 1, step, screenshot ? { screenshot: `TC-001-step-${offset + 1}-1.jpg` } : {}));
const rowResult = (index: number, verdict: RowResult["verdict"], extra: Partial<RowResult> = {}): RowResult => ({
  index,
  total: 3,
  columns: ["usuario", "clave"],
  verdict,
  trace: verdict === "blocked" ? [] : trace(index === 1),
  reached: verdict === "blocked" ? 0 : 3,
  totalSteps: 3,
  durationMs: 40,
  ...extra,
});

function outlineSnapshot(): RunSnapshot {
  const rows: RowResult[] = [
    rowResult(1, "passed"),
    rowResult(2, "failed", {
      failure: { stepIndex: 3, caseStep: 1, description: 'Expect text "Products" to be visible', expected: 'Expect text "Products" to be visible', observed: "The page shows the login error." },
    }),
    rowResult(3, "blocked", { reason: "falta el dato clave" }),
  ];
  const caseResult: CaseResult = {
    caseId: "TC-001",
    title: outlineCase.title,
    verdict: "failed",
    trace: rows[1]!.trace,
    reached: 3,
    totalSteps: 3,
    failure: rows[1]!.failure!,
    durationMs: 120,
    rows,
  };
  return makeRunSnapshot({
    status: "completed",
    finishedAt: "2026-12-17T12:00:05.000Z",
    durationMs: 5000,
    progress: {
      totalCases: 1,
      exploration: "ok",
      pagesExplored: 1,
      cases: [
        makeCaseProgress("TC-001", "failed", {
          title: outlineCase.title,
          result: caseResult,
          rows: rows.map((row) => ({
            index: row.index,
            total: row.total,
            status: row.verdict,
            reached: row.reached,
            totalSteps: row.totalSteps,
            steps: row.trace.map((entry) => makeStepProgress(entry.index, "ok", { description: entry.description, reason: entry.reason, advances: entry.advances, ...(entry.screenshot === undefined ? {} : { screenshot: entry.screenshot }) })),
            result: row,
          })),
        }),
      ],
    },
    result: {
      status: "completed",
      reviewStatus: "proposed",
      reviewNotice: RUN_REVIEW_NOTICE,
      model: "fixture-model",
      durationMs: 5000,
      exploration: "ok",
      pagesExplored: 1,
      cases: [caseResult],
      totals: { passed: 0, failed: 1, blocked: 0 },
      modelCalls: 6,
      tokenBudget: 400_000,
      budgetExhausted: false,
    },
  });
}

const gherkin = reportGherkinMap([outlineCase], "es");
const input = (run: RunSnapshot) => ({ run, baseUrl: "https://www.saucedemo.com/", exportedAt: new Date(2026, 11, 17, 12, 0, 0), gherkin });

async function renderRun() {
  const clock = createFakeClock(new Date(2026, 11, 17, 12, 0, 0).getTime());
  const service = scriptedRunService({ config: RUN_CONFIG, getRun: () => ({ ok: true, run: outlineSnapshot() }) });
  const controller = createRunController({ service, clock });
  const api: SessionApi = {
    controller: createSessionController({ service: { review: vi.fn(), improve: vi.fn(), verify: vi.fn() }, clock }),
    clock,
    modelChoice: createModelChoice(),
    gherkin: createGherkinChoice(),
    exampleTables: createExamplesStore(),
    scenarioStore: null,
    simulated: false,
    runs: { controller, service },
    testData: createTestDataStore(),
  };
  controller.openConfig();
  await flush();
  controller.start({ baseUrl: "https://www.saucedemo.com/", cases: [], testData: [], headed: true, dataAuthorization: { classification: "synthetic" } }, "review", [], gherkin);
  await flush();
  await act(async () => {
    clock.advance(1000);
    await Promise.resolve();
  });
  await flush();
  render(
    <AnnounceContext.Provider value={() => undefined}>
      <SessionApiContext.Provider value={api}>
        <ExecutionTab />
      </SessionApiContext.Provider>
    </AnnounceContext.Provider>,
  );
  return { user: userEvent.setup() };
}

describe("the Execution tab shows the rows of an outline (G-14)", () => {
  it("lists «Ejemplo N de M» with each verdict, why a row did not run, and the steps of each row", async () => {
    await renderRun();
    const rows = screen.getByTestId("execution-case-tc-001-rows");
    expect(within(rows).getByTestId("execution-case-tc-001-row-1-label")).toHaveTextContent("Ejemplo 1 de 3");
    expect(within(rows).getByTestId("execution-case-tc-001-row-1-verdict")).toHaveTextContent("Pasó");
    expect(within(rows).getByTestId("execution-case-tc-001-row-2-verdict")).toHaveTextContent("Falló");
    expect(within(rows).getByTestId("execution-case-tc-001-row-3-verdict")).toHaveTextContent("Bloqueado");
    expect(screen.getByTestId("execution-case-tc-001-row-3-reason")).toHaveTextContent("Por qué no se ejecutó: falta el dato clave");
    // The failure of the row that failed, in its own section, and no steps for the blocked row.
    expect(screen.getByTestId("execution-case-tc-001-row-2-failure")).toHaveTextContent("The page shows the login error.");
    expect(screen.getByTestId("execution-case-tc-001-row-3")).not.toHaveTextContent("Razón del agente");
    expect(screen.getAllByRole("list", { name: /Pasos del caso TC-001, ejemplo 1 de 3/ })).toHaveLength(1);
    expect(screen.getByTestId("execution-case-tc-001-verdict")).toHaveTextContent("Falló");
  });

  it("each row's steps have their own test ids", async () => {
    await renderRun();
    expect(screen.getByTestId("execution-step-tc-001-row-1-1")).toBeInTheDocument();
    expect(screen.getByTestId("execution-step-tc-001-row-2-1")).toBeInTheDocument();
  });
});

describe("the reports of an outline run (G-14)", () => {
  it("JSON: rows with their verdicts, the Gherkin lines with the column names, and no case-level steps duplicated", () => {
    const report = JSON.parse(buildRunReportJson(input(outlineSnapshot()))) as { cases: Array<{ rows: Array<{ label: string; verdict: string; reason?: string; steps: unknown[] }>; gherkin: { scenarioKeyword: string; columns: string[]; lines: Array<{ keyword: string; text: string }> }; steps: unknown[] }> };
    const [item] = report.cases;
    expect(item!.rows.map((row) => [row.label, row.verdict])).toEqual([["Ejemplo 1 de 3", "passed"], ["Ejemplo 2 de 3", "failed"], ["Ejemplo 3 de 3", "blocked"]]);
    expect(item!.rows[2]!.reason).toBe("falta el dato clave");
    expect(item!.steps).toEqual([]);
    expect(item!.gherkin.scenarioKeyword).toBe("Esquema del escenario");
    expect(item!.gherkin.columns).toEqual(["usuario", "clave"]);
    expect(item!.gherkin.lines[0]).toEqual({ keyword: "Dado", text: "la página está abierta" });
  });

  it("text: one section per row with its failure and steps, and the Gherkin lines", () => {
    const text = buildRunReportText(input(outlineSnapshot()));
    expect(text).toContain("Gherkin (Esquema del escenario):");
    expect(text).toContain("    Cuando el usuario inicia sesión con <usuario> y <clave>");
    expect(text).toContain("  Ejemplo 1 de 3: Pasó");
    expect(text).toContain("  Ejemplo 2 de 3: Falló");
    expect(text).toContain("    Observado: The page shows the login error.");
    expect(text).toContain("  Ejemplo 3 de 3: Bloqueado");
    expect(text).toContain("    Motivo: falta el dato clave");
  });

  it("HTML: self-contained, one section per row with unique anchors, the Gherkin block, and its images are listed for inlining", () => {
    const run = outlineSnapshot();
    const html = buildRunReportHtml(input(run), new Map());
    expect(html).toContain("Ejemplo 1 de 3");
    expect(html).toContain('id="caso-1-ej-2"');
    expect(html).toContain('href="#caso-1-ej-2-paso-3"');
    expect(html).toContain("Por qué no se ejecutó");
    expect(html).toContain('class="gherkin"');
    expect(html).toContain("&lt;usuario&gt;");
    expect(html).not.toMatch(/<script|http:\/\/|https:\/\/(?!www\.saucedemo)/i);
    expect(evidenceIdsOf({ run, editedCaseIds: [] })).toEqual(["TC-001-step-1-1.jpg", "TC-001-step-2-1.jpg", "TC-001-step-3-1.jpg"]);
  });

  it("a case with no table is reported exactly as before: no rows, no gherkin block", () => {
    const snapshot = makeRunSnapshot({ progress: { totalCases: 1, exploration: "ok", pagesExplored: 1, cases: [makeCaseProgress("TC-001", "running", { steps: [makeStepProgress(1, "ok")] })] } });
    const json = JSON.parse(buildRunReportJson({ ...input(snapshot), gherkin: {} })) as { cases: Array<Record<string, unknown>> };
    expect(json.cases[0]).not.toHaveProperty("rows");
    expect(json.cases[0]).not.toHaveProperty("gherkin");
    expect(buildRunReportHtml({ ...input(snapshot), gherkin: {} }, new Map())).not.toContain('class="gherkin"');
  });

  it("no report carries a table value (the Gherkin lines have names only)", () => {
    const rawMap = reportGherkinMap([{ ...outlineCase, gherkin: { ...outlineCase.gherkin!, examples: { columns: ["usuario"], rows: [[SENTINEL]] } } }], "es");
    const run = outlineSnapshot();
    for (const text of [buildRunReportJson({ ...input(run), gherkin: rawMap }), buildRunReportText({ ...input(run), gherkin: rawMap }), buildRunReportHtml({ ...input(run), gherkin: rawMap }, new Map())]) {
      expect(text).not.toContain(SENTINEL);
    }
  });
});
