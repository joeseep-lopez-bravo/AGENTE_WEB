import type { CompletedResponse, StoryChange } from "@contract";
import {
  CHAIN_LABEL,
  CHANGE_KIND_LABEL,
  ERROR_CODE_LABEL,
  SEVERITY_LABEL,
  VERDICT_STATUS_LABEL,
  analysisOf,
  describeChange,
  describeDependencies,
  findingStatement,
  formatImprovedStory,
  groupChangesByTarget,
  isImprovementCurrent,
  summarizeVerification,
  type CompletedState,
  type DependencyView,
  type IdentifiedNewProblem,
  type ReviewDecision,
} from "../index";
import { useSessionApi } from "./context";
import { Disclosure } from "./Disclosure";
import { testId } from "./ids";

interface ImprovedStoryViewProps {
  readonly state: CompletedState;
  /** Set when "Revisar esta historia mejorada" cannot start; the reason is said next to the button. */
  readonly reviewRefusal: string | null;
  /** What happened to the last copy, said next to the button as well as in the live region. */
  readonly copyStatus: string;
  readonly onCopy: () => void;
  readonly onReviewImproved: () => void;
  readonly onExport: () => void;
  /** Opens the confirmation to propose the improvement again. */
  readonly onProposeAgain: () => void;
  readonly onGoToDependency: (dependency: DependencyView) => void;
}

function ChangeItem({ analysis, change }: { readonly analysis: CompletedResponse; readonly change: StoryChange }) {
  const quiet = change.kind === "reword";
  return (
    <li className={quiet ? "change change-quiet" : "change change-strong"} data-test-id="improved-change" data-kind={change.kind}>
      <p className="change-head">
        <span className={quiet ? "chip" : "chip chip-source"} data-test-id="improved-change-kind">
          {CHANGE_KIND_LABEL[change.kind]}
        </span>{" "}
        <span className="change-reason" data-test-id="improved-change-reason">
          {describeChange(analysis, change)}
        </span>
      </p>
      <dl className="change-diff">
        <dt>Antes</dt>
        <dd className="preline">{change.before}</dd>
        <dt>Después</dt>
        <dd className="preline">{change.after}</dd>
      </dl>
    </li>
  );
}

function NewProblemItem({
  problem,
  decision,
  onDecide,
}: {
  readonly problem: IdentifiedNewProblem;
  readonly decision: ReviewDecision;
  readonly onDecide: (decision: ReviewDecision) => void;
}) {
  const base = testId("new-problem", problem.id);
  return (
    <li className="new-problem" data-test-id={base}>
      <p>
        <span className="chip chip-source">{problem.id}</span>{" "}
        <span className={`chip chip-severity-${problem.severity}`}>
          <span className="sr-only">Severidad: </span>
          {SEVERITY_LABEL[problem.severity]}
        </span>{" "}
        {problem.explanation}
      </p>
      <p className="quote-text">
        <span className="source-label">Cita de la historia mejorada: </span>«{problem.quote}»
      </p>
      <div className="row-buttons" role="group" aria-label={`Decisión sobre el problema nuevo ${problem.id}`}>
        <button
          type="button"
          className={decision === "approved" ? "button button-small button-pressed" : "button button-small button-secondary"}
          aria-pressed={decision === "approved"}
          aria-label={`Aprobar el problema nuevo ${problem.id}: es un problema`}
          data-test-id={testId(base, "approve")}
          onClick={() => onDecide("approved")}
        >
          Aprobar
        </button>
        <button
          type="button"
          className={decision === "rejected" ? "button button-small button-pressed" : "button button-small button-secondary"}
          aria-pressed={decision === "rejected"}
          aria-label={`Descartar el problema nuevo ${problem.id}: no es un problema`}
          data-test-id={testId(base, "discard")}
          onClick={() => onDecide("rejected")}
        >
          Descartar
        </button>
        {decision === "pending" ? null : (
          <button
            type="button"
            className="button button-small button-link"
            aria-label={`Deshacer la decisión sobre el problema nuevo ${problem.id}`}
            data-test-id={testId(base, "undo")}
            onClick={() => onDecide("pending")}
          >
            Deshacer
          </button>
        )}
        <span className="chip" data-test-id={testId(base, "status")}>
          <span className="sr-only">Estado: </span>
          {decision === "approved" ? "Aprobado" : decision === "rejected" ? "Descartado" : "Pendiente"}
        </span>
      </div>
    </li>
  );
}

