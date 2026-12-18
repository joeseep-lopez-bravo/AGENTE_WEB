import {
  COUNT_LABEL,
  RESULT_VIEW_LABEL,
  buildVerdict,
  formatReviewProgress,
  modelDisplayName,
  reviewProgress,
  stageModels,
  type ProgressLine,
  type ResultView,
  type RoundComparison,
  type RoundCounts,
  type CompletedState,
} from "../index";
import { useModelChoice } from "./context";
import { Disclosure } from "./Disclosure";
import { FocusHeading } from "./FocusHeading";
import { ModelSelect } from "./ModelSelect";

const COUNT_KEYS = ["problems", "questions", "testCases", "criteriaWithoutTest"] as const;
/** Before any case exists only these two counts mean something: "criteria without a test" would be every criterion. */
const ANALYSIS_COUNT_KEYS = ["problems", "questions"] as const;
const COUNT_TEST_ID: Record<(typeof COUNT_KEYS)[number], string> = {
  problems: "count-problems",
  questions: "count-questions",
  testCases: "count-test-cases",
  criteriaWithoutTest: "count-criteria-without-test",
};

/** Text for one change against the previous round. Words, never color. */
function describeChange(label: string, previous: number, current: number): string {
  if (previous === current) {
    return `${label}: sin cambios (${current})`;
  }
  const delta = Math.abs(current - previous);
  return `${label}: de ${previous} a ${current} (${delta} ${current > previous ? "más" : "menos"})`;
}

export function describeRoundChange(comparison: RoundComparison, withCases = true): string {
  if (!comparison.changed) {
    return "Sin cambios respecto a la ronda anterior.";
  }
  const parts = (withCases ? COUNT_KEYS : ANALYSIS_COUNT_KEYS).map((key) => describeChange(COUNT_LABEL[key], comparison[key].previous, comparison[key].current));
  return `Respecto a la ronda anterior: ${parts.join("; ")}.`;
}

interface ResultHeaderProps {
  readonly state: CompletedState;
  readonly counts: RoundCounts;
  readonly comparison: RoundComparison | null;
  readonly pendingQuestions: number;
  /** False while the result has no test cases: the header then counts problems and questions only (CH-25). */
  readonly withCases: boolean;
  /** The compact "what comes next" line (CH-26), or `null` when the chain does not apply to this result. */
  readonly progress: { readonly line: ProgressLine; readonly target: ResultView | null } | null;
  readonly onGoToView: (view: ResultView) => void;
  readonly onCopyPending: () => void;
  readonly onExport: () => void;
}

/** The answer first: verdict, proposal label, four counts, two actions and one progress line (W-09). */
export function ResultHeader({
  state,
  counts,
  comparison,
  pendingQuestions,
  withCases,
  progress: next,
  onGoToView,
  onCopyPending,
  onExport,
}: ResultHeaderProps) {
  const { response, review, round } = state;
  const { catalog } = useModelChoice();
  const verdict = buildVerdict(response.assessment);
  const progress = formatReviewProgress(reviewProgress(review));
  const { meta } = response;
  // Each later stage names its own model: a change made in the result applies to the next step only (AC-M5).
  const models = stageModels(response, state.chain);
  const stages = [
    { label: "Modelo de la mejora", model: models.improvement },
    { label: "Modelo de la verificación", model: models.verification },
    { label: "Modelo de los casos", model: models.cases },
  ].flatMap(({ label, model }) => (model === undefined ? [] : [{ label, model }]));
  const target = next?.target ?? null;

  return (
    <div className={`result-header result-header-${verdict.tone}`} data-test-id="result-header">
      <p className="eyebrow">
        Resultado de la revisión
        {round > 1 ? (
          <>
            {" "}
            <span className="chip chip-round" data-test-id="round-label">
              Ronda {round}
            </span>
          </>
        ) : null}
      </p>
      <FocusHeading id="result-heading" testId="result-heading">
        <span data-test-id="verdict">{verdict.label}</span>
      </FocusHeading>
      <p className="verdict-explanation" data-test-id="verdict-explanation">
        {verdict.explanation}
      </p>
      <p className="proposal-banner" data-test-id="proposal-label">
        Propuesta pendiente de revisión humana
      </p>

      {comparison === null ? null : (
        <p className="round-comparison" data-test-id="round-comparison">
          {describeRoundChange(comparison, withCases)}
        </p>
      )}

      <ul className="counts" aria-label="Resumen" data-test-id="counts">
        {(withCases ? COUNT_KEYS : ANALYSIS_COUNT_KEYS).map((key) => (
          <li key={key} className="count" data-test-id={COUNT_TEST_ID[key]}>
            <span className="count-value">{counts[key]}</span> <span className="count-label">{COUNT_LABEL[key]}</span>
          </li>
        ))}
      </ul>

      {next === null ? null : (
        <p className="next-step" data-test-id="chain-progress">
          <strong data-test-id="chain-progress-text">{next.line.text}</strong>
          {next.line.note === null ? null : (
            <>
              {" "}
              <span data-test-id="chain-progress-note">{next.line.note}</span>
            </>
          )}
          {target === null ? null : (
            <>
              {" "}
              <button
                type="button"
                className="button button-small button-link"
                data-test-id="chain-progress-go"
                onClick={() => onGoToView(target)}
              >
                Ir a {RESULT_VIEW_LABEL[target]}
              </button>
            </>
          )}
        </p>
      )}

      <div className="header-actions">
        <button
          type="button"
          className="button button-primary"
          aria-disabled={pendingQuestions === 0}
          aria-describedby={pendingQuestions === 0 ? "copy-pending-hint" : undefined}
          data-test-id="copy-pending-questions"
          onClick={onCopyPending}
        >
          Copiar preguntas pendientes
        </button>
        <button type="button" className="button button-primary" data-test-id="open-export" onClick={onExport}>
          Exportar
        </button>
        <p className="progress-line" data-test-id="review-progress">
          {progress}
        </p>
      </div>
      {pendingQuestions === 0 ? (
        <p id="copy-pending-hint" className="hint" data-test-id="copy-pending-hint">
          No hay preguntas pendientes que copiar.
        </p>
      ) : null}

      <Disclosure testId="technical-details" label="Detalles técnicos" className="disclosure-inline">
        <p className="muted" data-test-id="meta">
          Modelo que respondió: {modelDisplayName(catalog, meta.model)}. Intentos: {meta.attempts}.
          {meta.usage === undefined ? "" : ` Tokens: ${meta.usage.totalTokens}.`} Versión del contrato:{" "}
          {response.contractVersion}. Ronda: {round}. Valoración del agente: {response.assessment}.
        </p>
        {stages.length === 0 ? null : (
          <p className="muted" data-test-id="meta-stages">
            {stages.map(({ label, model }) => `${label}: ${modelDisplayName(catalog, model)}.`).join(" ")}
          </p>
        )}
        <ModelSelect testId="next-model" label="Modelo para los próximos pasos" />
      </Disclosure>
    </div>
  );
}
