import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CompletedResponse } from "@contract";
import {
  EXECUTION_TAB_LABEL,
  NO_APPROVED_CASES_REASON,
  RESULT_VIEW_LABEL,
  analysisOf,
  buildClosurePreview,
  buildImproveRequest,
  buildImprovedStoryRequest,
  buildPendingQuestionsMessage,
  buildProgressLine,
  buildQuestionItems,
  buildTabAvailability,
  buildTraceability,
  buildVerdict,
  buildCasesRequest,
  buildCoverageOverview,
  compareRounds,
  countQuestions,
  coverageMetaOf,
  coverageRequest,
  formatImprovedStory,
  getFindingReview,
  getTestCaseReview,
  hasCaseReviewWork,
  hasCases,
  hasUnexportedWork,
  isImprovementCurrent,
  isRunActive,
  progressTarget,
  summarizeCasesRequest,
  summarizeCounts,
  summarizeVerification,
  totalsOf,
  type CasesState,
  type CompletedState,
  type DependencyView,
  type ImprovementState,
  type ResultView,
  type ReviewAction,
  type RoundComparison,
  type RunState,
} from "../index";
import { describeDiscardedProblems, describeReviewAction } from "./announcements";
import { ClipboardFallbackDialog } from "./ClipboardFallbackDialog";
import { ClosureDialog } from "./ClosureDialog";
import { copyToClipboard } from "./clipboard";
import { useAnnounce, useRunState, useSessionApi } from "./context";
import { CasesTab } from "./CasesTab";
import { CoverageView } from "./CoverageView";
import { ExecutionTab } from "./ExecutionTab";
import { ExportDialog } from "./ExportDialog";
import { FindingsView } from "./FindingsView";
import { ImproveDialog } from "./ImproveDialog";
import { ImprovedStoryView } from "./ImprovedStoryView";
import { ProvisionalCasesDialog } from "./ProvisionalCasesDialog";
import { QuestionsView, type QuestionFocus } from "./QuestionsView";
import { ResultHeader, describeRoundChange } from "./ResultHeader";
import { ResultTabs, type TabDefinition } from "./ResultTabs";
import { ReviewImprovedDialog } from "./ReviewImprovedDialog";
import { RunDialog } from "./RunDialog";

/** The five views of the review, plus the execution view, which exists only once a run was started. */
type TabId = ResultView | "execution";

const viewLabel = (tab: TabId): string => (tab === "execution" ? EXECUTION_TAB_LABEL : RESULT_VIEW_LABEL[tab]);

/** The short text next to the tab name: "en curso" while it runs, then how many cases passed. */
function executionCount(runState: RunState): string | null {
  const run = runState.view?.run ?? null;
  if (run === null) {
    return "iniciando";
  }
  return runState.phase === "finished" ? `${totalsOf(run).passed} de ${run.progress.totalCases} pasaron` : "en curso";
}

/**
 * What the result screen remembers while another screen (processing, failure) is shown: the open tab, and the
 * parts of the result it already showed, to tell what is new when it comes back.
 */
export interface ResultMemory {
  tab: TabId;
  analysis: CompletedResponse | null;
  improvement: ImprovementState | null;
  cases: CasesState | null;
}

export function createResultMemory(): ResultMemory {
  return { tab: "problems", analysis: null, improvement: null, cases: null };
}

/**
 * The tab to open: the new part of the result when a run just finished (cases, then the improved story, a new round
 * starts at the problems), else the tab the person left open (for example after cancelling).
 */
function landingTab(state: CompletedState, memory: ResultMemory): TabId {
  const { chain, response } = state;
  // Also when the result was never shown before: cases that started by themselves (CH-48) land on the cases.
  if (chain.cases !== null && chain.cases !== memory.cases) {
    return "test-cases";
  }
  if (memory.analysis !== analysisOf(response, chain)) {
    return "problems";
  }
  if (chain.improvement !== null && chain.improvement !== memory.improvement) {
    return "improved";
  }
  if (memory.tab === "improved" && chain.improvement === null) {
    return "problems";
  }
  if (memory.tab === "coverage" && !hasCases(response, chain)) {
    return "problems";
  }
  return memory.tab;
}

