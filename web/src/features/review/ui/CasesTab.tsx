import {
  MINOR_ONLY_NOTICE,
  RESULT_VIEW_LABEL,
  buildAutomaticClosureNote,
  buildProgressLine,
  buildTabAvailability,
  coverageMetaOf,
  effectiveTestCase,
  isClosureConfirmed,
  progressTarget,
  type CompletedState,
  type DependencyView,
  type ResultView,
} from "../index";
import type { DispatchReview } from "./ReviewActions";
import { TestCasesView } from "./TestCasesView";
import { TestDataPanel } from "./TestDataPanel";

interface CasesTabProps {
  readonly state: CompletedState;
  readonly onClose: () => void;
  readonly onProvisional: () => void;
  readonly onGoToView: (view: ResultView) => void;
  readonly onGoToDependency: (dependency: DependencyView) => void;
  readonly onReview: DispatchReview;
  /** Opens "Ejecutar en la web". Absent when the application has no run service: the action is not offered. */
  readonly onRunOnWeb?: () => void;
  /** Why the action cannot be used right now, or `null` when it can. */
  readonly runDisabledReason?: string | null;
}

/**
 * The "Casos de prueba" tab. While no case exists it is locked: it says why, lists what is missing and keeps the
 * two ways forward in reach (CH-25, CH-27). With cases it shows them, labelled as provisional when the story was not closed.
 * With cases, "Ejecutar en la web" (X-21) runs them in a real browser: it needs at least one case and no other run going on.
 */
export function CasesTab({ state, onClose, onProvisional, onGoToView, onGoToDependency, onReview, onRunOnWeb, runDisabledReason = null }: CasesTabProps) {
  const { response, review, chain } = state;
  const availability = buildTabAvailability(response, review, chain);
  const { locked, notice, checklist, readyToClose, onlyMinorFindingsOpen } = availability.testCases;
  // Only an analysis can get its cases generated here; a full response already carries them.
  const generable = chain.cases !== null || response.mode === "analysis";
  const confirmed = isClosureConfirmed(response, review, chain);
  const closedAndCurrent = chain.cases?.closed === true && confirmed;
  const progress = buildProgressLine(response, review, chain);
  const target = progressTarget(response, review, chain);
  const automaticNote = buildAutomaticClosureNote(response, review, chain);

  const actions = generable ? (
    <div className="cases-actions" data-test-id="cases-actions">
      {readyToClose && !closedAndCurrent ? (
        <button type="button" className="button button-primary" data-test-id="close-story" onClick={onClose}>
          Cerrar historia y generar casos
        </button>
      ) : null}
      {closedAndCurrent ? null : (
        <div className="cases-provisional">
          <button type="button" className="button button-secondary" data-test-id="generate-provisional" onClick={onProvisional}>
            Generar casos provisionales
          </button>
          <p className="hint">Los casos provisionales pueden cambiar cuando se resuelvan los puntos abiertos.</p>
        </div>
      )}
    </div>
  ) : null;

  if (locked) {
    return (
      <div data-test-id="view-test-cases-locked">
        <p className="locked-notice" data-test-id="test-cases-locked-notice">
          {notice}
        </p>
        {checklist.length === 0 ? (
          <>
            <p data-test-id="test-cases-ready">La historia está lista para cerrar.</p>
            {onlyMinorFindingsOpen && !confirmed ? <p data-test-id="test-cases-minor-only">{MINOR_ONLY_NOTICE}</p> : null}
          </>
        ) : (
          <>
            <p className="source-label">Lo que falta:</p>
            <ul className="checklist" aria-label="Lo que falta para cerrar la historia" data-test-id="test-cases-checklist">
              {checklist.map((item) => (
                <li key={item.kind} data-test-id={`checklist-${item.kind}`}>
                  {item.text}
                </li>
              ))}
            </ul>
          </>
        )}
        {target === null ? null : (
          <p data-test-id="test-cases-next">
            <strong>{progress.text}.</strong>{" "}
            {target === "test-cases" ? null : (
              <button
                type="button"
                className="button button-small button-secondary"
                data-test-id="test-cases-go-next"
                onClick={() => onGoToView(target)}
              >
                Ir a {RESULT_VIEW_LABEL[target]}
              </button>
            )}
          </p>
        )}
        {actions}
      </div>
    );
  }

  return (
    <div data-test-id="view-test-cases-wrap">
      {automaticNote === null ? null : (
        <div className="notice" role="note" data-test-id="cases-auto-note">
          <p>{automaticNote.text}</p>
          <p data-test-id="cases-auto-answers">Respuestas usadas: {automaticNote.answers.total}.</p>
          {automaticNote.limitations.length === 0 ? null : (
            <>
              <p className="source-label">Limitaciones aceptadas:</p>
              <ul data-test-id="cases-auto-limitations">
                {automaticNote.limitations.map((limitation) =>
                  limitation.kind === "not_applicable_question" ? (
                    <li key={`q-${limitation.questionId}`}>
                      {limitation.questionId}: {limitation.text}
                    </li>
                  ) : (
                    <li key={`f-${limitation.findingId}`}>
                      Observación menor {limitation.findingId}: {limitation.text}
                    </li>
                  ),
                )}
              </ul>
            </>
          )}
        </div>
      )}
      {chain.cases === null ? null : (
        <p className="muted" data-test-id="cases-basis">
          {chain.cases.closed
            ? confirmed
              ? "Casos generados con la historia cerrada."
              : "Estos casos se generaron con la historia cerrada, pero la historia cambió después: pueden estar desactualizados."
            : "Estos casos se generaron sin cerrar la historia: pueden cambiar cuando se resuelvan los puntos abiertos."}
        </p>
      )}
      {actions}
      {onRunOnWeb === undefined || response.testCases.length === 0 ? null : (
        <div className="cases-actions" data-test-id="cases-run-actions">
          <div className="cases-provisional">
            <button
              type="button"
              className="button button-secondary"
              aria-disabled={runDisabledReason !== null}
              data-test-id="run-on-web"
              onClick={() => (runDisabledReason === null ? onRunOnWeb() : undefined)}
            >
              Ejecutar en la web
            </button>
            <p className="hint" data-test-id="run-on-web-hint">
              {runDisabledReason ??
                "Ejecuta los casos aprobados en un navegador real y muestra cuáles pasan y cuáles fallan. Cada resultado queda pendiente de revisión humana."}
            </p>
          </div>
        </div>
      )}
      {response.testCases.length === 0 ? null : (
        <TestDataPanel cases={response.testCases.map((testCase) => effectiveTestCase(testCase, review))} />
      )}
      <TestCasesView
        testCases={response.testCases}
        assumptions={response.assumptions}
        review={review}
        response={response}
        coverageItems={coverageMetaOf(response, chain.cases?.meta).coverageItems ?? []}
        onReview={onReview}
        onGoToDependency={onGoToDependency}
        language={state.request.language}
      />
    </div>
  );
}
