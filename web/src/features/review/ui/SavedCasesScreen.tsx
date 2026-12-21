import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ClipboardCheck, Cpu, FileText, Play } from "lucide-react";
import {
  EXECUTION_TAB_LABEL,
  LINK_DATA_BUTTON,
  LINK_DATA_HINT,
  SAVED_EDIT_HINT,
  describeLinked,
  describeLoadedTestData,
  describeSavedCounts,
  describeSkippedTestData,
  describeUnreadable,
  describeWithoutStatus,
  effectiveSavedCases,
  isRunActive,
  isSavedCaseEdited,
  linkSavedCases,
  restoreSavedCase,
  saveSavedEdit,
  type SavedCasesLoad,
  type SavedEdits,
} from "../index";
import { useRunState, useSessionApi } from "./context";
import { ConfirmDialog } from "./ConfirmDialog";
import { ExecutionTab } from "./ExecutionTab";
import { FocusHeading } from "./FocusHeading";
import { ModelSelect } from "./ModelSelect";
import { RunDialog } from "./RunDialog";
import { SavedCaseRow } from "./SavedCaseRow";
import { TestDataPanel } from "./TestDataPanel";

interface SavedCasesScreenProps {
  readonly load: SavedCasesLoad;
  readonly onBack: () => void;
}