type OpenDialog = "improve" | "review-improved" | "close" | "provisional";

/** Counts keep their meaning only when both rounds have them: before cases exist, only problems and questions compare. */
function comparisonOf(previous: Parameters<typeof compareRounds>[0], current: Parameters<typeof compareRounds>[1], withCases: boolean): RoundComparison {
  const comparison = compareRounds(previous, current);
  return withCases
    ? comparison
    : { ...comparison, changed: comparison.problems.delta !== 0 || comparison.questions.delta !== 0 };
}

export function ResultScreen({ state, memory }: { readonly state: CompletedState; readonly memory: ResultMemory }) {
  const { controller, runs } = useSessionApi();
  const runState = useRunState();
  const announce = useAnnounce();
  const { request, response, review, chain, round, previousCounts } = state;
  const [tab, setTab] = useState<TabId>(() => landingTab(state, memory));
  const [tabFocus, setTabFocus] = useState<{ readonly id: TabId; readonly token: number } | null>(null);
  const [focusQuestion, setFocusQuestion] = useState<QuestionFocus | null>(null);
  const [exporting, setExporting] = useState(false);
  const [reviewerName, setReviewerName] = useState("");
  const [fallback, setFallback] = useState<{ readonly text: string; readonly improved: boolean } | null>(null);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [copyStatus, setCopyStatus] = useState("");
  const [reviewRefusal, setReviewRefusal] = useState<string | null>(null);
  const [discardNotice, setDiscardNotice] = useState<{ readonly ids: readonly string[]; readonly message: string } | null>(null);

  const withCases = hasCases(response, chain);
  // The chain applies to an analysis, or to a result whose cases were generated from one.
  const chained = chain.cases !== null || response.mode === "analysis";
  const analysis = analysisOf(response, chain);
  const questionItems = useMemo(() => buildQuestionItems(response), [response]);
  const casesRequest = useMemo(() => coverageRequest(request, chain), [request, chain]);
  const traceability = useMemo(() => buildTraceability(casesRequest, response), [casesRequest, response]);
  // The coverage items live in the `meta` of the cases response (the merged response keeps the analysis' own).
  const coverageMeta = coverageMetaOf(response, chain.cases?.meta);
  const coverageOverview = useMemo(() => buildCoverageOverview(coverageMeta, response.testCases), [coverageMeta, response.testCases]);
  const counts = useMemo(() => summarizeCounts(casesRequest, response, traceability), [casesRequest, response, traceability]);
  const comparison = useMemo(
    () => (previousCounts === null ? null : comparisonOf(previousCounts, counts, withCases)),
    [previousCounts, counts, withCases],
  );
  const pendingQuestions = countQuestions(review).pending;
  // Discarded problems and questions leave the counters and the badges (CH-52); round comparison keeps the raw counts.
  const discardedQuestions = countQuestions(review).discarded;
  const discardedProblems = response.findings.filter((finding) => getFindingReview(review, finding.id).decision === "rejected").length;
  const shownCounts = useMemo(
    () => ({ ...counts, problems: counts.problems - discardedProblems, questions: counts.questions - discardedQuestions }),
    [counts, discardedProblems, discardedQuestions],
  );
  const availability = buildTabAvailability(response, review, chain);
  const progress = chained
    ? { line: buildProgressLine(response, review, chain), target: progressTarget(response, review, chain) }
    : null;

  // Remember what this screen showed, so the next mount knows what is new and which tab was open.
  useEffect(() => {
    memory.tab = tab;
    memory.analysis = analysis;
    memory.improvement = chain.improvement;
    memory.cases = chain.cases;
  }, [memory, tab, analysis, chain.improvement, chain.cases]);

  useEffect(() => {
    const verdict = buildVerdict(response.assessment).label;
    if (chain.cases !== null) {
      announce(
        `Casos de prueba generados${chain.cases.closed && chain.cases.closedBy === "auto" ? " automáticamente" : ""}: ${counts.testCases}${chain.cases.closed ? "" : ", provisionales"}. Vista ${RESULT_VIEW_LABEL["test-cases"]}.${chain.cases.meta.coverage?.status === "partial" ? ` Cobertura parcial: revise la vista ${RESULT_VIEW_LABEL.coverage}.` : ""}`,
      );
    } else if (chain.improvement !== null) {
      const sentence = summarizeVerification(chain.improvement).sentence;
      announce(`Historia mejorada lista, pendiente de revisión humana. ${sentence}. Vista ${RESULT_VIEW_LABEL.improved}.`);
    } else {
      const summary = withCases
        ? `${counts.problems} problemas, ${counts.questions} preguntas, ${counts.testCases} casos de prueba.`
        : `${counts.problems} problemas, ${counts.questions} preguntas.`;
      announce(
        comparison === null
          ? `Revisión completada: ${verdict}. ${summary}`
          : `Ronda ${round} completada: ${verdict}. ${describeRoundChange(comparison, withCases)}`,
      );
    }
    // Said once per result, not on every change of the review.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [announce, response, chain.improvement, chain.cases]);

  const onReview = useCallback(
    (action: ReviewAction) => {
      controller.dispatch({ type: "review", action });
      const after = controller.getState();
      const message = describeReviewAction(action, after);
      if (message !== null) {
        announce(message);
      }
      // A discard offers its undo for a few seconds (CH-52); any other decision on a problem closes the offer.
      if ((action.type === "set_decision" || action.type === "bulk_decision") && action.kind === "finding") {
        const ids = action.type === "set_decision" ? [action.id] : action.ids;
        setDiscardNotice(
          action.decision === "rejected" && ids.length > 0 && after.phase === "completed"
            ? { ids, message: describeDiscardedProblems(ids, after.response) }
            : null,
        );
      }
    },
    [announce, controller],
  );

  const undoDiscard = useCallback(() => {
    if (discardNotice !== null) {
      onReview({ type: "bulk_decision", kind: "finding", ids: discardNotice.ids, decision: "pending" });
    }
  }, [discardNotice, onReview]);
  const dismissDiscard = useCallback(() => setDiscardNotice(null), []);

  const changeTab = (next: TabId) => {
    if (next !== tab) {
      announce(`Vista ${viewLabel(next)}.`);
      setDiscardNotice(null);
      setTab(next);
    }
  };

  /** A link that jumps to another view: the tab takes focus, because the link's own panel is hidden afterwards. */
  const goToView = (view: TabId) => {
    changeTab(view);
    setTabFocus((current) => ({ id: view, token: (current?.token ?? 0) + 1 }));
  };

  const goToQuestion = useCallback(
    (id: string) => {
      const findingId = questionItems.find((item) => item.id === id)?.findingId ?? null;
      setDiscardNotice(null);
      setTab("questions");
      setFocusQuestion((current) => ({ id, token: (current?.token ?? 0) + 1 }));
      announce(`Vista ${RESULT_VIEW_LABEL.questions}. Pregunta ${id}${findingId === null ? "" : ` del problema ${findingId}`}.`);
    },
    [announce, questionItems],
  );

  const goToDependency = useCallback(
    (dependency: DependencyView) => {
      if (dependency.kind === "question") {
        goToQuestion(dependency.id);
      } else if (dependency.kind === "finding") {
        goToView("problems");
      } else if (dependency.kind === "assumption") {
        goToView("questions");
      }
    },
    // goToView only reads the current tab and the setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [goToQuestion, tab],
  );

  const copyImproved = async () => {
    if (chain.improvement === null) {
      return;
    }
    const text = formatImprovedStory(chain.improvement.improved, request.language);
    if (await copyToClipboard(text)) {
      const message = "Historia mejorada copiada al portapapeles.";
      setCopyStatus(message);
      announce(message);
    } else {
      setCopyStatus("No se pudo copiar automáticamente. Copie el texto desde la ventana que se abrió.");
      setFallback({ text, improved: true });
    }
  };

  /** The improvement needs an answered question; otherwise the refusal is said and nothing opens. */
  const openImprove = () => {
    const built = buildImproveRequest(request, analysis, review);
    if (built.ok) {
      setDialog("improve");
    } else {
      announce(built.message);
    }
  };

  const reviewImproved = () => {
    if (chain.improvement === null) {
      return;
    }
    const built = buildImprovedStoryRequest(request, chain.improvement.improved);
    if (built.ok) {
      setReviewRefusal(null);
      setDialog("review-improved");
    } else {
      setReviewRefusal(built.message);
      announce(built.message);
    }
  };

  const copyPending = async () => {
    const message = buildPendingQuestionsMessage(request, response, review);
    if (!message.ok) {
      announce(message.message);
      return;
    }
    if (await copyToClipboard(message.text)) {
      announce(
        message.count === 1
          ? "Se copió 1 pregunta pendiente al portapapeles."
          : `Se copiaron ${message.count} preguntas pendientes al portapapeles.`,
      );
    } else {
      setFallback({ text: message.text, improved: false });
    }
  };

  // Only approved cases run (X-31), and an edited case runs as edited.
  const runDialogCases = useMemo(
    () =>
      response.testCases.flatMap((original) => {
        const reviewOfCase = getTestCaseReview(review, original.id);
        return reviewOfCase.decision === "approved" ? [reviewOfCase.edited ?? original] : [];
      }),
    [response.testCases, review],
  );

  const verification = summarizeVerification(chain.improvement);
  const tabs: readonly TabDefinition<TabId>[] = [
    {
      id: "problems",
      label: RESULT_VIEW_LABEL.problems,
      count: String(shownCounts.problems),
      panel: (
        <FindingsView
          findings={response.findings}
          request={request}
          review={review}
          questionItems={questionItems}
          onReview={onReview}
          onGoToQuestion={goToQuestion}
          discardNotice={discardNotice === null ? null : { message: discardNotice.message, onUndo: undoDiscard, onDismiss: dismissDiscard }}
        />
      ),
    },
    {
      id: "questions",
      label: RESULT_VIEW_LABEL.questions,
      count: String(shownCounts.questions),
      panel: (
        <QuestionsView
          state={state}
          items={questionItems}
          assumptions={analysis.assumptions}
          review={review}
          focus={focusQuestion}
          onReview={onReview}
          onCopyPending={() => void copyPending()}
          onExportFirst={() => setExporting(true)}
          onPropose={openImprove}
        />
      ),
    },
    ...(availability.improved
      ? [
          {
            id: "improved" as const,
            label: RESULT_VIEW_LABEL.improved,
            count: verification.status === "unverified" ? "no verificada" : null,
            panel: (
              <ImprovedStoryView
                state={state}
                reviewRefusal={reviewRefusal}
                copyStatus={copyStatus}
                onCopy={() => void copyImproved()}
                onReviewImproved={reviewImproved}
                onExport={() => setExporting(true)}
                onProposeAgain={openImprove}
                onGoToDependency={goToDependency}
              />
            ),
          },
        ]
      : []),
    {
      id: "test-cases",
      label: RESULT_VIEW_LABEL["test-cases"],
      count: availability.testCases.locked ? "bloqueada" : String(counts.testCases),
      panel: (
        <CasesTab
          state={state}
          onClose={() => setDialog("close")}
          onProvisional={() => setDialog("provisional")}
          onGoToView={goToView}
          onGoToDependency={goToDependency}
          onReview={onReview}
          {...(runs === null
            ? {}
            : {
                onRunOnWeb: () => runs.controller.openConfig(),
                runDisabledReason:
                  runDialogCases.length === 0
                    ? NO_APPROVED_CASES_REASON
                    : isRunActive(runState)
                      ? "Ya hay una ejecución en curso: espere a que termine o cancélela."
                      : null,
              })}
        />
      ),
    },
    ...(availability.coverage
      ? [
          {
            id: "coverage" as const,
            label: RESULT_VIEW_LABEL.coverage,
            count: counts.criteriaWithoutTest === 0 ? null : `${counts.criteriaWithoutTest} sin prueba`,
            panel: <CoverageView traceability={traceability} overview={coverageOverview} />,
          },
        ]
      : []),
    ...(runState.view === null
      ? []
      : [
          {
            id: "execution" as const,
            label: EXECUTION_TAB_LABEL,
            count: executionCount(runState),
            panel: <ExecutionTab />,
          },
        ]),
  ];
  const activeTab = tabs.some((item) => item.id === tab) ? tab : "problems";

  // The dialog is open while the form is, and while the start request is on its way.
  const runDialogOpen = runs !== null && (runState.phase === "configuring" || runState.phase === "starting");

  // When a run is accepted the view shows it: the Ejecución tab takes the focus, once per run.
  const previousRunPhase = useRef(runState.phase);
  useEffect(() => {
    if (previousRunPhase.current === "starting" && runState.phase === "running") {
      setTab("execution");
      setTabFocus((current) => ({ id: "execution", token: (current?.token ?? 0) + 1 }));
    }
    previousRunPhase.current = runState.phase;
  }, [runState.phase]);

  // Leaving this screen (another round starts) must not leave the form open in the controller.
  useEffect(() => () => runs?.controller.closeConfig(), [runs]);

  const confirmClose = () => {
    setDialog(null);
    controller.confirmClosure();
    controller.generateCases("closed");
  };

  const reviewedCases = hasCaseReviewWork(review);
  const basis = chain.improvement === null ? "original" : "improved";
  const improveRequest = dialog === "improve" ? buildImproveRequest(request, analysis, review) : null;
  const provisionalRequest =
    dialog === "provisional" ? buildCasesRequest(request, response, review, chain, "provisional") : null;
  const provisionalPreview = provisionalRequest?.ok === true ? summarizeCasesRequest(provisionalRequest.request) : null;

  return (
    <section aria-labelledby="result-heading" data-test-id="screen-result">
      <ResultHeader
        state={state}
        counts={shownCounts}
        comparison={comparison}
        pendingQuestions={pendingQuestions}
        withCases={withCases}
        progress={progress}
        onGoToView={goToView}
        onCopyPending={() => void copyPending()}
        onExport={() => setExporting(true)}
      />
      <ResultTabs tabs={tabs} active={activeTab} onChange={changeTab} focusRequest={tabFocus} />
      {runDialogOpen ? (
        <RunDialog
          cases={runDialogCases}
          dataAuthorization={request.dataAuthorization}
          language={request.language}
          provisional={chain.cases !== null && !chain.cases.closed}
        />
      ) : null}
      {improveRequest?.ok === true ? (
        <ImproveDialog
          request={improveRequest.request}
          replacesExisting={chain.improvement !== null}
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null);
            controller.startImprovement();
          }}
        />
      ) : null}
      {dialog === "review-improved" ? (
        <ReviewImprovedDialog
          nextRound={round + 1}
          workAtRisk={hasUnexportedWork(state)}
          onExportFirst={() => setExporting(true)}
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null);
            controller.reviewImprovedStory();
          }}
        />
      ) : null}
      {dialog === "close" ? (
        <ClosureDialog
          preview={buildClosurePreview(response, review, chain, request)}
          basis={basis}
          replacesReviewedCases={reviewedCases}
          onExportFirst={() => setExporting(true)}
          onCancel={() => setDialog(null)}
          onConfirm={confirmClose}
        />
      ) : null}
      {provisionalPreview === null ? null : (
        <ProvisionalCasesDialog
          preview={provisionalPreview}
          basis={basis}
          improvementOutdated={chain.improvement !== null && !isImprovementCurrent(response, chain, review)}
          replacesReviewedCases={reviewedCases}
          onExportFirst={() => setExporting(true)}
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null);
            controller.generateCases("provisional");
          }}
        />
      )}
      {exporting ? (
        <ExportDialog
          state={state}
          reviewerName={reviewerName}
          onReviewerNameChange={setReviewerName}
          onClose={() => setExporting(false)}
        />
      ) : null}
      {fallback === null ? null : (
        <ClipboardFallbackDialog
          text={fallback.text}
          onClose={() => setFallback(null)}
          {...(fallback.improved
            ? { title: "Copie la historia mejorada a mano", fieldLabel: "Texto de la historia mejorada" }
            : {})}
        />
      )}
    </section>
  );
}
