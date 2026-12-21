import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { Activity, AlertTriangle, RotateCcw, ShieldCheck } from "lucide-react";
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

const EXECUTIVE_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

const FLOW_STEPS = [
  { id: "entry", label: "Especificación" },
  { id: "analysis", label: "Análisis IA" },
  { id: "result", label: "Dictamen y QA" },
] as const;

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
  const { controller, simulated, runs, testData, exampleTables } = useSessionApi();
  const state = useSessionState();
  const runState = useRunState();
  const [message, setMessage] = useState("");
  const [confirmingNew, setConfirmingNew] = useState(false);
  const [saved, setSaved] = useState<SavedCasesLoad | null>(null);
  const [returnedFromSaved, setReturnedFromSaved] = useState(false);
  const resultMemory = useRef(createResultMemory());
  const unexported = hasUnexportedWork(state);
  const runActive = isRunActive(runState);
  useUnloadGuard(unexported || runActive);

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
                    setMessage(
                      `Se cargaron ${load.cases.length} ${load.cases.length === 1 ? "caso aprobado" : "casos aprobados"} desde el archivo.`,
                    );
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

  const screenKey = state.phase === "input" && saved !== null ? "saved" : state.phase;
  // A new run is a new screen even when the answer arrives before the previous one finished leaving: the result of a
  // round must mount again (heading focus, landing tab) and never reuse the instance of the round before.
  const stageKey = `${screenKey}-${state.runId}`;
  const stepIndex = state.phase === "input" ? 0 : state.phase === "processing" ? 1 : 2;

  return (
    <MotionConfig reducedMotion="user">
      <AnnounceContext.Provider value={announce}>
        <a className="skip-link" href="#main-content" data-test-id="skip-to-main">
          Saltar al contenido principal
        </a>
        <header className="app-header">
          <div className="app-header-inner">
            <div className="app-brand">
              <span className="app-emblem" aria-hidden="true">
                <ShieldCheck size={20} strokeWidth={2.1} />
              </span>
              <div>
                <div className="app-title-row">
                  <h1 className="app-title" data-test-id="app-title">
                    Agente QA
                  </h1>
                  <span className="app-suite-pill" aria-hidden="true">
                    Advantage QA Suite
                  </span>
                </div>
                <p className="app-subtitle">Revisión de historias de usuario y propuesta de casos de prueba</p>
              </div>
            </div>

            <ol className="phase-stepper" aria-hidden="true">
              {FLOW_STEPS.map((step, index) => {
                const status = index < stepIndex ? "is-done" : index === stepIndex ? "is-active" : "";
                return (
                  <li key={step.id} className={`phase-step ${status}`}>
                    <span className="phase-step-num">{index + 1}</span>
                    <span>{step.label}</span>
                  </li>
                );
              })}
            </ol>

            <div className="app-header-actions">
              {runActive ? (
                <span className="live-run-pill" aria-hidden="true">
                  <span className="pulse-dot" />
                  <Activity size={14} />
                  Ejecución activa
                </span>
              ) : null}
              <button
                type="button"
                className="button button-secondary topbar-button"
                data-test-id="new-review"
                onClick={() => setConfirmingNew(true)}
              >
                <RotateCcw size={15} aria-hidden="true" />
                Nueva revisión
              </button>
            </div>
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="app-main" data-test-id="app-main">
          {simulated ? (
            <div className="notice notice-warning demo-notice" role="note" data-test-id="demo-mode-notice">
              <AlertTriangle size={17} aria-hidden="true" />
              <span>
                <strong>Modo demostración.</strong> Esta versión devuelve respuestas de ejemplo: no analiza la historia que
                usted escribe.
              </span>
            </div>
          ) : null}

          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={stageKey}
              className="screen-stage"
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.24, ease: EXECUTIVE_EASE }}
            >
              {screen}
            </motion.div>
          </AnimatePresence>
        </main>

        <footer className="app-footer" data-test-id="app-footer">
          <div className="app-footer-inner">
            <ShieldCheck size={16} aria-hidden="true" />
            <p>
              Prototipo con datos sintéticos. Nada se guarda en un servidor ni en este navegador: al cerrar o recargar la
              página se pierde la revisión, salvo lo que exporte.
            </p>
          </div>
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
              runs?.controller.reset();
              // The test data of the session go with the rest (X-82).
              testData.clear();
              exampleTables.clear();
              setSaved(null);
              setMessage("Nueva revisión iniciada. El formulario está vacío.");
            }}
          />
        ) : null}
      </AnnounceContext.Provider>
    </MotionConfig>
  );
}