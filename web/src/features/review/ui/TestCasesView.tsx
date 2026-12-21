import type { Assumption, CompletedResponse, CoverageItem, TestCase } from "@contract";
import { memo, useCallback, useId, useMemo, useState, type ReactNode } from "react";
import {
  COVERAGE_KIND_LABEL,
  DECISION_LABEL,
  NO_TEST_CASE_FILTER,
  CHAIN_LABEL,
  GHERKIN_BLOCK_HEADING,
  PRIORITY_LABEL,
  RISK_LABEL,
  TECHNIQUE_LABEL,
  TEST_TYPE_LABEL,
  describeDependencies,
  effectiveExamples,
  filterTestCases,
  formatSourceRef,
  formatTestCaseText,
  getTestCaseReview,
  gherkinClipboardText,
  hasGherkin,
  type DependencyView,
  type GherkinLanguage,
  type ReviewDecision,
  type ReviewState,
  type TestCaseFilter,
  type TestCaseReview,
} from "../index";
import { copyToClipboard } from "./clipboard";
import { useAnnounce, useExamples, useTestData } from "./context";
import { Disclosure } from "./Disclosure";
import { FilterSelect, optionsFromLabels } from "./FilterSelect";
import { GherkinBlock } from "./GherkinBlock";
import { PlaceholderText, TestDataLine } from "./PlaceholderText";
import {
  BulkToolbar,
  CommentBox,
  CommentIndicator,
  DecisionActions,
  DecisionChip,
  RowCheckbox,
  SelectModeToggle,
  type DispatchReview,
} from "./ReviewActions";
import { RowShell } from "./RowShell";
import { TestCaseEditor } from "./TestCaseEditor";
import { testId } from "./ids";

function StringList({ items, empty, render }: { readonly items: readonly string[]; readonly empty: string; readonly render?: (item: string) => ReactNode }) {
  if (items.length === 0) {
    return <span className="muted">{empty}</span>;
  }
  return (
    <ul>
      {items.map((item, index) => (
        <li key={`${index}-${item}`}>{render === undefined ? item : render(item)}</li>
      ))}
    </ul>
  );
}

interface TestCaseRowProps {
  readonly original: TestCase;
  readonly item: TestCaseReview;
  readonly assumptionsById: ReadonlyMap<string, Assumption>;
  /** The coverage item the case covers, when the response carries the items (K-11). */
  readonly coverageItem: CoverageItem | undefined;
  readonly response: CompletedResponse;
  readonly onGoToDependency: (dependency: DependencyView) => void;
  readonly selectMode: boolean;
  readonly selected: boolean;
  readonly onToggleSelect: (id: string) => void;
  readonly onReview: DispatchReview;
  /** The language of the story: the keywords of the Gherkin block. */
  readonly language: GherkinLanguage;
}

