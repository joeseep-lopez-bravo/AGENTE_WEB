import { useCallback, useState } from "react";
import type { Assumption } from "@contract";
import {
  CHAIN_LABEL,
  PROBLEM_WITHOUT_QUESTION_LABEL,
  QUESTION_STATUS_LABEL,
  buildClarifiedRequest,
  countQuestions,
  getAssumptionReview,
  getQuestionReview,
  getQuestionStatus,
  hasDecisionsAtRisk,
  reviewAgainLabel,
  type ClarifiedRequestResult,
  type CompletedState,
  type QuestionItem,
  type ReviewState,
} from "../index";
import { useAnnounce, useSessionApi } from "./context";
import { DiscardedSection, type DiscardedEntry } from "./DiscardedSection";
import { AssumptionRow, QuestionRow } from "./QuestionRows";
import type { DispatchReview } from "./ReviewActions";
import { ReviewAgainDialog } from "./ReviewAgainDialog";

export interface QuestionFocus {
  readonly id: string;
  /** Increases on every jump, so jumping twice to the same question focuses it twice. */
  readonly token: number;
}

type Applied = Extract<ClarifiedRequestResult, { ok: true }>;

interface QuestionsViewProps {
  readonly state: CompletedState;
  readonly items: readonly QuestionItem[];
  readonly assumptions: readonly Assumption[];
  readonly review: ReviewState;
  readonly focus: QuestionFocus | null;
  readonly onReview: DispatchReview;
  readonly onCopyPending: () => void;
  readonly onExportFirst: () => void;
  /** Opens the preview of the improvement request (CH-11). Only offered with an answered question. */
  readonly onPropose: () => void;
}

/** The working list: answer the agent's questions, confirm its assumptions, review again (W-31..W-36). */
export function QuestionsView({ state, items, assumptions, review, focus, onReview, onCopyPending, onExportFirst, onPropose }: QuestionsViewProps) {
  const { controller } = useSessionApi();
  const announce = useAnnounce();
  const [applied, setApplied] = useState<Applied | null>(null);
  // The refusal belongs to the review state it was made against: any change clears it.
  const [refusal, setRefusal] = useState<{ readonly review: ReviewState; readonly message: string } | null>(null);
  const counts = countQuestions(review);
  // A discarded question leaves the list for its own section; it comes back with its problem (CH-52).
  const openItems = items.filter((item) => getQuestionStatus(review, item.id) !== "discarded");
  const discardedEntries: readonly DiscardedEntry[] = items
    .filter((item) => getQuestionStatus(review, item.id) === "discarded")
    .map((item) => ({
      id: item.id,
      heading: item.origin === "finding_without_question" ? `${PROBLEM_WITHOUT_QUESTION_LABEL} ${item.findingId ?? item.id}` : `Pregunta ${item.id}`,
      text: item.text,
      statusLabel: QUESTION_STATUS_LABEL.discarded,
      restoreLabel: `Restaurar pregunta ${item.id} y su problema`,
      onRestore: () => {
        if (item.findingId !== null) {
          onReview({ type: "set_decision", kind: "finding", id: item.findingId, decision: "pending" });
        }
      },
    }));

  const apply = () => {
    const result = buildClarifiedRequest(state.request, state.response, review);
    if (result.ok) {
      setRefusal(null);
      setApplied(result);
    } else {
      setRefusal({ review, message: result.message });
      announce(result.message);
    }
  };

  const closePreview = useCallback(() => setApplied(null), []);

  const autoCasesSetting = (
    <label className="checkbox" data-test-id="auto-cases-setting">
      <input
        type="checkbox"
        checked={state.autoCases}
        data-test-id="auto-cases-toggle"
        onChange={(event) => controller.setAutoCases(event.currentTarget.checked)}
      />
      {CHAIN_LABEL.autoCasesSetting}
    </label>
  );

  return (
    <div data-test-id="view-questions">
      {items.length === 0 ? (
        <>
          <p data-test-id="questions-empty">El agente no tiene preguntas para la historia.</p>
          <div className="view-toolbar">{autoCasesSetting}</div>
        </>
      ) : (
        <>
          <div className="view-toolbar">
            <button
              type="button"
              className="button button-primary"
              aria-disabled={counts.answered === 0}
              aria-describedby={counts.answered === 0 ? "questions-propose-hint" : undefined}
              data-test-id="questions-propose"
              onClick={() => {
                if (counts.answered > 0) {
                  onPropose();
                }
              }}
            >
              {CHAIN_LABEL.proposeImproved}
            </button>
            <button type="button" className="button button-secondary" data-test-id="questions-apply" onClick={apply}>
              {reviewAgainLabel(state.round + 1)}
            </button>
            <button
              type="button"
              className="button button-secondary"
              aria-disabled={counts.pending === 0}
              aria-describedby="questions-summary"
              data-test-id="questions-copy-pending"
              onClick={onCopyPending}
            >
              Copiar preguntas pendientes
            </button>
            {autoCasesSetting}
          </div>
          {counts.answered === 0 ? (
            <p id="questions-propose-hint" className="hint" data-test-id="questions-propose-hint">
              Responda al menos una pregunta para proponer la historia mejorada.
            </p>
          ) : null}
          <p id="questions-summary" className="muted" data-test-id="questions-summary">
            {counts.pending} pendientes, {counts.answered} respondidas, {counts.notApplicable} no aplican.
            {counts.discarded > 0 ? ` ${counts.discarded} descartadas.` : ""}
            {counts.pending === 0 ? " No hay preguntas pendientes que copiar." : ""}
          </p>
          {refusal !== null && refusal.review === review ? (
            <div className="notice notice-error" role="alert" data-test-id="review-again-refusal">
              {refusal.message}
            </div>
          ) : null}
          <ul className="question-list" aria-label="Preguntas">
            {openItems.map((item) => (
              <QuestionRow
                key={item.id}
                item={item}
                review={getQuestionReview(review, item.id)}
                focusToken={focus?.id === item.id ? focus.token : 0}
                onReview={onReview}
              />
            ))}
          </ul>
          <DiscardedSection idPrefix="questions-discarded" entries={discardedEntries} ariaLabel="Preguntas descartadas" />
        </>
      )}

      {assumptions.length === 0 ? null : (
        <section className="assumptions" aria-labelledby="assumptions-heading" data-test-id="assumptions">
          <h3 id="assumptions-heading" className="section-title">
            Supuestos por confirmar
          </h3>
          <p className="hint">
            Para escribir los casos, el agente dio estas cosas por ciertas. Confirme las correctas y marque las que no lo
            son. Se envían junto con sus respuestas.
          </p>
          <ul className="question-list">
            {assumptions.map((assumption) => (
              <AssumptionRow
                key={assumption.id}
                assumption={assumption}
                review={getAssumptionReview(review, assumption.id)}
                onReview={onReview}
              />
            ))}
          </ul>
        </section>
      )}

      {applied === null ? null : (
        <ReviewAgainDialog
          block={applied.clarificationsBlock}
          answeredCount={applied.answeredCount}
          assumptionCount={applied.assumptionCount}
          nextRound={state.round + 1}
          decisionsAtRisk={hasDecisionsAtRisk(state)}
          onExportFirst={onExportFirst}
          onCancel={closePreview}
          onConfirm={() => {
            controller.startNextRound(applied.request);
            setApplied(null);
          }}
        />
      )}
    </div>
  );
}
