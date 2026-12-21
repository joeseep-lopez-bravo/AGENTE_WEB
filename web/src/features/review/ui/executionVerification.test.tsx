import { act, render, screen } from "@testing-library/react";
import { axe } from "vitest-axe";
import { describe, expect, it } from "vitest";
import type { CaseResult, ExecutionStep, TraceEntry } from "@contract";
import { createExamplesStore, createGherkinChoice, createModelChoice, createRunController, createSessionController, createTestDataStore, type RunSnapshot } from "../index";
import { AnnounceContext, SessionApiContext, type SessionApi } from "./context";
import { ExecutionTab } from "./ExecutionTab";
import { createFakeClock } from "../../../test/fakeClock";
import { RUN_CONFIG, makeCaseProgress, makeRunSnapshot, makeStepProgress, makeTraceEntry, scriptedRunService } from "../../../test/runService";

const AXE_OPTIONS = { rules: { "color-contrast": { enabled: false } } };
const flush = () =>
  act(async () => {
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
  });

const message: ExecutionStep = { action: "expect_visible", advances: 3, target: { text: "Epic sadface: Username is required" } };
const paraphrase: ExecutionStep = { action: "expect_text", advances: 3, target: { text: "catálogo de productos" }, text: "catálogo de productos" };

function snapshotWith(semantic: Partial<TraceEntry>, verdict: CaseResult["verdict"]): RunSnapshot {
  const trace: TraceEntry[] = [
    makeTraceEntry(1, message, { description: 'Expect text "Epic sadface: Username is required" to be visible', verifiedBy: "literal" }),
    makeTraceEntry(2, paraphrase, { description: 'Expect text "catálogo de productos" to be visible', verifiedBy: "semantic", ...semantic }),
  ];
  const result: CaseResult = { caseId: "TC-001", title: "Acceso al catálogo", verdict, trace, reached: 3, totalSteps: 3, durationMs: 30 };
  return makeRunSnapshot({
    status: "completed",
    progress: {
      totalCases: 1,
      exploration: "skipped",
      pagesExplored: 0,
      cases: [
        makeCaseProgress("TC-001", verdict, {
          result,
          reached: 3,
          steps: trace.map((entry) =>
            makeStepProgress(entry.index, entry.status, {
              description: entry.description,
              advances: entry.advances,
              ...(entry.verifiedBy === undefined ? {} : { verifiedBy: entry.verifiedBy }),
              ...(entry.evidence === undefined ? {} : { evidence: entry.evidence }),
              ...(entry.interpretation === undefined ? {} : { interpretation: entry.interpretation }),
            }),
          ),
        }),
      ],
    },
  });
}

async function renderRun(snapshot: RunSnapshot) {
  const clock = createFakeClock(new Date(2026, 11, 20, 12, 0, 0).getTime());
  const service = scriptedRunService({ config: RUN_CONFIG, getRun: () => ({ ok: true, run: snapshot }) });
  const controller = createRunController({ service, clock });
  const api: SessionApi = {
    controller: createSessionController({ service: { review: async () => ({}), improve: async () => ({}), verify: async () => ({}) }, clock }),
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
  controller.start({ baseUrl: "https://www.saucedemo.com/", cases: [], testData: [], headed: true, dataAuthorization: { classification: "synthetic" } }, "review", []);
  await flush();
  await act(async () => {
    clock.advance(1000);
    await Promise.resolve();
  });
  await flush();
  return render(
    <AnnounceContext.Provider value={() => undefined}>
      <SessionApiContext.Provider value={api}>
        <ExecutionTab />
      </SessionApiContext.Provider>
    </AnnounceContext.Provider>,
  );
}

describe("the step view says how a check was verified", () => {
  it("an interpretation that held: «Verificada por interpretación: <evidence>» and why; a literal check says texto exacto", async () => {
    const view = await renderRun(snapshotWith({ status: "ok", evidence: "Products", interpretation: "La página muestra el encabezado Products." }, "passed"));
    const literal = screen.getByTestId("execution-step-tc-001-1-verified");
    expect(literal).toHaveTextContent("Verificada por texto exacto");
    const semantic = screen.getByTestId("execution-step-tc-001-2-verified");
    expect(semantic).toHaveTextContent("Verificada por interpretación: Products");
    expect(semantic).toHaveTextContent("La página muestra el encabezado Products.");
    expect(await axe(view.container, AXE_OPTIONS)).toHaveNoViolations();
  });

  it("an interpretation that did not hold says so, with the reason, next to what was observed", async () => {
    await renderRun(snapshotWith({ status: "failed", evidence: "", interpretation: "La página sigue en el inicio de sesión.", observed: 'Expected: "Se muestra el catálogo". The page shows: URL https://www.saucedemo.com/.' }, "failed"));
    expect(screen.getByTestId("execution-step-tc-001-2-verified")).toHaveTextContent("Verificada por interpretación: no se cumple");
    expect(screen.getByTestId("execution-step-tc-001-2-verified")).toHaveTextContent("La página sigue en el inicio de sesión.");
  });

  it("a step from before this existed shows nothing extra", async () => {
    await renderRun(snapshotWith({ verifiedBy: undefined as never }, "passed"));
    expect(screen.queryByTestId("execution-step-tc-001-2-verified")).not.toBeInTheDocument();
  });
});
