import { memo, useCallback, useId, useMemo, useState } from "react";
import type { Finding, ReviewRequest } from "@contract";
import {
  CATEGORY_LABEL,
  FINDING_DECISION_LABEL,
  NO_FINDING_FILTER,
  QUESTION_STATUS_LABEL,
  SEVERITY_LABEL,
  filterFindings,
  findQuestionForFinding,
  findingStatement,
  formatSourceRef,
  getFindingReview,
  getQuestionStatus,
  sortFindingsBySeverity,
  type FindingFilter,
  type FindingReview,
  type QuestionItem,
  type QuestionStatus,
  type ReviewDecision,
  type ReviewState,
} from "../index";
import { Disclosure } from "./Disclosure";
import { FilterSelect, optionsFromLabels } from "./FilterSelect";
import {
  BulkToolbar,
  CommentBox,
  CommentIndicator,
  DecisionChip,
  FindingActions,
  RowCheckbox,
  SelectModeToggle,
  type DispatchReview,
} from "./ReviewActions";
import { DiscardNotice, DiscardedSection, type DiscardedEntry } from "./DiscardedSection";
import { RowShell } from "./RowShell";
import { QuoteExcerpt, SubmittedText } from "./SourceText";
import { testId } from "./ids";

interface FindingRowProps {
  readonly finding: Finding;
  readonly item: FindingReview;
  readonly request: ReviewRequest;
  readonly question: QuestionItem | null;
  readonly questionStatus: QuestionStatus | null;
  readonly selectMode: boolean;
  readonly selected: boolean;
  readonly onToggleSelect: (id: string) => void;
  readonly onReview: DispatchReview;
  readonly onGoToQuestion: (questionId: string) => void;
}

const FindingRow = memo(function FindingRow({
  finding,
  item,
  request,
  question,
  questionStatus,
  selectMode,
  selected,
  onToggleSelect,
  onReview,
  onGoToQuestion,
}: FindingRowProps) {
  const base = testId("finding", finding.id);
  const commentBoxId = useId();
  const [commentOpen, setCommentOpen] = useState(false);
  const toggleComment = useCallback(() => setCommentOpen((value) => !value), []);
  const hasComment = item.comment.trim().length > 0;
  const withoutQuestion = question?.origin === "finding_without_question";

  return (
    <RowShell
      testId={base}
      summary={
        <>
          <span className="chip chip-source" data-test-id={testId(base, "source")}>
            <span className="sr-only">Fuente: </span>
            {formatSourceRef(finding.sourceRef)}
          </span>
          <span className="row-text" data-test-id={testId(base, "statement")}>
            <span className="sr-only">{finding.id}. </span>
            {findingStatement(finding)}
          </span>
        </>
      }
      meta={
        <>
          <span className={`chip chip-severity-${finding.severity}`} data-test-id={testId(base, "severity")}>
            <span className="sr-only">Severidad: </span>
            {SEVERITY_LABEL[finding.severity]}
          </span>
          <DecisionChip decision={item.decision} base={base} kind="finding" />
          {hasComment ? <CommentIndicator base={base} /> : null}
        </>
      }
      select={
        selectMode ? <RowCheckbox base={base} itemId={finding.id} selected={selected} onToggle={onToggleSelect} /> : undefined
      }
      actions={
        <FindingActions
          itemId={finding.id}
          decision={item.decision}
          hasComment={hasComment}
          commentOpen={commentOpen}
          commentBoxId={commentBoxId}
          questionId={question === null ? null : question.id}
          onToggleComment={toggleComment}
          onGoToQuestion={onGoToQuestion}
          onReview={onReview}
        />
      }
      extra={
        <>
          {withoutQuestion && question !== null && questionStatus !== null ? (
            <p className="hint row-note question-link" data-test-id={testId(base, "no-question")}>
              <span>Sin pregunta: indique cómo se resuelve en la pestaña Preguntas</span>
              <span className={`chip chip-question-${questionStatus}`} data-test-id={testId(base, "question-status")}>
                <span className="sr-only">Problema sin pregunta {question.id}: </span>
                {QUESTION_STATUS_LABEL[questionStatus]}
              </span>
              <button
                type="button"
                className="button button-small button-link"
                data-test-id={testId(base, "go-to-question")}
                onClick={() => onGoToQuestion(question.id)}
              >
                Ir a la pregunta {question.id}
              </button>
            </p>
          ) : null}
          {commentOpen ? (
            <CommentBox kind="finding" itemId={finding.id} comment={item.comment} boxId={commentBoxId} onReview={onReview} />
          ) : null}
        </>
      }
      detail={
        <>
          <dl className="details">
            <dt>Problema</dt>
            <dd>
              {finding.id}. {CATEGORY_LABEL[finding.category]}.
            </dd>
            <dt>Cita</dt>
            <dd>
              <q className="quote-text" data-test-id={testId(base, "quote")}>
                {finding.quote}
              </q>
            </dd>
            <dt>Explicación</dt>
            <dd data-test-id={testId(base, "explanation")}>{finding.explanation}</dd>
            {question === null || questionStatus === null || withoutQuestion ? null : (
              <>
                <dt>Pregunta</dt>
                <dd>
                  <p className="question-text" data-test-id={testId(base, "question-text")}>
                    {question.text}
                  </p>
                  <span className="question-link">
                    <span className={`chip chip-question-${questionStatus}`} data-test-id={testId(base, "question-status")}>
                      <span className="sr-only">Pregunta {question.id}: </span>
                      {QUESTION_STATUS_LABEL[questionStatus]}
                    </span>
                    <button
                      type="button"
                      className="button button-small button-link"
                      data-test-id={testId(base, "go-to-question")}
                      onClick={() => onGoToQuestion(question.id)}
                    >
                      Ir a la pregunta {question.id}
                    </button>
                  </span>
                </dd>
              </>
            )}
          </dl>
          <QuoteExcerpt request={request} finding={finding} testId={base} />
          <Disclosure testId={testId(base, "submitted")} label="Ver el texto enviado">
            <SubmittedText request={request} finding={finding} testId={base} />
          </Disclosure>
        </>
      }
    />
  );
});

