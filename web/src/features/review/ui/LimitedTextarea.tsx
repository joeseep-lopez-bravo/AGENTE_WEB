import { useId, useState } from "react";
import { ANSWER_MAX_LENGTH, validateAnswer } from "../index";

interface LimitedTextareaProps {
  readonly testId: string;
  readonly label: string;
  /** The stored value at mount. The field then keeps its own text so a too-long paste is shown with its error. */
  readonly initialValue: string;
  readonly readOnly?: boolean;
  readonly rows?: number | undefined;
  readonly hint?: string | undefined;
  /** Id of an element that describes the field, for example the question it answers. */
  readonly describedBy?: string | undefined;
  /** Receives only texts within the limit; a longer text is never stored. */
  readonly onValidChange: (value: string) => void;
  readonly inputRef?: (element: HTMLTextAreaElement | null) => void;
}

/** Textarea with a counter and an error when the text exceeds the 1000 character limit (W-31). */
export function LimitedTextarea({
  testId,
  label,
  initialValue,
  readOnly = false,
  rows = 3,
  hint,
  describedBy: externalDescription,
  onValidChange,
  inputRef,
}: LimitedTextareaProps) {
  const uid = useId();
  const [text, setText] = useState(initialValue);
  const validation = validateAnswer(text);
  const counterId = `${uid}-counter`;
  const errorId = `${uid}-error`;
  const hintId = `${uid}-hint`;
  const describedBy = [externalDescription ?? null, hint === undefined ? null : hintId, counterId, validation.ok ? null : errorId]
    .filter((part): part is string => part !== null)
    .join(" ");

  return (
    <div className="field">
      <label htmlFor={uid}>{label}</label>
      {hint === undefined ? null : (
        <p id={hintId} className="hint">
          {hint}
        </p>
      )}
      <textarea
        id={uid}
        ref={inputRef}
        rows={rows}
        value={text}
        readOnly={readOnly}
        aria-invalid={validation.ok ? undefined : true}
        aria-describedby={describedBy}
        data-test-id={testId}
        onChange={(event) => {
          const next = event.currentTarget.value;
          setText(next);
          if (validateAnswer(next).ok) {
            onValidChange(next);
          }
        }}
      />
      <div className="field-meta">
        <span id={counterId} className={validation.ok ? "counter" : "counter counter-over"} data-test-id={`${testId}-counter`}>
          {text.length} de {ANSWER_MAX_LENGTH} caracteres
        </span>
        {validation.ok ? null : (
          <p id={errorId} className="field-error" data-test-id={`${testId}-error`}>
            Error: {validation.message} No se guarda hasta que lo acorte.
          </p>
        )}
      </div>
    </div>
  );
}
