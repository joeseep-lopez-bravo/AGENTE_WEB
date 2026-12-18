import { useEffect, useState } from "react";
import {
  CHAIN_LABEL,
  MAX_WAIT_MS,
  describeProcessing,
  elapsedMs,
  type ProcessingState,
  type ProcessingStep,
} from "../index";
import { formatElapsed } from "../../../shared/format";
import { useAnnounce, useSessionApi } from "./context";
import { FocusHeading } from "./FocusHeading";

type Expected = ProcessingStep["expectedSeconds"];

/** Index of the announcement milestone: start, expected minimum, expected maximum, then every minute. */
function milestoneOf(seconds: number, expected: Expected): number {
  if (seconds < expected.min) {
    return 0;
  }
  if (seconds < expected.max) {
    return 1;
  }
  if (seconds < 120) {
    return 2;
  }
  return 3 + Math.floor((seconds - 120) / 60);
}

/** What the run is, in the words of each message: a review, a step of the improvement, or the test cases. */
function activityOf(step: ProcessingStep): { readonly title: string; readonly noun: string } {
  switch (step.kind) {
    case "improve":
      return { title: "Historia mejorada en curso", noun: "La historia mejorada" };
    case "cases":
      return { title: "Generación de casos en curso", noun: "La generación de casos" };
    case "review":
      return { title: "Revisión en curso", noun: "La revisión" };
  }
}

function milestoneMessage(milestone: number, seconds: number, step: ProcessingStep): string {
  const { expectedSeconds: expected } = step;
  const { noun } = activityOf(step);
  const where = step.label ?? "Revisión en curso";
  switch (milestone) {
    case 0:
      return `${step.automatic ? `${CHAIN_LABEL.autoStarted} ` : ""}${where}. Se espera entre ${expected.min} y ${expected.max} segundos.`;
    case 1:
      return `Han pasado ${expected.min} segundos. ${noun} sigue en curso.`;
    case 2:
      return `Han pasado ${expected.max} segundos, más de lo habitual. ${noun} sigue en curso.`;
    default:
      return `${noun} sigue en curso. Han pasado ${Math.floor(seconds / 60)} minutos.`;
  }
}

export function ProcessingScreen({ state }: { readonly state: ProcessingState }) {
  const { controller, clock } = useSessionApi();
  const announce = useAnnounce();
  const [now, setNow] = useState(() => clock.now());
  const step = describeProcessing(state);
  const expected = step.expectedSeconds;
  // Each call of a multi-step run has its own expected time, so the milestones count from the start of the step.
  const [stepStartedAt, setStepStartedAt] = useState(state.startedAt);
  const stepKey = `${state.job.kind}-${step.step ?? 0}`;

  useEffect(() => {
    setNow(clock.now());
    const handle = clock.setInterval(() => setNow(clock.now()), 1000);
    return () => clock.clearInterval(handle);
  }, [clock]);

  useEffect(() => {
    setStepStartedAt(clock.now());
  }, [clock, stepKey]);

  const elapsed = elapsedMs(state, now);
  const stepSeconds = Math.max(0, Math.floor((now - stepStartedAt) / 1000));
  const milestone = milestoneOf(stepSeconds, expected);
  const activity = activityOf(step);

  useEffect(() => {
    announce(milestoneMessage(milestone, stepSeconds, step));
    // Only milestone and step changes are announced, never every second.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [milestone, stepKey, announce]);

  const { request } = state;
  const maxMinutes = Math.round(MAX_WAIT_MS / 60000);

  return (
    <section aria-labelledby="processing-heading" data-test-id="screen-processing">
      <FocusHeading id="processing-heading" testId="processing-heading">
        {step.kind === "review" && state.round > 1 ? `${activity.title} (ronda ${state.round})` : activity.title}
      </FocusHeading>

      {step.automatic ? (
        <p data-test-id="processing-automatic">{CHAIN_LABEL.autoStarted}</p>
      ) : null}

      <div className="panel" aria-busy="true">
        <p className="processing-status" data-test-id="processing-status">
          <span className="spinner" aria-hidden="true" />
          {step.kind === "review"
            ? "Analizando la historia. El formulario está bloqueado mientras dura la revisión."
            : step.label}
        </p>
        <p>
          Tiempo transcurrido:{" "}
          <span role="timer" className="elapsed" data-test-id="elapsed-time">
            {formatElapsed(elapsed)}
          </span>
        </p>
        <p data-test-id="expected-wait">
          Se espera entre {expected.min} y {expected.max} segundos{step.step === null ? "" : " para este paso"}.
        </p>
        <p className="muted" data-test-id="expected-range">
          Rango esperado: {expected.min} a {expected.max} segundos. Si la espera supera los {maxMinutes} minutos, se detendrá y
          se mostrará un error.
        </p>
        <div className="button-row">
          <button
            type="button"
            className="button button-secondary"
            data-test-id="cancel-review"
            onClick={() => controller.cancel()}
          >
            Cancelar espera
          </button>
        </div>
        <p className="hint" data-test-id="cancel-hint">
          {state.resumeTo === null
            ? "Al cancelar vuelve al formulario con sus datos intactos."
            : "Al cancelar vuelve al resultado anterior, sin cambios."}{" "}
          {step.step === 2 ? "La propuesta ya redactada se descarta. " : ""}La solicitud ya enviada puede seguir ejecutándose en el
          servidor.
        </p>
      </div>

      <div className="panel" data-test-id="submitted-summary">
        <h3 className="panel-title">Datos enviados (solo lectura)</h3>
        <dl className="details">
          <dt>Título</dt>
          <dd>{request.title}</dd>
          <dt>Historia</dt>
          <dd className="preline">{request.story}</dd>
          <dt>Criterios de aceptación</dt>
          <dd>
            {request.acceptanceCriteria.length === 0 ? (
              "Ninguno"
            ) : (
              <ul>
                {request.acceptanceCriteria.map((criterion) => (
                  <li key={criterion.id}>
                    {criterion.id}: {criterion.text}
                  </li>
                ))}
              </ul>
            )}
          </dd>
          {request.context === undefined ? null : (
            <>
              <dt>Contexto</dt>
              <dd className="preline">{request.context}</dd>
            </>
          )}
          <dt>Idioma del resultado</dt>
          <dd>{request.language === "es" ? "Español" : "Inglés"}</dd>
        </dl>
      </div>
    </section>
  );
}
