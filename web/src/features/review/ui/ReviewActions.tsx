import { memo, useId, useState } from "react";
import {
  ACTION_LABEL,
  DECISION_LABEL,
  FINDING_DECISION_LABEL,
  type ItemKind,
  type ReviewAction,
  type ReviewDecision,
} from "../index";
import { ConfirmDialog } from "./ConfirmDialog";
import { testId } from "./ids";

export type DispatchReview = (action: ReviewAction) => void;

const NOUN: Record<ItemKind, string> = { finding: "problema", testCase: "caso de prueba" };
const ID_PREFIX: Record<ItemKind, string> = { finding: "finding", testCase: "test-case" };

/**
 * Review state as text (never color alone). The hidden prefix gives the screen reader context. A problem reads
 * "Descartado", not "Rechazado" (CH-55).
 */
export function DecisionChip({
  decision,
  base,
  kind = "testCase",
}: {
  readonly decision: ReviewDecision;
  readonly base: string;
  readonly kind?: ItemKind;
}) {
  return (
    <span className={`chip chip-${decision}`} data-test-id={testId(base, "status")}>
      <span className="sr-only">Estado: </span>
      {(kind === "finding" ? FINDING_DECISION_LABEL : DECISION_LABEL)[decision]}
    </span>
  );
}

interface FindingActionsProps {
  readonly itemId: string;
  readonly decision: ReviewDecision;
  readonly hasComment: boolean;
  readonly commentOpen: boolean;
  readonly commentBoxId: string;
  /** The question "Comentar" leads to, or `null` when the problem has none and the comment opens in the row. */
  readonly questionId: string | null;
  readonly onToggleComment: () => void;
  readonly onGoToQuestion: (questionId: string) => void;
  readonly onReview: DispatchReview;
}

/**
 * The actions of a problem (CH-50..CH-52). There is no "Aprobar": a problem is commented or discarded.
 * "Rechazar" discards it and its question in one step. "Comentar" leads to the question of the problem and,
 * only when it has none (a minor problem), opens the comment in the row. "Deshacer" appears only for an
 * approved problem that an older file carried.
 */
export const FindingActions = memo(function FindingActions({
  itemId,
  decision,
  hasComment,
  commentOpen,
  commentBoxId,
  questionId,
  onToggleComment,
  onGoToQuestion,
  onReview,
}: FindingActionsProps) {
  const base = testId(ID_PREFIX.finding, itemId);
  const toQuestion = questionId !== null;
  return (
    <div className="row-buttons" role="group" aria-label={`Revisión de problema ${itemId}`}>
      <button
        type="button"
        className="button button-small button-secondary"
        aria-label={`Rechazar problema ${itemId}`}
        data-test-id={testId(base, "reject")}
        onClick={() => onReview({ type: "set_decision", kind: "finding", id: itemId, decision: "rejected" })}
      >
        Rechazar
      </button>
      {decision === "approved" ? (
        <button
          type="button"
          className="button button-small button-link"
          aria-label={`Deshacer la decisión sobre problema ${itemId}`}
          data-test-id={testId(base, "undo")}
          onClick={() => onReview({ type: "set_decision", kind: "finding", id: itemId, decision: "pending" })}
        >
          {ACTION_LABEL.undo}
        </button>
      ) : null}
      <button
        type="button"
        className="button button-small button-link"
        {...(toQuestion ? {} : { "aria-expanded": commentOpen, "aria-controls": commentBoxId })}
        aria-label={
          toQuestion
            ? `Comentar problema ${itemId}: ir a su pregunta ${questionId}`
            : `${commentOpen ? "Ocultar el comentario" : hasComment ? "Ver el comentario" : "Comentar"} sobre problema ${itemId}`
        }
        data-test-id={testId(base, "comment-toggle")}
        onClick={() => (questionId === null ? onToggleComment() : onGoToQuestion(questionId))}
      >
        {toQuestion ? "Comentar" : commentOpen ? "Ocultar comentario" : hasComment ? "Ver comentario" : "Comentar"}
      </button>
    </div>
  );
});

interface DecisionActionsProps {
  readonly kind: ItemKind;
  readonly itemId: string;
  readonly decision: ReviewDecision;
  readonly hasComment: boolean;
  readonly commentOpen: boolean;
  readonly commentBoxId: string;
  readonly onToggleComment: () => void;
  readonly onReview: DispatchReview;
}