const TestCaseRow = memo(function TestCaseRow({
  original,
  item,
  assumptionsById,
  coverageItem,
  response,
  onGoToDependency,
  selectMode,
  selected,
  onToggleSelect,
  onReview,
  language,
}: TestCaseRowProps) {
  const announce = useAnnounce();
  const { typed: typedExamples } = useExamples();
  const { entries: testDataEntries } = useTestData();
  const commentBoxId = useId();
  const [commentOpen, setCommentOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const toggleComment = useCallback(() => setCommentOpen((value) => !value), []);
  const testCase = item.edited ?? original;
  const base = testId("test-case", testCase.id);
  const edited = item.edited !== null;
  const hasComment = item.comment.trim().length > 0;
  const relied = testCase.assumptionIds.map((id) => ({ id, assumption: assumptionsById.get(id) }));
  const provisional = testCase.provisional === true;
  const dependencies = provisional ? describeDependencies(response, testCase.dependsOn ?? []) : [];

  const copy = () => {
    const assumptions = relied.flatMap(({ assumption }) => (assumption === undefined ? [] : [assumption]));
    const gherkinText = hasGherkin(testCase) ? `\n\n${GHERKIN_BLOCK_HEADING}:\n${gherkinClipboardText(testCase, language, effectiveExamples(testCase, typedExamples, testDataEntries))}` : "";
    void copyToClipboard(`${formatTestCaseText(testCase, assumptions)}${gherkinText}`).then((ok) => {
      const message = ok
        ? `Caso ${testCase.id} copiado al portapapeles.`
        : "No se pudo copiar automáticamente. Seleccione el texto del caso y cópielo manualmente.";
      setCopyStatus(message);
      announce(message);
    });
  };

  return (
    <RowShell
      testId={base}
      summary={
        <>
          <span className="chip chip-source">{testCase.id}</span>
          <span className="row-text" data-test-id={testId(base, "title")}>
            {testCase.title}
          </span>
        </>
      }
      meta={
        <>
          <span className="chip" data-test-id={testId(base, "type")}>
            <span className="sr-only">Tipo: </span>
            {TEST_TYPE_LABEL[testCase.type]}
          </span>
          <span className="chip" data-test-id={testId(base, "priority")}>
            <span className="sr-only">Prioridad: </span>
            {PRIORITY_LABEL[testCase.priority]}
          </span>
          <span className="chip" data-test-id={testId(base, "technique")}>
            <span className="sr-only">Técnica: </span>
            {TECHNIQUE_LABEL[testCase.technique]}
          </span>
          {testCase.coverageItemId === undefined ? null : (
            <span className="chip" data-test-id={testId(base, "coverage-item")}>
              <span className="sr-only">Elemento de cobertura: </span>
              {testCase.coverageItemId}
            </span>
          )}
          {testCase.riskLevel === undefined ? null : (
            <span className="chip" data-test-id={testId(base, "risk")}>
              Riesgo {RISK_LABEL[testCase.riskLevel].toLowerCase()}
            </span>
          )}
          {hasGherkin(testCase) ? (
            <span className="chip" data-test-id={testId(base, "gherkin-chip")}>
              {testCase.gherkin.examples === undefined ? "Gherkin" : `Gherkin: esquema con ${testCase.gherkin.examples.rows.length === 1 ? "1 ejemplo" : `${effectiveExamples(testCase, typedExamples, testDataEntries)?.rows.length ?? testCase.gherkin.examples.rows.length} ejemplos`}`}
            </span>
          ) : null}
          {provisional ? (
            <span className="chip chip-provisional" data-test-id={testId(base, "provisional")}>
              {CHAIN_LABEL.provisional}
            </span>
          ) : null}
          <DecisionChip decision={item.decision} base={base} />
          {edited ? (
            <span className="chip chip-edited" data-test-id={testId(base, "edited")}>
              Editado
            </span>
          ) : null}
          {hasComment ? <CommentIndicator base={base} /> : null}
        </>
      }
      select={
        selectMode ? <RowCheckbox base={base} itemId={original.id} selected={selected} onToggle={onToggleSelect} /> : undefined
      }
      actions={
        <DecisionActions
          kind="testCase"
          itemId={original.id}
          decision={item.decision}
          hasComment={hasComment}
          commentOpen={commentOpen}
          commentBoxId={commentBoxId}
          onToggleComment={toggleComment}
          onReview={onReview}
        />
      }
      extra={
        provisional || commentOpen ? (
          <>
            {provisional ? (
              <p className="case-depends" data-test-id={testId(base, "depends-on")}>
                Depende de:{" "}
                {dependencies.map((dependency, index) => (
                  <span key={dependency.id}>
                    {index === 0 ? "" : ", "}
                    {dependency.kind === "unknown" ? (
                      dependency.id
                    ) : (
                      <button
                        type="button"
                        className="button button-small button-link"
                        data-test-id={testId(base, "depends-on", dependency.id)}
                        aria-label={`Ir a ${dependency.id}, de la que depende el caso ${testCase.id}`}
                        onClick={() => onGoToDependency(dependency)}
                      >
                        {dependency.id}
                      </button>
                    )}
                  </span>
                ))}
              </p>
            ) : null}
            {commentOpen ? (
              <CommentBox kind="testCase" itemId={original.id} comment={item.comment} boxId={commentBoxId} onReview={onReview} />
            ) : null}
          </>
        ) : undefined
      }
      detail={
        <>
          {editing ? (
            <TestCaseEditor
              original={original}
              current={testCase}
              language={language}
              onSave={(patch) => {
                onReview({ type: "edit_test_case", id: original.id, patch });
                setEditing(false);
              }}
              onCancel={() => setEditing(false)}
            />
          ) : (
            <>
              {hasGherkin(testCase) ? <GherkinBlock testCase={testCase} language={language} baseId={base} /> : null}
              <dl className="details">
              <dt>Origen</dt>
              <dd>{testCase.sourceRefs.map(formatSourceRef).join(", ")}</dd>
              <dt>Técnica</dt>
              <dd>{TECHNIQUE_LABEL[testCase.technique]}</dd>
              {testCase.coverageItemId === undefined ? null : (
                <>
                  <dt>Elemento de cobertura</dt>
                  <dd data-test-id={testId(base, "coverage-item-detail")}>
                    {testCase.coverageItemId}
                    {coverageItem === undefined ? "" : `: ${coverageItem.description} (${COVERAGE_KIND_LABEL[coverageItem.kind]})`}
                  </dd>
                </>
              )}
              {testCase.riskLevel === undefined ? null : (
                <>
                  <dt>Riesgo</dt>
                  <dd>{RISK_LABEL[testCase.riskLevel]}</dd>
                </>
              )}
              <dt>Justificación de la técnica</dt>
              <dd>{testCase.techniqueRationale}</dd>
              <dt>Precondiciones</dt>
              <dd>
                <StringList items={testCase.preconditions} empty="Ninguna" render={(item) => <PlaceholderText text={item} />} />
              </dd>
              <dt>Datos de prueba</dt>
              <dd data-test-id={testId(base, "test-data")}>
                <StringList items={testCase.testData} empty="Ninguno" render={(item) => <TestDataLine line={item} />} />
              </dd>
              <dt>Pasos</dt>
              <dd data-test-id={testId(base, "steps")}>
                <ol>
                  {testCase.steps.map((step, index) => (
                    <li key={`${index}-${step}`}>
                      <PlaceholderText text={step} />
                    </li>
                  ))}
                </ol>
              </dd>
              <dt>Resultado esperado</dt>
              <dd>
                {testCase.expectedResult === null ? (
                  <strong className="unknown" data-test-id={testId(base, "expected-unknown")}>
                    Resultado esperado desconocido
                  </strong>
                ) : (
                  <PlaceholderText text={testCase.expectedResult} />
                )}
              </dd>
              {testCase.missingInformation.length === 0 ? null : (
                <>
                  <dt>Información faltante</dt>
                  <dd data-test-id={testId(base, "missing-information")}>
                    <StringList items={testCase.missingInformation} empty="Ninguna" />
                  </dd>
                </>
              )}
              <dt>Supuestos en los que se apoya</dt>
              <dd data-test-id={testId(base, "assumptions")}>
                {relied.length === 0 ? (
                  <span className="muted">Ninguno</span>
                ) : (
                  <ul>
                    {relied.map(({ id, assumption }) => (
                      <li key={id}>
                        {id}: {assumption === undefined ? "(supuesto no encontrado)" : assumption.statement}
                      </li>
                    ))}
                  </ul>
                )}
              </dd>
            </dl>
            </>
          )}

          {edited && showOriginal ? (
            <div className="panel" data-test-id={testId(base, "original")}>
              <p className="source-label">Propuesta original del agente</p>
              <p>{original.title}</p>
              <ol>
                {original.steps.map((step, index) => (
                  <li key={`${index}-${step}`}>{step}</li>
                ))}
              </ol>
              <p>Resultado esperado: {original.expectedResult === null ? "desconocido" : original.expectedResult}</p>
            </div>
          ) : null}

          <div className="button-row">
            <button type="button" className="button button-small button-secondary" data-test-id={testId(base, "copy")} onClick={copy}>
              Copiar caso
            </button>
            {editing ? null : (
              <button
                type="button"
                className="button button-small button-secondary"
                data-test-id={testId(base, "edit")}
                onClick={() => setEditing(true)}
              >
                Editar caso
              </button>
            )}
            {edited ? (
              <>
                <button
                  type="button"
                  className="button button-small button-secondary"
                  aria-pressed={showOriginal}
                  data-test-id={testId(base, "toggle-original")}
                  onClick={() => setShowOriginal((value) => !value)}
                >
                  Ver original
                </button>
                <button
                  type="button"
                  className="button button-small button-secondary"
                  data-test-id={testId(base, "revert")}
                  onClick={() => {
                    onReview({ type: "revert_test_case_edit", id: original.id });
                    setShowOriginal(false);
                  }}
                >
                  Restaurar original
                </button>
              </>
            ) : null}
          </div>
          <p className="muted" data-test-id={testId(base, "copy-status")}>
            {copyStatus}
          </p>
        </>
      }
    />
  );
});

interface TestCasesViewProps {
  readonly testCases: readonly TestCase[];
  readonly assumptions: readonly Assumption[];
  readonly review: ReviewState;
  /** Resolves the ids a provisional case depends on (CH-28). */
  readonly response: CompletedResponse;
  /** The coverage items of the two-stage design, to say what each case covers. Absent for the single-call modes. */
  readonly coverageItems?: readonly CoverageItem[];
  readonly onReview: DispatchReview;
  readonly onGoToDependency: (dependency: DependencyView) => void;
  /** The language of the story, for the keywords of the Gherkin blocks. Defaults to Spanish. */
  readonly language?: GherkinLanguage;
}

export function TestCasesView({ testCases, assumptions, review, response, coverageItems = [], onReview, onGoToDependency, language = "es" }: TestCasesViewProps) {
  const [filter, setFilter] = useState<TestCaseFilter>(NO_TEST_CASE_FILTER);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());

  const assumptionsById = useMemo(
    () => new Map(assumptions.map((assumption) => [assumption.id, assumption])),
    [assumptions],
  );
  const itemsById = useMemo(() => new Map(coverageItems.map((item) => [item.id, item])), [coverageItems]);
  const visible = useMemo(() => filterTestCases(testCases, review, filter), [testCases, review, filter]);
  const visibleIds = useMemo(() => visible.map((testCase) => testCase.id), [visible]);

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
    onReview({ type: "bulk_decision", kind: "testCase", ids, decision });
    setSelectedIds(new Set());
  };

  if (testCases.length === 0) {
    return <p data-test-id="test-cases-empty">El agente no propuso casos de prueba.</p>;
  }

  return (
    <div data-test-id="view-test-cases">
      <div className="view-toolbar">
        <Disclosure testId="test-case-filters" label="Filtrar" className="disclosure-inline">
          <div className="filters" role="group" aria-label="Filtros de casos de prueba">
            <FilterSelect
              testId="test-case-filter-state"
              label="Estado"
              value={filter.decision}
              options={optionsFromLabels(DECISION_LABEL)}
              onChange={(decision) => setFilter({ ...filter, decision })}
            />
            <FilterSelect
              testId="test-case-filter-priority"
              label="Prioridad"
              value={filter.priority}
              options={optionsFromLabels(PRIORITY_LABEL)}
              onChange={(priority) => setFilter({ ...filter, priority })}
            />
            <FilterSelect
              testId="test-case-filter-type"
              label="Tipo"
              value={filter.type}
              options={optionsFromLabels(TEST_TYPE_LABEL)}
              onChange={(type) => setFilter({ ...filter, type })}
            />
          </div>
        </Disclosure>
        <SelectModeToggle idPrefix="test-cases" active={selectMode} onToggle={toggleSelectMode} />
      </div>
      <p role="status" className="muted" data-test-id="test-cases-visible-count">
        Mostrando {visible.length} de {testCases.length} casos de prueba.
      </p>
      {selectMode ? (
        <BulkToolbar
          idPrefix="test-cases"
          noun="casos de prueba"
          visibleIds={visibleIds}
          selectedIds={selectedIds}
          onSelectVisible={() => setSelectedIds(new Set(visibleIds))}
          onClearSelection={() => setSelectedIds(new Set())}
          onApply={apply}
        />
      ) : null}
      {visible.length === 0 ? (
        <p data-test-id="test-cases-no-match">Ningún caso de prueba coincide con los filtros.</p>
      ) : (
        <ul className="row-list" aria-label="Casos de prueba">
          {visible.map((testCase) => (
            <TestCaseRow
              key={testCase.id}
              original={testCase}
              item={getTestCaseReview(review, testCase.id)}
              assumptionsById={assumptionsById}
              coverageItem={testCase.coverageItemId === undefined ? undefined : itemsById.get(testCase.coverageItemId)}
              response={response}
              onGoToDependency={onGoToDependency}
              selectMode={selectMode}
              selected={selectedIds.has(testCase.id)}
              onToggleSelect={onToggleSelect}
              onReview={onReview}
              language={language}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
