import { useEffect, useMemo, useRef, useState } from "react";
import {
  EXECUTION_TAB_LABEL,
  SAVED_EDIT_HINT,
  effectiveSavedCases,
  isRunActive,
  isSavedCaseEdited,
  describeSavedCounts,
  describeUnreadable,
  describeWithoutStatus,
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

interface SavedCasesScreenProps {
  readonly load: SavedCasesLoad;
  /** Back to the entry screen. The run, if there is one, was already stopped and forgotten. */
  readonly onBack: () => void;
}

/**
 * The cases loaded from a file (X-33 to X-36): what the file carries, the way to run them, and the same
 * "Ejecución" view as in the review, with no review session behind it. The run is cancelled and forgotten when the
 * person goes back.
 */
export function SavedCasesScreen({ load, onBack }: SavedCasesScreenProps) {
  const { runs } = useSessionApi();
  const runState = useRunState();
  const [confirmingBack, setConfirmingBack] = useState(false);
  // Edited versions of the loaded cases (X-62): memory only, never written back, lost with this screen.
  const [edits, setEdits] = useState<SavedEdits>({});
  const effectiveCases = useMemo(() => effectiveSavedCases(load.cases, edits), [load.cases, edits]);
  const editedIds = useMemo(() => load.cases.filter((testCase) => isSavedCaseEdited(edits, testCase.id)).map((testCase) => testCase.id), [load.cases, edits]);
  const executionHeading = useRef<HTMLHeadingElement>(null);
  const active = isRunActive(runState);
  const dialogOpen = runs !== null && (runState.phase === "configuring" || runState.phase === "starting");

  // When a run is accepted the view shows it and takes the focus, once per run (the same as the review's tab).
  const previousPhase = useRef(runState.phase);
  useEffect(() => {
    if (previousPhase.current === "starting" && runState.phase === "running") {
      executionHeading.current?.focus();
    }
    previousPhase.current = runState.phase;
  }, [runState.phase]);

  // Leaving this screen must not leave the form open in the controller.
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
      <FocusHeading id="saved-heading" testId="saved-heading">
        Casos guardados
      </FocusHeading>

      <div className="button-row">
        <button type="button" className="button button-secondary" data-test-id="saved-back" onClick={goBack}>
          Volver
        </button>
      </div>

      <ul className="plain-list run-summary" aria-label="Archivo cargado" data-test-id="saved-summary">
        <li data-test-id="saved-title">
          <strong>Historia:</strong> {load.title}
        </li>
        {load.sourceModel === null ? null : (
          <li data-test-id="saved-model-source">
            <strong>Modelo que generó los casos:</strong> {load.sourceModel}
          </li>
        )}
        <li data-test-id="saved-counts">
          <strong>Casos:</strong> {describeSavedCounts(load)}
        </li>
        {load.withoutStatus > 0 ? (
          <li data-test-id="saved-without-status">
            <strong>Sin estado:</strong> {describeWithoutStatus(load.withoutStatus)}
          </li>
        ) : null}
        {load.unreadable > 0 ? (
          <li data-test-id="saved-unreadable">
            <strong>No se pudo leer:</strong> {describeUnreadable(load.unreadable)}
          </li>
        ) : null}
      </ul>

      <p id="saved-edit-hint" className="hint" data-test-id="saved-edit-hint">
        {SAVED_EDIT_HINT}
      </p>
      <ul className="row-list" aria-label="Casos aprobados cargados" aria-describedby="saved-edit-hint" data-test-id="saved-cases">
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

      <p className="notice" role="note" data-test-id="saved-notice">
        Estos casos son propuestas generadas por IA que alguien aprobó en una revisión anterior. Ejecutarlos no vuelve a revisar la
        historia ni genera casos nuevos.
      </p>

      <ModelSelect testId="saved-model" label="Modelo para planificar la ejecución" />

      <div className="button-row">
        <button
          type="button"
          className="button button-primary"
          aria-disabled={active}
          aria-describedby="saved-run-hint"
          data-test-id="saved-run"
          onClick={() => (active ? undefined : runs?.controller.openConfig())}
        >
          Ejecutar en la web
        </button>
      </div>
      <p id="saved-run-hint" className="hint" data-test-id="saved-run-hint">
        {active
          ? "Ya hay una ejecución en curso: espere a que termine o cancélela."
          : "Ejecuta los casos aprobados en un navegador real y muestra cuáles pasan y cuáles fallan."}
      </p>

      {runState.view === null ? null : (
        <section aria-labelledby="saved-execution-heading" data-test-id="saved-execution">
          <h3 id="saved-execution-heading" ref={executionHeading} tabIndex={-1} data-test-id="saved-execution-heading">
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
