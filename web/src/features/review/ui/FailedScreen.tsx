import { useEffect } from "react";
import { ERROR_CODE_LABEL, type FailedState } from "../index";
import { useAnnounce, useSessionApi } from "./context";
import { FocusHeading } from "./FocusHeading";
import { jobCopy } from "./jobCopy";
import { describeFailure } from "./failureGuide";

export function FailedScreen({ state }: { readonly state: FailedState }) {
  const { controller } = useSessionApi();
  const announce = useAnnounce();
  const { error } = state;
  const copy = jobCopy(state.job);
  const guide = describeFailure(state.job, state.round, error);

  useEffect(() => {
    announce(`${copy.failedAnnouncement}: ${ERROR_CODE_LABEL[error.code]}.`);
  }, [announce, error, copy.failedAnnouncement]);

  return (
    <section aria-labelledby="failed-heading" data-test-id="screen-failed">
      <FocusHeading id="failed-heading" testId="failed-heading">
        {copy.failedTitle}
      </FocusHeading>
      <div className="notice notice-error" role="note">
        {copy.failedNotice}
      </div>
      <div className="panel">
        <dl className="details">
          <dt>Dónde ocurrió</dt>
          <dd data-test-id="failed-step">{guide.step}</dd>
          <dt>Qué falló</dt>
          <dd data-test-id="failed-origin">{guide.origin}</dd>
          <dt>Qué hacer</dt>
          <dd data-test-id="failed-action">{guide.action}</dd>
          <dt>Tipo de error</dt>
          <dd data-test-id="failed-label">{ERROR_CODE_LABEL[error.code]}</dd>
          <dt>Código</dt>
          <dd data-test-id="failed-code">
            <code>{error.code}</code>
          </dd>
          <dt>Mensaje técnico</dt>
          <dd data-test-id="failed-message">{error.message}</dd>
          <dt>Reintento</dt>
          <dd data-test-id="failed-retryable">
            {error.retryable ? "Se puede reintentar con los mismos datos." : "No se puede reintentar. Revise los datos o contacte al equipo."}
          </dd>
        </dl>
      </div>
      <div className="button-row">
        {error.retryable ? (
          <button
            type="button"
            className="button button-primary"
            data-test-id="retry-review"
            onClick={() => controller.retry()}
          >
            Reintentar
          </button>
        ) : null}
        <button
          type="button"
          className="button button-secondary"
          data-test-id="back-to-input"
          onClick={() => controller.dispatch({ type: "back_to_input" })}
        >
          {state.resumeTo === null ? "Volver y editar los datos" : "Volver al resultado anterior"}
        </button>
      </div>
    </section>
  );
}