/**
 * One-click Approve and Reject (`aria-pressed`), Undo only when there is a decision, and a
 * button that opens the comment on demand (W-16). The state also shows as text in the row chip.
 */
export const DecisionActions = memo(function DecisionActions({
  kind,
  itemId,
  decision,
  hasComment,
  commentOpen,
  commentBoxId,
  onToggleComment,
  onReview,
}: DecisionActionsProps) {
  const base = testId(ID_PREFIX[kind], itemId);
  const noun = NOUN[kind];
  const set = (next: ReviewDecision) => {
    if (next !== decision) {
      onReview({ type: "set_decision", kind, id: itemId, decision: next });
    }
  };
  return (
    <div className="row-buttons" role="group" aria-label={`Revisión de ${noun} ${itemId}`}>
      <button
        type="button"
        className={decision === "approved" ? "button button-small button-pressed" : "button button-small button-secondary"}
        aria-pressed={decision === "approved"}
        aria-label={`Aprobar ${noun} ${itemId}`}
        data-test-id={testId(base, "approve")}
        onClick={() => set("approved")}
      >
        Aprobar
      </button>
      <button
        type="button"
        className={decision === "rejected" ? "button button-small button-pressed" : "button button-small button-secondary"}
        aria-pressed={decision === "rejected"}
        aria-label={`Rechazar ${noun} ${itemId}`}
        data-test-id={testId(base, "reject")}
        onClick={() => set("rejected")}
      >
        Rechazar
      </button>
      {decision === "pending" ? null : (
        <button
          type="button"
          className="button button-small button-link"
          aria-label={`Deshacer la decisión sobre ${noun} ${itemId}`}
          data-test-id={testId(base, "undo")}
          onClick={() => set("pending")}
        >
          {ACTION_LABEL.undo}
        </button>
      )}
      <button
        type="button"
        className="button button-small button-link"
        aria-expanded={commentOpen}
        aria-controls={commentBoxId}
        aria-label={`${commentOpen ? "Ocultar el comentario" : hasComment ? "Ver el comentario" : "Comentar"} sobre ${noun} ${itemId}`}
        data-test-id={testId(base, "comment-toggle")}
        onClick={onToggleComment}
      >
        {commentOpen ? "Ocultar comentario" : hasComment ? "Ver comentario" : "Comentar"}
      </button>
    </div>
  );
});

interface CommentBoxProps {
  readonly kind: ItemKind;
  readonly itemId: string;
  readonly comment: string;
  readonly boxId: string;
  readonly onReview: DispatchReview;
}

/** Optional comment, mounted only while open. The text lives in the review state, so closing keeps it. */
export const CommentBox = memo(function CommentBox({ kind, itemId, comment, boxId, onReview }: CommentBoxProps) {
  const fieldId = useId();
  return (
    <div id={boxId} className="comment-box">
      <label htmlFor={fieldId}>
        Comentario sobre {itemId} <span className="muted">(opcional)</span>
      </label>
      <textarea
        id={fieldId}
        rows={2}
        value={comment}
        autoFocus
        data-test-id={testId(ID_PREFIX[kind], itemId, "comment")}
        onChange={(event) => onReview({ type: "set_comment", kind, id: itemId, comment: event.currentTarget.value })}
      />
    </div>
  );
});

/** Chip that tells the row has a comment, so a closed comment is never invisible. */
export function CommentIndicator({ base }: { readonly base: string }) {
  return (
    <span className="chip" data-test-id={testId(base, "has-comment")}>
      Con comentario
    </span>
  );
}

interface SelectModeToggleProps {
  readonly idPrefix: string;
  readonly active: boolean;
  readonly onToggle: () => void;
}

/** Bulk selection exists only inside this mode, which starts off (W-17). */
export function SelectModeToggle({ idPrefix, active, onToggle }: SelectModeToggleProps) {
  return (
    <button
      type="button"
      className={active ? "button button-small button-pressed" : "button button-small button-secondary"}
      aria-pressed={active}
      data-test-id={`${idPrefix}-select-mode`}
      onClick={onToggle}
    >
      Seleccionar varios
    </button>
  );
}

export function RowCheckbox({
  base,
  itemId,
  selected,
  onToggle,
}: {
  readonly base: string;
  readonly itemId: string;
  readonly selected: boolean;
  readonly onToggle: (id: string) => void;
}) {
  return (
    <input
      type="checkbox"
      className="row-checkbox"
      checked={selected}
      aria-label={`Seleccionar ${itemId}`}
      data-test-id={testId(base, "select")}
      onChange={() => onToggle(itemId)}
    />
  );
}

