import { AlertTriangle, CheckCircle2, XCircle } from "lucide-react";
import {
  ACTION_LABEL,
  COVERAGE_KIND_LABEL,
  MAIN_FLOW_COVERED_TEXT,
  MAIN_FLOW_MISSING_TEXT,
  PARTIAL_COVERAGE_INTRO,
  PARTIAL_COVERAGE_TITLE,
  RISK_LABEL,
  TECHNIQUE_LABEL,
  formatSourceRef,
  type CoverageOverview,
  type CoverageStatus,
  type TraceRow,
  type Traceability,
} from "../index";
import { testId } from "./ids";

const STATUS_TEXT: Record<CoverageStatus, string> = {
  covered: "Con pruebas",
  gap_declared: "Sin casos, con brecha declarada",
  uncovered: ACTION_LABEL.noTest,
};

function rowSummary(row: TraceRow): string | null {
  if (!row.flagged) {
    return null;
  }
  return row.status === "uncovered"
    ? "No tiene casos de prueba ni una brecha explicada por el agente."
    : "No tiene casos de prueba; el agente explicó por qué.";
}

/**
 * The coverage items of the two-stage design (K-11): the main flow at a glance, how many items have a case, a warning
 * when the agent could not satisfy every check, and each item with the cases that cover it. Meaning is never carried
 * by color alone: each state has its own words and an icon marked decorative.
 */
function CoverageItemsSection({ overview }: { readonly overview: CoverageOverview }) {
  const mainFlowCovered = overview.mainFlow === "covered";
  return (
    <section aria-labelledby="coverage-items-heading" data-test-id="coverage-items">
      <h3 id="coverage-items-heading" className="source-label">
        Elementos de cobertura
      </h3>
      <p data-test-id="coverage-main-flow">
        <span className={`chip ${mainFlowCovered ? "chip-coverage-covered" : "chip-coverage-uncovered"}`} data-test-id="coverage-main-flow-status">
          {mainFlowCovered ? <CheckCircle2 size={14} aria-hidden="true" /> : <XCircle size={14} aria-hidden="true" />}{" "}
          {mainFlowCovered ? MAIN_FLOW_COVERED_TEXT : MAIN_FLOW_MISSING_TEXT}
        </span>
      </p>
      <p className="muted" data-test-id="coverage-items-count">
        {overview.coveredCount} de {overview.itemCount} {overview.itemCount === 1 ? "elemento tiene" : "elementos tienen"} caso de prueba.
      </p>
      {overview.status === "partial" ? (
        <div className="notice notice-warning" role="status" data-test-id="coverage-partial-warning">
          <p>
            <AlertTriangle size={16} aria-hidden="true" /> <strong>{PARTIAL_COVERAGE_TITLE}.</strong> {PARTIAL_COVERAGE_INTRO}
          </p>
          <ul data-test-id="coverage-partial-checks">
            {overview.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {overview.rows.length === 0 ? null : (
        <div className="table-wrap">
          <table className="table" data-test-id="coverage-items-table">
            <caption className="sr-only">Elementos de cobertura de la historia, con la técnica, el riesgo y los casos de prueba que cubren cada uno</caption>
            <thead>
              <tr>
                <th scope="col">Elemento</th>
                <th scope="col">Técnica</th>
                <th scope="col">Riesgo</th>
                <th scope="col">Casos de prueba</th>
                <th scope="col">Estado</th>
              </tr>
            </thead>
            <tbody>
              {overview.rows.map(({ item, testCaseIds }) => {
                const base = testId("coverage-item", item.id);
                const covered = testCaseIds.length > 0;
                return (
                  <tr key={item.id} className={covered ? undefined : "row-flagged"} data-test-id={base}>
                    <th scope="row">
                      <span className="trace-label">
                        {item.id} · {COVERAGE_KIND_LABEL[item.kind]}
                      </span>
                      <span className="trace-text">{item.description}</span>
                      <span className="trace-text muted">Origen: {item.sourceRefs.map(formatSourceRef).join(", ")}</span>
                    </th>
                    <td>{TECHNIQUE_LABEL[item.technique]}</td>
                    <td>{RISK_LABEL[item.risk]}</td>
                    <td data-test-id={testId(base, "cases")}>{covered ? testCaseIds.join(", ") : "Ninguno"}</td>
                    <td>
                      <span className={`chip ${covered ? "chip-coverage-covered" : "chip-coverage-uncovered"}`} data-test-id={testId(base, "status")}>
                        {covered ? "Con caso" : "Sin caso"}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** The only place for gaps and traceability: each criterion with its cases and its declared gap (W-13), and the coverage items when the agent produced them (K-11). */
export function CoverageView({ traceability, overview = null }: { readonly traceability: Traceability; readonly overview?: CoverageOverview | null }) {
  const { flaggedCount, unlinkedTestCaseIds, unlinkedGaps } = traceability;
  return (
    <div data-test-id="view-coverage">
      {overview === null ? null : <CoverageItemsSection overview={overview} />}
      <p className={flaggedCount === 0 ? "muted" : "coverage-summary"} data-test-id="coverage-summary">
        {flaggedCount === 0
          ? "Todos los criterios tienen casos de prueba."
          : `${flaggedCount} ${flaggedCount === 1 ? "criterio no tiene" : "criterios no tienen"} casos de prueba.`}
      </p>
      <div className="table-wrap">
        <table className="table" data-test-id="coverage-table">
          <caption className="sr-only">Qué criterio tiene prueba: casos de prueba y brechas declaradas de la historia y de cada criterio</caption>
          <thead>
            <tr>
              <th scope="col">Criterio</th>
              <th scope="col">Casos de prueba</th>
              <th scope="col">Brecha declarada</th>
              <th scope="col">Estado</th>
            </tr>
          </thead>
          <tbody>
            {traceability.rows.map((row) => {
              const key = row.key.toLowerCase();
              const reason = rowSummary(row);
              return (
                <tr key={row.key} className={row.flagged ? "row-flagged" : undefined} data-test-id={testId("coverage-row", key)}>
                  <th scope="row">
                    <span className="trace-label">{row.label}</span>
                    <span className="trace-text">{row.text}</span>
                  </th>
                  <td>{row.testCaseIds.length === 0 ? "Ninguno" : row.testCaseIds.join(", ")}</td>
                  <td>
                    {row.gapReasons.length === 0 ? (
                      "Ninguna"
                    ) : (
                      <ul>
                        {row.gapReasons.map((gap, index) => (
                          <li key={`${index}-${gap}`}>{gap}</li>
                        ))}
                      </ul>
                    )}
                  </td>
                  <td>
                    <span className={`chip chip-coverage-${row.status}`} data-test-id={testId("coverage-status", key)}>
                      {STATUS_TEXT[row.status]}
                    </span>
                    {reason === null ? null : (
                      <span className="coverage-reason" data-test-id={testId("coverage-reason", key)}>
                        {reason}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {unlinkedGaps.length === 0 ? null : (
        <div data-test-id="coverage-unlinked-gaps">
          <p className="source-label">Brechas que no apuntan a un criterio</p>
          <ul>
            {unlinkedGaps.map((gap, index) => (
              <li key={`${index}-${gap.reason}`}>
                {formatSourceRef(gap.sourceRef)}: {gap.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
      {unlinkedTestCaseIds.length === 0 ? null : (
        <p data-test-id="coverage-unlinked-cases">
          Casos que no apuntan a ningún criterio ni a la historia: {unlinkedTestCaseIds.join(", ")}.
        </p>
      )}
    </div>
  );
}