/**
 * The "Historia mejorada" view (CH-13 to CH-19): the verdict first, the actions, what is still undecided, and the
 * details (changes, verification) below. It is a proposal: nothing here approves the story, and there is no
 * approval per change.
 */
export function ImprovedStoryView({
  state,
  reviewRefusal,
  copyStatus,
  onCopy,
  onReviewImproved,
  onExport,
  onProposeAgain,
  onGoToDependency,
}: ImprovedStoryViewProps) {
  const { controller } = useSessionApi();
  const { chain, review, request, response } = state;
  const { improvement } = chain;
  const analysis = analysisOf(response, chain);
  if (improvement === null) {
    return null;
  }
  const { improved, verification } = improvement;
  const summary = summarizeVerification(improvement);
  const current = isImprovementCurrent(response, chain, review);
  const groups = groupChangesByTarget(improved.changes);
  const findingsById = new Map(analysis.findings.map((finding) => [finding.id, finding]));
  const newProblems = verification.status === "verified" ? verification.newProblems : [];

  return (
    <div className="improved-view" data-test-id="view-improved">
      <p className="improved-verdict" data-test-id="improved-verdict">
        {summary.sentence}
      </p>
      <p className="improved-labels">
        <span className="proposal-banner" data-test-id="improved-proposal-label">
          {CHAIN_LABEL.improvedPending}
        </span>
        {verification.status === "unverified" ? (
          <span className="chip chip-severity-major" data-test-id="improved-unverified-label">
            {CHAIN_LABEL.notVerified}
          </span>
        ) : null}
      </p>

      {verification.status === "unverified" ? (
        <div className="notice notice-warning" role="note" data-test-id="improved-verify-error">
          <p>
            <strong>Paso 2 de 2 (verificar la propuesta) no se completó.</strong> La historia mejorada se conserva, pero no se
            comprobó qué problemas resuelve. {ERROR_CODE_LABEL[verification.error.code]}: {verification.error.message}
          </p>
          {verification.error.retryable && current ? (
            <button
              type="button"
              className="button button-small button-secondary"
              data-test-id="improved-retry-verification"
              onClick={() => controller.retryVerification()}
            >
              Reintentar la verificación
            </button>
          ) : null}
        </div>
      ) : null}

      {current ? null : (
        <div className="notice notice-warning" role="note" data-test-id="improved-stale">
          <p>
            <strong>Esta propuesta quedó desactualizada.</strong> Cambió una respuesta, una marca «No aplica» o la decisión
            sobre un supuesto después de redactarla. Puede copiarla, pero su verificación no cuenta para cerrar la historia.
          </p>
          <button type="button" className="button button-small button-secondary" data-test-id="improved-propose-again" onClick={onProposeAgain}>
            Volver a proponer la historia mejorada
          </button>
        </div>
      )}

      <div className="button-row improved-actions">
        <button type="button" className="button button-primary" data-test-id="improved-copy" onClick={onCopy}>
          {CHAIN_LABEL.copyImproved}
        </button>
        <button type="button" className="button button-secondary" data-test-id="improved-review" onClick={onReviewImproved}>
          {CHAIN_LABEL.reviewImproved}
        </button>
        <button type="button" className="button button-secondary" data-test-id="improved-export" onClick={onExport}>
          Exportar
        </button>
      </div>
      {reviewRefusal === null ? null : (
        <div className="notice notice-error" role="alert" data-test-id="improved-review-refusal">
          {reviewRefusal}
        </div>
      )}
      <p className="muted" role="status" data-test-id="improved-copy-status">
        {copyStatus}
      </p>

      <section aria-labelledby="improved-open-heading" data-test-id="improved-open-items">
        <h3 id="improved-open-heading" className="section-title">
          {CHAIN_LABEL.stillUndecided}
        </h3>
        {improved.openItems.length === 0 ? (
          <p className="muted" data-test-id="improved-open-empty">
            No quedan puntos sin decidir.
          </p>
        ) : (
          <ul>
            {improved.openItems.map((item) => {
              const [source] = describeDependencies(analysis, [item.sourceId]);
              return (
                <li key={`${item.sourceId}-${item.text}`} data-test-id={testId("improved-open", item.sourceId)}>
                  {item.text}{" "}
                  <span className="muted">
                    {source === undefined || source.kind === "unknown" ? (
                      `Origen: ${item.sourceId}`
                    ) : (
                      <>
                        {source.kind === "question" ? "Pregunta de origen: " : "Origen: "}
                        <button
                          type="button"
                          className="button button-small button-link"
                          data-test-id={testId("improved-open", item.sourceId, "go")}
                          onClick={() => onGoToDependency(source)}
                        >
                          {source.id}
                        </button>
                      </>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {newProblems.length === 0 ? null : (
        <section aria-labelledby="improved-new-heading" data-test-id="improved-new-problems">
          <h3 id="improved-new-heading" className="section-title">
            Problemas nuevos
          </h3>
          <p className="hint">
            La verificación los encontró en la historia mejorada. «Descartar» significa que usted decide que no es un problema.
          </p>
          <ul className="plain-list">
            {newProblems.map((problem) => (
              <NewProblemItem
                key={problem.id}
                problem={problem}
                decision={chain.newProblemDecisions[problem.id] ?? "pending"}
                onDecide={(decision) => controller.setNewProblemDecision(problem.id, decision)}
              />
            ))}
          </ul>
        </section>
      )}

      <Disclosure
        testId="improved-changes"
        label={`Cambios respecto a la historia original (${improved.changes.length})`}
        defaultOpen
        className="improved-section"
      >
        {groups.length === 0 ? (
          <p className="muted" data-test-id="improved-changes-empty">
            El agente no cambió nada: no había respuestas que aplicar.
          </p>
        ) : (
          groups.map((group) => (
            <section key={group.target} className="change-group" data-test-id={testId("improved-group", group.target)}>
              <h4 className="source-label">{group.label}</h4>
              <ul className="plain-list">
                {group.changes.map((change, index) => (
                  <ChangeItem key={`${change.targetRef}-${index}`} analysis={analysis} change={change} />
                ))}
              </ul>
            </section>
          ))
        )}
      </Disclosure>

      {verification.status === "verified" ? (
        <Disclosure
          testId="improved-verification"
          label={`Verificación de cada problema original (${verification.verdicts.length})`}
          className="improved-section"
        >
          <p className="hint">
            Es una comprobación del agente sobre esta propuesta, no una aprobación de la historia.
          </p>
          {verification.verdicts.length === 0 ? (
            <p className="muted">El análisis no tenía problemas que verificar.</p>
          ) : (
            <ul className="plain-list">
              {verification.verdicts.map((verdict) => {
                const finding = findingsById.get(verdict.findingId);
                return (
                  <li key={verdict.findingId} className="verdict" data-test-id={testId("verdict", verdict.findingId)}>
                    <p>
                      <span className="chip chip-source">{verdict.findingId}</span>{" "}
                      <span className="chip" data-test-id={testId("verdict", verdict.findingId, "status")}>
                        {VERDICT_STATUS_LABEL[verdict.status]}
                      </span>{" "}
                      {finding === undefined ? null : findingStatement(finding)}
                    </p>
                    {verdict.quote === undefined ? null : (
                      <p className="quote-text">
                        <span className="source-label">Cita que lo justifica: </span>«{verdict.quote}»
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Disclosure>
      ) : null}

      <Disclosure testId="improved-full-text" label="Ver la historia mejorada completa" className="improved-section">
        <pre className="preview" tabIndex={0} aria-label="Historia mejorada" data-test-id="improved-full-text-body">
          {formatImprovedStory(improved, request.language)}
        </pre>
      </Disclosure>
    </div>
  );
}
