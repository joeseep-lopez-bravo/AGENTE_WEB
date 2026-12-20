import { memo, useEffect, useId, useRef, useState } from "react";
import {
  ASSUMPTION_STATE_LABEL,
  PROBLEM_WITHOUT_QUESTION_LABEL,
  QUESTION_STATUS_LABEL,
  formatSourceRef,
  questionStatus,
  type AssumptionReview,
  type AssumptionState,
  type QuestionItem,
  type QuestionReview,
} from "../index";
import type { Assumption } from "@contract";
import { useAnnounce } from "./context";
import { LimitedTextarea } from "./LimitedTextarea";
import type { DispatchReview } from "./ReviewActions";
import { testId } from "./ids";

/** How long the jump highlight stays. Decoration only: nothing depends on it. */
const QUESTION_HIGHLIGHT_MS = 2500;

interface QuestionRowProps {
  readonly item: QuestionItem;
  readonly review: QuestionReview;
  /** Changes when the user jumps here from a problem; the row then moves focus to its answer field. */
  readonly focusToken: number;
  readonly onReview: DispatchReview;
}

/** One question: its text once, its status and its answer field (W-31). */
export const QuestionRow = memo(function QuestionRow({ item, review, focusToken, onReview }: QuestionRowProps) {
  const announce = useAnnounce();
  const textId = useId();
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);
  const status = questionStatus(review);
  const base = testId("question", item.id);
  const previousStatus = useRef(status);
  const [highlighted, setHighlighted] = useState(false);

  useEffect(() => {
    if (previousStatus.current !== status) {
      previousStatus.current = status;
      announce(
        item.origin === "finding_without_question"
          ? `${PROBLEM_WITHOUT_QUESTION_LABEL} ${item.findingId ?? item.id}: ${QUESTION_STATUS_LABEL[status]}.`
          : `Pregunta ${item.id}: ${QUESTION_STATUS_LABEL[status]}.`,
      );
    }
  }, [announce, item.findingId, item.id, item.origin, status]);

  useEffect(() => {
    if (focusToken > 0) {
      const field = fieldRef.current;
      field?.focus();
      field?.scrollIntoView?.({ block: "center" });
      // A static outline, not an animation, so it also works with reduced motion. It is only a hint: it clears itself.
      setHighlighted(true);
      const timer = window.setTimeout(() => setHighlighted(false), QUESTION_HIGHLIGHT_MS);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [focusToken]);

  const notApplicable = status === "not_applicable";
  const withoutQuestion = item.origin === "finding_without_question";
  const answerLabel = withoutQuestion
    ? `Cómo se resuelve ${item.findingId ?? item.id} (opcional)`
    : `Respuesta a ${item.id} (opcional)`;
  return (
    <li className={highlighted ? "question question-highlight" : "question"} data-test-id={base}>
      <div className="question-head">
        {withoutQuestion ? (
          <span className="chip chip-source" data-test-id={testId(base, "kind")}>
            {PROBLEM_WITHOUT_QUESTION_LABEL}
          </span>
        ) : null}
        <span className="chip chip-source" data-test-id={testId(base, "source")}>
          <span className="sr-only">Fuente: </span>
          {formatSourceRef(item.sourceRef)}
        </span>
        <span className={`chip chip-question-${status}`} data-test-id={testId(base, "status")}>
          <span className="sr-only">Estado: </span>
          {QUESTION_STATUS_LABEL[status]}
        </span>
        {item.findingId === null ? null : (
          <span className="muted" data-test-id={testId(base, "finding")}>
            Viene del problema {item.findingId}
          </span>
        )}
      </div>
      <p id={textId} className="question-text" data-test-id={testId(base, "text")}>
        <span className="question-id">{item.id}</span> {item.text}
      </p>
      <LimitedTextarea
        testId={testId(base, "answer")}
        label={answerLabel}
        initialValue={review.answer}
        readOnly={notApplicable}
        describedBy={textId}
        hint={notApplicable ? "Marcada como No aplica. Quite la marca para escribir una respuesta." : undefined}
        inputRef={(element) => {
          fieldRef.current = element;
        }}
        onValidChange={(answer) => onReview({ type: "set_answer", id: item.id, answer })}
      />
      <button
        type="button"
        className="button button-small button-secondary"
        aria-pressed={notApplicable}
        data-test-id={testId(base, "not-applicable")}
        onClick={() => onReview({ type: "set_question_not_applicable", id: item.id, notApplicable: !notApplicable })}
      >
        {notApplicable ? "Quitar No aplica" : "Marcar como No aplica"}
      </button>
    </li>
  );
});

interface AssumptionRowProps {
  readonly assumption: Assumption;
  readonly review: AssumptionReview;
  readonly onReview: DispatchReview;
}

const ASSUMPTION_CHOICES: readonly { state: Exclude<AssumptionState, "unreviewed">; suffix: string }[] = [
  { state: "confirmed", suffix: "confirm" },
  { state: "incorrect", suffix: "incorrect" },
];

/** An assumption of the agent to confirm or correct (W-36). Pressing the chosen button again clears the choice. */
export const AssumptionRow = memo(function AssumptionRow({ assumption, review, onReview }: AssumptionRowProps) {
  const base = testId("assumption", assumption.id);
  const announce = useAnnounce();
  const choose = (state: AssumptionState) => {
    const next = review.state === state ? "unreviewed" : state;
    onReview({ type: "set_assumption_state", id: assumption.id, state: next });
    announce(`Supuesto ${assumption.id}: ${ASSUMPTION_STATE_LABEL[next]}.`);
  };
  return (
    <li className="question" data-test-id={base}>
      <div className="question-head">
        <span className="chip chip-source">{formatSourceRef(assumption.sourceRef)}</span>
        <span className={`chip chip-assumption-${review.state}`} data-test-id={testId(base, "state")}>
          <span className="sr-only">Estado: </span>
          {ASSUMPTION_STATE_LABEL[review.state]}
        </span>
      </div>
      <p className="question-text" data-test-id={testId(base, "statement")}>
        <span className="question-id">{assumption.id}</span> {assumption.statement}
      </p>
      <div className="row-buttons" role="group" aria-label={`Supuesto ${assumption.id}`}>
        {ASSUMPTION_CHOICES.map((choice) => (
          <button
            key={choice.state}
            type="button"
            className={review.state === choice.state ? "button button-small button-pressed" : "button button-small button-secondary"}
            aria-pressed={review.state === choice.state}
            aria-label={`${ASSUMPTION_STATE_LABEL[choice.state]}: supuesto ${assumption.id}`}
            data-test-id={testId(base, choice.suffix)}
            onClick={() => choose(choice.state)}
          >
            {ASSUMPTION_STATE_LABEL[choice.state]}
          </button>
        ))}
      </div>
      {review.state === "incorrect" ? (
        <LimitedTextarea
          testId={testId(base, "correction")}
          label={`Corrección de ${assumption.id} (opcional)`}
          initialValue={review.correction}
          rows={2}
          onValidChange={(correction) => onReview({ type: "set_assumption_correction", id: assumption.id, correction })}
        />
      ) : null}
    </li>
  );
});