export function SavedCasesScreen({ load, onBack }: SavedCasesScreenProps) {
  const { runs } = useSessionApi();
  const runState = useRunState();
  const [confirmingBack, setConfirmingBack] = useState(false);
  const [edits, setEdits] = useState<SavedEdits>({});
  const [linkMessage, setLinkMessage] = useState("");
  const effectiveCases = useMemo(() => effectiveSavedCases(load.cases, edits), [load.cases, edits]);
  const editedIds = useMemo(
    () => load.cases.filter((testCase) => isSavedCaseEdited(edits, testCase.id)).map((testCase) => testCase.id),
    [load.cases, edits],
  );
  const executionHeading = useRef<HTMLHeadingElement>(null);
  const active = isRunActive(runState);
  const dialogOpen = runs !== null && (runState.phase === "configuring" || runState.phase === "starting");

  const previousPhase = useRef(runState.phase);
  useEffect(() => {
    if (previousPhase.current === "starting" && runState.phase === "running") {
      executionHeading.current?.focus();
    }
    previousPhase.current = runState.phase;
  }, [runState.phase]);

  useEffect(() => () => runs?.controller.closeConfig(), [runs]);

  const goBack = () => {
    if (active) {
      setConfirmingBack(true);
      return;
    }
    runs?.controller.reset();
    onBack();
  };

  return (
    <section aria-labelledby="saved-heading" data-test-id="screen-saved-cases">
      <div className="saved-topbar">
        <FocusHeading id="saved-heading" testId="saved-heading">
          Casos guardados
        </FocusHeading>
        <button type="button" className="button button-secondary" data-test-id="saved-back" onClick={goBack}>
          <ArrowLeft size={16} aria-hidden="true" />
          Volver
        </button>
      </div>

      <ul
        className="plain-list run-summary run-telemetry-grid"
        aria-label="Archivo cargado"
        data-test-id="saved-summary"
      >
        <li className="telemetry-card" data-test-id="saved-title">
          <strong>
            <FileText size={13} aria-hidden="true" />
            Historia:
          </strong>{" "}
          {load.title}
        </li>
        {load.sourceModel === null ? null : (
          <li className="telemetry-card" data-test-id="saved-model-source">
            <strong>
              <Cpu size={13} aria-hidden="true" />
              Modelo que generó los casos:
            </strong>{" "}
            {load.sourceModel}
          </li>
        )}
        <li className="telemetry-card" data-test-id="saved-counts">
          <strong>
            <ClipboardCheck size={13} aria-hidden="true" />
            Casos:
          </strong>{" "}
          {describeSavedCounts(load)}
        </li>
        {load.withoutStatus > 0 ? (
          <li className="telemetry-card" data-test-id="saved-without-status">
            <strong>Sin estado:</strong> {describeWithoutStatus(load.withoutStatus)}
          </li>
        ) : null}
        {load.unreadable > 0 ? (
          <li className="telemetry-card" data-test-id="saved-unreadable">
            <strong>No se pudo leer:</strong> {describeUnreadable(load.unreadable)}
          </li>
        ) : null}
        {load.executionTestData.valid.length > 0 ? (
          <li className="telemetry-card" data-test-id="saved-test-data">
            {describeLoadedTestData(load.executionTestData.valid)}
          </li>
        ) : null}
        {load.executionTestData.skipped > 0 ? (
          <li className="telemetry-card" data-test-id="saved-test-data-skipped">
            <strong>Datos omitidos:</strong> {describeSkippedTestData(load.executionTestData)}
          </li>
        ) : null}
      </ul>

      <TestDataPanel cases={effectiveCases} />

      <div className="panel">
        <div className="button-row">
          <button
            type="button"
            className="button button-small button-secondary"
            data-test-id="saved-link-data"
            aria-describedby="saved-link-hint"
            onClick={() => {
              const outcome = linkSavedCases(load.cases, edits);
              setEdits(outcome.edits);
              setLinkMessage(describeLinked(outcome.updated));
            }}
          >
            {LINK_DATA_BUTTON}
          </button>
        </div>
        <p id="saved-link-hint" className="hint" data-test-id="saved-link-hint">
          {LINK_DATA_HINT}
        </p>
        <p role="status" className="muted" data-test-id="saved-link-status">
          {linkMessage}
        </p>
      </div>

      <div className="panel">
        <p id="saved-edit-hint" className="hint" data-test-id="saved-edit-hint">
          {SAVED_EDIT_HINT}
        </p>
        <ul
          className="row-list"
          aria-label="Casos aprobados cargados"
          aria-describedby="saved-edit-hint"
          data-test-id="saved-cases"
        >
          {load.cases.map((testCase) => (
            <SavedCaseRow
              key={testCase.id}
              original={testCase}
              current={edits[testCase.id] ?? testCase}
              edited={isSavedCaseEdited(edits, testCase.id)}
              onSave={(original, patch) => {
                const result = saveSavedEdit(edits, original, patch);
                if (result.ok) {
                  setEdits(result.edits);
                }
              }}
              onRestore={(id) => setEdits((current) => restoreSavedCase(current, id))}
            />
          ))}
        </ul>
      </div>

      <div className="panel">
        <p className="notice" role="note" data-test-id="saved-notice">
          Estos casos son propuestas generadas por IA que alguien aprobó en una revisión anterior. Ejecutarlos no vuelve
          a revisar la historia ni genera casos nuevos.
        </p>

        <ModelSelect testId="saved-model" label="Modelo para planificar la ejecución" />

        <div className="button-row">
          <button
            type="button"
            className="button button-primary button-cta"
            aria-disabled={active}
            aria-describedby="saved-run-hint"
            data-test-id="saved-run"
            onClick={() => (active ? undefined : runs?.controller.openConfig())}
          >
            <Play size={16} aria-hidden="true" />
            Ejecutar en la web
          </button>
        </div>
        <p id="saved-run-hint" className="hint" data-test-id="saved-run-hint">
          {active
            ? "Ya hay una ejecución en curso: espere a que termine o cancélela."
            : "Ejecuta los casos aprobados en un navegador real y muestra cuáles pasan y cuáles fallan."}
        </p>
      </div>

      {runState.view === null ? null : (
        <section className="panel" aria-labelledby="saved-execution-heading" data-test-id="saved-execution">
          <h3
            id="saved-execution-heading"
            ref={executionHeading}
            tabIndex={-1}
            className="section-title"
            data-test-id="saved-execution-heading"
          >
            {EXECUTION_TAB_LABEL}
          </h3>
          <ExecutionTab />
        </section>
      )}

      {dialogOpen ? (
        <RunDialog
          cases={effectiveCases}
          editedCaseIds={editedIds}
          dataAuthorization={{ classification: "synthetic" }}
          provisional={false}
          source="file"
        />
      ) : null}

      {confirmingBack ? (
        <ConfirmDialog
          title="Volver al inicio"
          description="Hay una ejecución en curso. Si vuelve, se cancela y se descartan sus resultados en pantalla."
          confirmLabel="Cancelar la ejecución y volver"
          cancelLabel="Seguir aquí"
          testIdPrefix="saved-leave"
          onCancel={() => setConfirmingBack(false)}
          onConfirm={() => {
            setConfirmingBack(false);
            runs?.controller.reset();
            onBack();
          }}
        />
      ) : null}
    </section>
  );
}