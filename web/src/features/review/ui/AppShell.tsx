import { useCallback, useEffect, useRef, useState } from "react";
import { hasUnexportedWork, isRunActive, type SavedCasesLoad } from "../index";
import { AnnounceContext, useRunState, useSessionApi, useSessionState } from "./context";
import { BlockedScreen } from "./BlockedScreen";
import { ConfirmDialog } from "./ConfirmDialog";
import { FailedScreen } from "./FailedScreen";
import { InputScreen } from "./InputScreen";
import { ProcessingScreen } from "./ProcessingScreen";
import { ResultScreen, createResultMemory } from "./ResultScreen";
import { SavedCasesScreen } from "./SavedCasesScreen";
import { useRunAnnouncements } from "./runAnnouncements";

/** Warns before leaving or reloading, only while there is review work that was not exported (W-23). */
function useUnloadGuard(active: boolean) {
  useEffect(() => {
    if (!active) {
      return undefined;
    }
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [active]);
}

export function AppShell() {
  const { controller, simulated, runs } = useSessionApi();
  const state = useSessionState();
  const runState = useRunState();
  const [message, setMessage] = useState("");
  const [confirmingNew, setConfirmingNew] = useState(false);
  // The cases loaded from a file (X-33). Shown instead of the entry screen, with no review session behind them: the
  // draft of the form is untouched, so going back finds it as it was.
  const [saved, setSaved] = useState<SavedCasesLoad | null>(null);
  const [returnedFromSaved, setReturnedFromSaved] = useState(false);
  // The result screen unmounts while a run is in progress; this is how it comes back on the same tab.
  const resultMemory = useRef(createResultMemory());
  const unexported = hasUnexportedWork(state);
  // A run in progress also warns: reloading loses the page's link to it (the server goes on until it ends).
  useUnloadGuard(unexported || isRunActive(runState));

  const announce = useCallback((text: string) => setMessage(text), []);
  useRunAnnouncements(runState, announce);

  let screen;
  switch (state.phase) {
    case "input":
      screen =
        saved !== null ? (
          <SavedCasesScreen
            load={saved}
            onBack={() => {
              setSaved(null);
              setReturnedFromSaved(true);
              setMessage("Volvió a la pantalla de inicio.");
            }}
          />
        ) : (
          <InputScreen
            state={state}
            focusOnReturn={returnedFromSaved}
            {...(runs === null
              ? {}
              : {
                  onSavedCases: (load: SavedCasesLoad) => {
                    setSaved(load);
                    setMessage(`Se cargaron ${load.cases.length} ${load.cases.length === 1 ? "caso aprobado" : "casos aprobados"} desde el archivo.`);
                  },
                })}
          />
        );
      break;
    case "processing":
      screen = <ProcessingScreen state={state} />;
      break;
    case "completed":
      screen = <ResultScreen state={state} memory={resultMemory.current} />;
      break;
    case "blocked":
      screen = <BlockedScreen state={state} />;
      break;
    case "failed":
      screen = <FailedScreen state={state} />;
      break;
  }

  return (
    <AnnounceContext.Provider value={announce}>
      <a className="skip-link" href="#main-content" data-test-id="skip-to-main">
        Saltar al contenido principal
      </a>
      <header className="app-header">
        <div>
          <h1 className="app-title" data-test-id="app-title">
            Agente QA
          </h1>
          <p className="app-subtitle">Revisión de historias de usuario y propuesta de casos de prueba</p>
        </div>
        <button
          type="button"
          className="button button-secondary"
          data-test-id="new-review"
          onClick={() => setConfirmingNew(true)}
        >
          Nueva revisión
        </button>
      </header>
      <main id="main-content" tabIndex={-1} className="app-main" data-test-id="app-main">
        {simulated ? (
          <div className="notice notice-warning demo-notice" role="note" data-test-id="demo-mode-notice">
            <strong>Modo demostración.</strong> Esta versión devuelve respuestas de ejemplo: no analiza la historia que usted
            escribe.
          </div>
        ) : null}
        {screen}
      </main>
      <footer className="app-footer" data-test-id="app-footer">
        <p>
          Prototipo con datos sintéticos. Nada se guarda en un servidor ni en este navegador: al cerrar o recargar la página se
          pierde la revisión, salvo lo que exporte.
        </p>
      </footer>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-test-id="live-region">
        {message}
      </div>
      {confirmingNew ? (
        <ConfirmDialog
          title="Iniciar una nueva revisión"
          description={
            unexported
              ? "Hay una revisión con cambios sin exportar. Si continúa, se borrarán el formulario y todos los resultados."
              : "Se borrarán el formulario y todos los resultados. Esta acción no se puede deshacer."
          }
          confirmLabel="Borrar y empezar de nuevo"
          testIdPrefix="new-review"
          onCancel={() => setConfirmingNew(false)}
          onConfirm={() => {
            setConfirmingNew(false);
            controller.newReview();
            // The run belongs to the review that is being discarded: it is stopped and forgotten with it.
            runs?.controller.reset();
            setSaved(null);
            setMessage("Nueva revisión iniciada. El formulario está vacío.");
          }}
        />
      ) : null}
    </AnnounceContext.Provider>
  );
}
