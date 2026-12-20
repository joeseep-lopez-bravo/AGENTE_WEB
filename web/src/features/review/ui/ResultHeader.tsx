import type { ReactNode } from "react";
import { motion } from "motion/react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  HelpCircle,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  UserCheck,
  XCircle,
} from "lucide-react";
import {
  COUNT_LABEL,
  RESULT_VIEW_LABEL,
  buildVerdict,
  formatReviewProgress,
  modelDisplayName,
  reviewProgress,
  stageModels,
  type CompletedState,
  type ProgressLine,
  type ResultView,
  type RoundComparison,
  type RoundCounts,
} from "../index";
import { useModelChoice } from "./context";
import { Disclosure } from "./Disclosure";
import { FocusHeading } from "./FocusHeading";
import { ModelSelect } from "./ModelSelect";

const EXECUTIVE_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

const COUNT_KEYS = ["problems", "questions", "testCases", "criteriaWithoutTest"] as const;
const ANALYSIS_COUNT_KEYS = ["problems", "questions"] as const;
type CountKey = (typeof COUNT_KEYS)[number];

const COUNT_TEST_ID: Record<CountKey, string> = {
  problems: "count-problems",
  questions: "count-questions",
  testCases: "count-test-cases",
  criteriaWithoutTest: "count-criteria-without-test",
};

function countIcon(key: CountKey): ReactNode {
  switch (key) {
    case "problems":
      return <AlertTriangle size={18} aria-hidden="true" />;
    case "questions":
      return <HelpCircle size={18} aria-hidden="true" />;
    case "testCases":
      return <ClipboardCheck size={18} aria-hidden="true" />;
    case "criteriaWithoutTest":
      return <ShieldAlert size={18} aria-hidden="true" />;
  }
}

function verdictIcon(tone: string): ReactNode {
  switch (tone) {
    case "positive":
      return <CheckCircle2 size={22} aria-hidden="true" />;
    case "warning":
      return <AlertTriangle size={22} aria-hidden="true" />;
    case "negative":
      return <XCircle size={22} aria-hidden="true" />;
    default:
      return <Activity size={22} aria-hidden="true" />;
  }
}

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
  const parts = (withCases ? COUNT_KEYS : ANALYSIS_COUNT_KEYS).map((key) =>
    describeChange(COUNT_LABEL[key], comparison[key].previous, comparison[key].current),
  );
  return `Respecto a la ronda anterior: ${parts.join("; ")}.`;
}

interface ResultHeaderProps {
  readonly state: CompletedState;
  readonly counts: RoundCounts;
  readonly comparison: RoundComparison | null;
  readonly pendingQuestions: number;
  readonly withCases: boolean;
  readonly progress: { readonly line: ProgressLine; readonly target: ResultView | null } | null;
  readonly onGoToView: (view: ResultView) => void;
  readonly onCopyPending: () => void;
  readonly onExport: () => void;
}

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
  const progress = formatReviewProgress(reviewProgress(review, response));
  const { meta } = response;
  const models = stageModels(response, state.chain);
  const stages = [
    { label: "Modelo de la mejora", model: models.improvement },
    { label: "Modelo de la verificación", model: models.verification },
    { label: "Modelo de los casos", model: models.cases },
  ].flatMap(({ label, model }) => (model === undefined ? [] : [{ label, model }]));
  const target = next?.target ?? null;

  return (
    <div className={`result-header result-header-${verdict.tone}`} data-test-id="result-header">
      <div className="result-header-top">
        <div>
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
          <div className="verdict-title-wrap">
            <span className="verdict-icon">{verdictIcon(verdict.tone)}</span>
            <FocusHeading id="result-heading" testId="result-heading">
              <span data-test-id="verdict">{verdict.label}</span>
            </FocusHeading>
          </div>
        </div>
        <p className="proposal-banner" data-test-id="proposal-label">
          <UserCheck size={15} aria-hidden="true" />
          Propuesta pendiente de revisión humana
        </p>
      </div>

      <p className="verdict-explanation" data-test-id="verdict-explanation">
        {verdict.explanation}
      </p>

      {comparison === null ? null : (
        <p className="round-comparison" data-test-id="round-comparison">
          {describeRoundChange(comparison, withCases)}
        </p>
      )}

      <ul className="counts" aria-label="Resumen" data-test-id="counts">
        {(withCases ? COUNT_KEYS : ANALYSIS_COUNT_KEYS).map((key, index) => (
          <motion.li
            key={key}
            className={`count count-${key}`}
            data-test-id={COUNT_TEST_ID[key]}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, delay: index * 0.045, ease: EXECUTIVE_EASE }}
          >
            <span className="count-icon">{countIcon(key)}</span>
            <span className="count-body">
              <span className="count-value">{counts[key]}</span>{" "}
              <span className="count-label">{COUNT_LABEL[key]}</span>
            </span>
          </motion.li>
        ))}
      </ul>

      {next === null ? null : (
        <p className="next-step" data-test-id="chain-progress">
          <Sparkles size={16} aria-hidden="true" />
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
                <ArrowRight size={14} aria-hidden="true" />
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
          <Copy size={15} aria-hidden="true" />
          Copiar preguntas pendientes
        </button>
        <button type="button" className="button button-primary" data-test-id="open-export" onClick={onExport}>
          <Download size={15} aria-hidden="true" />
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

      <Disclosure
        testId="technical-details"
        label={
          <>
            <SlidersHorizontal size={14} aria-hidden="true" />
            Detalles técnicos
          </>
        }
        className="disclosure-inline"
      >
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