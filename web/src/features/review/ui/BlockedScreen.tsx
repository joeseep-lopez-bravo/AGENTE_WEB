import {
  BLOCKED_REASON_LABEL,
  type BlockedState,
} from "../index";
import { useAnnounce, useSessionApi } from "./context";
import { FocusHeading } from "./FocusHeading";
import { jobCopy } from "./jobCopy";
import { useEffect } from "react";

const REASON_EXPLANATION: Readonly<Record<string, string>> = {
  // The agent no longer emits credentials_detected (product decision: test data only). The text stays so an older
  // server or a saved file that still carries the code is shown with a clear message instead of a bare code.
  credentials_detected:
    "Un servidor anterior detuvo la revisión por posibles credenciales en el texto. Esta versión ya no limita ese contenido: vuelva a enviar.",
  authorization_missing:
    "Los datos no cuentan con la autorización necesaria para ser procesados. Esta versión solo admite datos sintéticos.",
  model_not_permitted:
    "El modelo configurado no está permitido para este tipo de datos, por lo que la revisión no se realizó.",
};

export function BlockedScreen({ state }: { readonly state: BlockedState }) {
  const { controller } = useSessionApi();
  const announce = useAnnounce();
  const label = BLOCKED_REASON_LABEL[state.reason] ?? state.reason;
  const copy = jobCopy(state.job);

  useEffect(() => {
    announce(`${copy.blockedAnnouncement}: ${label}. No se envió nada al modelo.`);
  }, [announce, label, copy.blockedAnnouncement]);

  return (
    <section aria-labelledby="blocked-heading" data-test-id="screen-blocked">
      <FocusHeading id="blocked-heading" testId="blocked-heading">
        {copy.blockedTitle}
      </FocusHeading>
      <div className="notice notice-warning" role="note" data-test-id="blocked-nothing-sent">
        <strong>No se envió nada al modelo.</strong> No se procesó ningún dato y no hay resultados que mostrar.
      </div>
      <div className="panel">
        <h3 className="panel-title">Motivo</h3>
        <p data-test-id="blocked-reason">
          <strong>{label}.</strong>
        </p>
        <p data-test-id="blocked-explanation">{REASON_EXPLANATION[state.reason] ?? ""}</p>
        <h3 className="panel-title">Validación requerida</h3>
        <ul data-test-id="blocked-required-validation">
          {state.requiredValidation.map((item, index) => (
            <li key={`${index}-${item}`}>{item}</li>
          ))}
        </ul>
      </div>
      <div className="button-row">
        <button
          type="button"
          className="button button-primary"
          data-test-id="back-to-input"
          onClick={() => controller.dispatch({ type: "back_to_input" })}
        >
          {state.resumeTo === null ? "Volver y editar los datos" : "Volver al resultado anterior"}
        </button>
      </div>
      <p className="hint">
        {state.resumeTo === null ? "Sus datos se conservan en el formulario." : "El resultado anterior se conserva tal como estaba."}
      </p>
    </section>
  );
}
