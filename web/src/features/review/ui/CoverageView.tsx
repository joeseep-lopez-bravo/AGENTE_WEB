import { ACTION_LABEL, formatSourceRef, type CoverageStatus, type TraceRow, type Traceability } from "../index";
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

/** The only place for gaps and traceability: each criterion with its cases and its declared gap (W-13). */
export function CoverageView({ traceability }: { readonly traceability: Traceability }) {
  const { flaggedCount, unlinkedTestCaseIds, unlinkedGaps } = traceability;
  return (
    <div data-test-id="view-coverage">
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
