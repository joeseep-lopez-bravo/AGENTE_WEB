import { useId } from "react";
import { UNVALIDATED_MODEL_HINT, hasModelChoice, modelOptionLabel } from "../index";
import { useModelChoice } from "./context";

interface ModelSelectProps {
  /** Prefix of the `data-test-id`s: the select is `<testId>` and its hint `<testId>-hint`. */
  readonly testId: string;
  readonly label: string;
}

/**
 * The model of the session, fed by the server's list. It renders nothing without a list or with a single model
 * (AC-M6): there is nothing to choose, and the default is used. A model that was not evaluated says so in its
 * option and in one line under the select (AC-M7).
 */
export function ModelSelect({ testId, label }: ModelSelectProps) {
  const { catalog, selected, select } = useModelChoice();
  const id = useId();
  const hintId = `${id}-hint`;
  if (!hasModelChoice(catalog)) {
    return null;
  }
  const value = selected ?? catalog.default;
  const unvalidated = catalog.models.find((model) => model.id === value)?.validated === false;
  return (
    <div className="field" data-test-id={`${testId}-field`}>
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        data-test-id={testId}
        value={value}
        aria-describedby={unvalidated ? hintId : undefined}
        onChange={(event) => select(event.currentTarget.value)}
      >
        {catalog.models.map((model) => (
          <option key={model.id} value={model.id}>
            {modelOptionLabel(catalog, model)}
          </option>
        ))}
      </select>
      {unvalidated ? (
        <p id={hintId} className="hint" data-test-id={`${testId}-hint`}>
          {UNVALIDATED_MODEL_HINT}
        </p>
      ) : null}
    </div>
  );
}