interface FindingsViewProps {
  readonly findings: readonly Finding[];
  readonly request: ReviewRequest;
  readonly review: ReviewState;
  readonly questionItems: readonly QuestionItem[];
  readonly onReview: DispatchReview;
  readonly onGoToQuestion: (questionId: string) => void;
  /** What was just discarded, with its undo (CH-52); `null` when there is nothing to undo. */
  readonly discardNotice?: { readonly message: string; readonly onUndo: () => void; readonly onDismiss: () => void } | null;
}

/** Findings the person did not discard stay in the list; the discarded ones go to their own section (CH-52). */
export function FindingsView({ findings, request, review, questionItems, onReview, onGoToQuestion, discardNotice = null }: FindingsViewProps) {
  const [filter, setFilter] = useState<FindingFilter>(NO_FINDING_FILTER);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());

  const open = useMemo(
    () => findings.filter((finding) => getFindingReview(review, finding.id).decision !== "rejected"),
    [findings, review],
  );
  const discarded = useMemo(
    () => sortFindingsBySeverity(findings.filter((finding) => getFindingReview(review, finding.id).decision === "rejected")),
    [findings, review],
  );
  const sorted = useMemo(() => sortFindingsBySeverity(open), [open]);
  const visible = useMemo(() => filterFindings(sorted, review, filter), [sorted, review, filter]);
  const visibleIds = useMemo(() => visible.map((finding) => finding.id), [visible]);

  const onToggleSelect = useCallback((id: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (!next.delete(id)) {
        next.add(id);
      }
      return next;
    });
  }, []);

  const toggleSelectMode = () => {
    setSelectMode((value) => !value);
    setSelectedIds(new Set());
  };

  const apply = (decision: ReviewDecision, ids: readonly string[]) => {
    onReview({ type: "bulk_decision", kind: "finding", ids, decision });
    setSelectedIds(new Set());
  };

  const discardedEntries: readonly DiscardedEntry[] = discarded.map((finding) => ({
    id: finding.id,
    heading: `Problema ${finding.id}`,
    text: findingStatement(finding),
    statusLabel: FINDING_DECISION_LABEL.rejected,
    restoreLabel: `Restaurar problema ${finding.id}`,
    onRestore: () => onReview({ type: "set_decision", kind: "finding", id: finding.id, decision: "pending" }),
  }));

  if (findings.length === 0) {
    return <p data-test-id="findings-empty">El agente no encontró problemas en la historia.</p>;
  }

  return (
    <div data-test-id="view-findings">
      {discardNotice === null ? null : <DiscardNotice {...discardNotice} />}
      <div className="view-toolbar">
        <Disclosure testId="finding-filters" label="Filtrar" className="disclosure-inline">
          <div className="filters" role="group" aria-label="Filtros de problemas">
            <FilterSelect
              testId="finding-filter-state"
              label="Estado"
              value={filter.decision}
              options={optionsFromLabels({ pending: FINDING_DECISION_LABEL.pending, approved: FINDING_DECISION_LABEL.approved })}
              onChange={(decision) => setFilter({ ...filter, decision })}
            />
            <FilterSelect
              testId="finding-filter-severity"
              label="Severidad"
              value={filter.severity}
              options={optionsFromLabels(SEVERITY_LABEL)}
              onChange={(severity) => setFilter({ ...filter, severity })}
            />
            <FilterSelect
              testId="finding-filter-category"
              label="Categoría"
              value={filter.category}
              options={optionsFromLabels(CATEGORY_LABEL)}
              onChange={(category) => setFilter({ ...filter, category })}
            />
          </div>
        </Disclosure>
        <SelectModeToggle idPrefix="findings" active={selectMode} onToggle={toggleSelectMode} />
      </div>
      <p role="status" className="muted" data-test-id="findings-visible-count">
        Mostrando {visible.length} de {open.length} problemas, los bloqueantes primero.
      </p>
      {selectMode ? (
        <BulkToolbar
          idPrefix="findings"
          noun="problemas"
          visibleIds={visibleIds}
          selectedIds={selectedIds}
          onSelectVisible={() => setSelectedIds(new Set(visibleIds))}
          onClearSelection={() => setSelectedIds(new Set())}
          onApply={apply}
          discardOnly
        />
      ) : null}
      {open.length === 0 ? (
        <p data-test-id="findings-all-discarded">Descartó todos los problemas. Puede restaurarlos desde «Descartados».</p>
      ) : visible.length === 0 ? (
        <p data-test-id="findings-no-match">Ningún problema coincide con los filtros.</p>
      ) : (
        <ul className="row-list" aria-label="Problemas">
          {visible.map((finding) => {
            const question = findQuestionForFinding(questionItems, finding.id) ?? null;
            return (
              <FindingRow
                key={finding.id}
                finding={finding}
                item={getFindingReview(review, finding.id)}
                request={request}
                question={question}
                questionStatus={question === null ? null : getQuestionStatus(review, question.id)}
                selectMode={selectMode}
                selected={selectedIds.has(finding.id)}
                onToggleSelect={onToggleSelect}
                onReview={onReview}
                onGoToQuestion={onGoToQuestion}
              />
            );
          })}
        </ul>
      )}
      <DiscardedSection idPrefix="findings-discarded" entries={discardedEntries} ariaLabel="Problemas descartados" />
    </div>
  );
}