interface BulkToolbarProps {
  /** Prefix for the `data-test-id`s, for example `findings` or `test-cases`. */
  readonly idPrefix: string;
  /** Plural noun used in the messages. */
  readonly noun: string;
  readonly visibleIds: readonly string[];
  readonly selectedIds: ReadonlySet<string>;
  readonly onSelectVisible: () => void;
  readonly onClearSelection: () => void;
  readonly onApply: (decision: ReviewDecision, ids: readonly string[]) => void;
  /** Problems: there is no approval, the only bulk action discards the selection and its questions (CH-50, CH-52). */
  readonly discardOnly?: boolean;
}

const BULK_BUTTONS: readonly { decision: ReviewDecision; label: string; suffix: string }[] = [
  { decision: "approved", label: "Aprobar selección", suffix: "approve" },
  { decision: "rejected", label: "Rechazar selección", suffix: "reject" },
  { decision: "pending", label: "Volver a pendiente", suffix: "pending" },
];

const DISCARD_BUTTONS: readonly { decision: ReviewDecision; label: string; suffix: string }[] = [
  { decision: "rejected", label: "Rechazar selección", suffix: "reject" },
];

const DECISION_PHRASE: Record<ReviewDecision, string> = {
  approved: "aprobados",
  rejected: "rechazados",
  pending: "pendientes",
};

/**
 * Bulk actions act only on an explicit selection of the visible items and ask for
 * confirmation showing the count (W-17, AC-W8).
 */
export function BulkToolbar({
  idPrefix,
  noun,
  visibleIds,
  selectedIds,
  onSelectVisible,
  onClearSelection,
  onApply,
  discardOnly = false,
}: BulkToolbarProps) {
  const hintId = useId();
  const [asking, setAsking] = useState<ReviewDecision | null>(null);
  const effective = visibleIds.filter((id) => selectedIds.has(id));
  const empty = effective.length === 0;

  return (
    <div className="bulk" role="group" aria-label={`Acciones sobre varios ${noun}`} data-test-id={`${idPrefix}-bulk`}>
      <p className="bulk-count" data-test-id={`${idPrefix}-selected-count`}>
        {effective.length} {effective.length === 1 ? "seleccionado" : "seleccionados"} de {visibleIds.length} visibles
      </p>
      <div className="button-row">
        <button
          type="button"
          className="button button-small button-secondary"
          data-test-id={`${idPrefix}-select-visible`}
          onClick={onSelectVisible}
        >
          Seleccionar visibles
        </button>
        <button
          type="button"
          className="button button-small button-secondary"
          data-test-id={`${idPrefix}-clear-selection`}
          onClick={onClearSelection}
        >
          Limpiar selección
        </button>
        {(discardOnly ? DISCARD_BUTTONS : BULK_BUTTONS).map((button) => (
          <button
            key={button.decision}
            type="button"
            className="button button-small button-secondary"
            aria-disabled={empty}
            aria-describedby={hintId}
            data-test-id={`${idPrefix}-bulk-${button.suffix}`}
            onClick={() => {
              if (!empty) {
                setAsking(button.decision);
              }
            }}
          >
            {button.label}
          </button>
        ))}
      </div>
      <p id={hintId} className="hint" data-test-id={`${idPrefix}-bulk-hint`}>
        {empty
          ? `Marque con su casilla uno o más ${noun}, o use "Seleccionar visibles", para activar las acciones.`
          : `Las acciones se aplican solo a los ${effective.length} ${noun} seleccionados y piden confirmación.`}
      </p>
      {asking === null ? null : (
        <ConfirmDialog
          title="Confirmar acción sobre varios"
          description={
            discardOnly
              ? `Se descartarán ${effective.length} ${noun} y sus preguntas. Podrá restaurarlos desde «Descartados». Solo cambia la selección.`
              : `Se marcarán ${effective.length} ${noun} como ${DECISION_PHRASE[asking]}. Solo cambia la selección.`
          }
          confirmLabel={`Confirmar (${effective.length})`}
          testIdPrefix={`${idPrefix}-bulk-confirm`}
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            onApply(asking, effective);
            setAsking(null);
          }}
        />
      )}
    </div>
  );
}
