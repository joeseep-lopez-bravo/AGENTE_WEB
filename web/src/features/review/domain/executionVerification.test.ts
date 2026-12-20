import { describe, expect, it } from "vitest";
import type { CaseResult, ExecutionStep, TraceEntry } from "@contract";
import { VERIFIED_LITERAL_LABEL, VERIFIED_SEMANTIC_LABEL, verificationView, type RunSnapshot } from "./execution";
import { buildPlaywrightSpecFile, buildRunReportJson, buildRunReportText } from "./executionExport";
import { buildRunReportHtml, type InlinedImages } from "./executionHtmlReport";
import { makeCaseProgress, makeRunSnapshot, makeStepProgress, makeTraceEntry } from "../../../test/runService";

/**
 * How a check was verified shows in the step view and in every report, so the person can audit it: a literal check says
 * "texto exacto"; one judged by meaning says "Verificada por interpretación: <evidence>" and why.
 */

const BASE_URL = "https://www.saucedemo.com/";
const AT = new Date(2026, 11, 20, 12, 0, 0);
const click: ExecutionStep = { action: "click", advances: 3, target: { role: "button", name: "Login" } };
const paraphrase: ExecutionStep = { action: "expect_text", advances: 3, target: { text: "catálogo de productos" }, text: "catálogo de productos" };
const message: ExecutionStep = { action: "expect_visible", advances: 3, target: { text: "Epic sadface: Username is required" } };

function run(verdict: CaseResult["verdict"], semantic: Partial<TraceEntry>): RunSnapshot {
  const trace: TraceEntry[] = [
    makeTraceEntry(1, click, { description: 'Click button "Login"', screenshot: "TC-001-1.jpg" }),
    makeTraceEntry(2, message, { description: 'Expect text "Epic sadface: Username is required" to be visible', verifiedBy: "literal", screenshot: "TC-001-2.jpg" }),
    makeTraceEntry(3, paraphrase, { description: 'Expect text "catálogo de productos" to be visible', verifiedBy: "semantic", screenshot: "TC-001-3.jpg", ...semantic }),
  ];
  const result: CaseResult = { caseId: "TC-001", title: "Acceso al catálogo mediante inicio de sesión", verdict, trace, reached: 3, totalSteps: 3, durationMs: 40 };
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
    result: {
      status: "completed",
      reviewStatus: "proposed",
      reviewNotice: "Every verdict is pending human review. A failed case is not a confirmed defect: it may be a wrong decision of the agent, a changed page or a test data problem.",
      model: "fixture-model",
      durationMs: 1000,
      exploration: "skipped",
      pagesExplored: 0,
      cases: [result],
      totals: { passed: verdict === "passed" ? 1 : 0, failed: verdict === "failed" ? 1 : 0, blocked: 0 },
      modelCalls: 5,
      tokenBudget: 400_000,
      budgetExhausted: false,
    },
  });
}

const met = { status: "ok" as const, evidence: "Products", interpretation: "La página muestra el encabezado Products con la lista de productos." };
const notMet = { status: "failed" as const, evidence: "", interpretation: "La página sigue en el inicio de sesión y muestra un error." };
const input = (snapshot: RunSnapshot) => ({ run: snapshot, baseUrl: BASE_URL, exportedAt: AT });

describe("verificationView", () => {
  it("says literal for a literal check, and the evidence and the reason for an interpretation that held", () => {
    expect(verificationView({ status: "ok", verifiedBy: "literal" })).toEqual({ mode: "literal", headline: VERIFIED_LITERAL_LABEL });
    expect(verificationView({ status: "ok", verifiedBy: "semantic", evidence: "Products", interpretation: "Se ve." })).toEqual({
      mode: "semantic",
      headline: `${VERIFIED_SEMANTIC_LABEL}: Products`,
      interpretation: "Se ve.",
    });
  });

  it("says it was not met when the interpretation failed or kept no evidence, and nothing for other steps", () => {
    expect(verificationView({ status: "failed", verifiedBy: "semantic", evidence: "", interpretation: "Otra página." })).toMatchObject({ headline: `${VERIFIED_SEMANTIC_LABEL}: no se cumple` });
    expect(verificationView({ status: "ok", verifiedBy: "semantic", evidence: "  " })).toMatchObject({ headline: `${VERIFIED_SEMANTIC_LABEL}: no se cumple` });
    expect(verificationView({ status: "ok" })).toBeNull();
  });
});

describe("the reports of a run with a check verified by interpretation", () => {
  it("the JSON report keeps verifiedBy, evidence and interpretation on the step, additively", () => {
    const json = JSON.parse(buildRunReportJson(input(run("passed", met)))) as { cases: { steps: Record<string, unknown>[] }[] };
    const steps = json.cases[0]!.steps;
    expect(steps[0]).not.toHaveProperty("verifiedBy");
    expect(steps[1]).toMatchObject({ verifiedBy: "literal" });
    expect(steps[1]).not.toHaveProperty("evidence");
    expect(steps[2]).toMatchObject({ verifiedBy: "semantic", evidence: "Products", interpretation: met.interpretation });
  });

  it("the text report says how each check was verified, with the evidence and the interpretation", () => {
    const text = buildRunReportText(input(run("passed", met)));
    expect(text).toContain(VERIFIED_LITERAL_LABEL);
    expect(text).toContain(`${VERIFIED_SEMANTIC_LABEL}: Products`);
    expect(text).toContain(`Interpretación: ${met.interpretation}`);
  });

  it("a failed interpretation says it was not met and why, in the failure's steps too", () => {
    const text = buildRunReportText(input(run("failed", notMet)));
    expect(text).toContain(`${VERIFIED_SEMANTIC_LABEL}: no se cumple`);
    expect(text).toContain(`Interpretación: ${notMet.interpretation}`);
  });

  it("the HTML report shows it, escaped, and still has no script", () => {
    const snapshot = run("passed", { ...met, evidence: "Products <b>", interpretation: 'Dice "ok" & <script>alert(1)</script>' });
    const images: InlinedImages = new Map();
    const html = buildRunReportHtml(input(snapshot), images);
    expect(html).toContain(`${VERIFIED_SEMANTIC_LABEL}: Products &lt;b&gt;`);
    expect(html).toContain("Dice &quot;ok&quot; &amp; &lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain(VERIFIED_LITERAL_LABEL);
    expect(html).not.toContain("<script>alert");
  });

  it("the exported spec replays the evidence, not the paraphrase, and does not lose the case", () => {
    const spec = buildPlaywrightSpecFile(input(run("passed", met)));
    expect(spec.ok).toBe(true);
    if (!spec.ok) return;
    expect(spec.content).toContain('await expect(page.locator("body")).toContainText("Products");');
    expect(spec.content).not.toContain("catálogo de productos");
  });
});
