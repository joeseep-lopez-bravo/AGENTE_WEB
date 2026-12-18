import type { TestCase } from "@contract";
import { useId, useState } from "react";
import {
  PRIORITY_LABEL,
  TEST_TYPE_LABEL,
  previewTestCaseEdit,
  type TestCasePatch,
} from "../index";
import { testId } from "./ids";

interface TestCaseEditorProps {
  readonly original: TestCase;
  readonly current: TestCase;
  readonly onSave: (patch: TestCasePatch) => void;
  readonly onCancel: () => void;
  /**
   * An extra check before the contract's own (used by the saved-cases screen for its limits). Returns the message to
   * show, or null. The creator tab does not pass it and behaves as before.
   */
  readonly validate?: (patch: TestCasePatch) => string | null;
}

const toLines = (items: readonly string[]) => items.join("\n");
const fromLines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

/** Inline editor for the editable fields of a test case (W-18). The agent's original is never overwritten. */
export function TestCaseEditor({ original, current, onSave, onCancel, validate }: TestCaseEditorProps) {
  const uid = useId();
  const base = testId("test-case", original.id, "edit");
  const [title, setTitle] = useState(current.title);
  const [priority, setPriority] = useState(current.priority);
  const [type, setType] = useState(current.type);
  const [preconditions, setPreconditions] = useState(toLines(current.preconditions));
  const [testData, setTestData] = useState(toLines(current.testData));
  const [steps, setSteps] = useState(toLines(current.steps));
  const [expected, setExpected] = useState(current.expectedResult ?? "");
  const [missing, setMissing] = useState(toLines(current.missingInformation));
  const [error, setError] = useState<string | null>(null);

  const save = () => {
    const patch: TestCasePatch = {
      title,
      priority,
      type,
      preconditions: fromLines(preconditions),
      testData: fromLines(testData),
      steps: fromLines(steps),
      expectedResult: expected.trim().length === 0 ? null : expected,
      missingInformation: fromLines(missing),
    };
    const problem = validate?.(patch) ?? null;
    if (problem !== null) {
      setError(problem);
      return;
    }
    const preview = previewTestCaseEdit(original, patch);
    if (!preview.ok) {
      setError(
        "El caso editado no es válido. Debe tener título y al menos un paso; si el resultado esperado queda vacío, indique la información faltante.",
      );
      return;
    }
    onSave(patch);
  };

  return (
    <div className="editor" role="group" aria-label={`Edición de ${original.id}`} data-test-id={base}>
      <div className="field">
        <label htmlFor={`${uid}-title`}>Título</label>
        <input id={`${uid}-title`} type="text" value={title} data-test-id={`${base}-title`} onChange={(e) => setTitle(e.currentTarget.value)} />
      </div>
      <div className="filters">
        <div className="filter">
          <label htmlFor={`${uid}-priority`}>Prioridad</label>
          <select id={`${uid}-priority`} value={priority} data-test-id={`${base}-priority`} onChange={(e) => setPriority(e.currentTarget.value as TestCase["priority"])}>
            {(Object.keys(PRIORITY_LABEL) as TestCase["priority"][]).map((value) => (
              <option key={value} value={value}>{PRIORITY_LABEL[value]}</option>
            ))}
          </select>
        </div>
        <div className="filter">
          <label htmlFor={`${uid}-type`}>Tipo</label>
          <select id={`${uid}-type`} value={type} data-test-id={`${base}-type`} onChange={(e) => setType(e.currentTarget.value as TestCase["type"])}>
            {(Object.keys(TEST_TYPE_LABEL) as TestCase["type"][]).map((value) => (
              <option key={value} value={value}>{TEST_TYPE_LABEL[value]}</option>
            ))}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${uid}-pre`}>Precondiciones (una por línea)</label>
        <textarea id={`${uid}-pre`} rows={2} value={preconditions} data-test-id={`${base}-preconditions`} onChange={(e) => setPreconditions(e.currentTarget.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${uid}-data`}>Datos de prueba (uno por línea)</label>
        <textarea id={`${uid}-data`} rows={2} value={testData} data-test-id={`${base}-test-data`} onChange={(e) => setTestData(e.currentTarget.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${uid}-steps`}>Pasos (uno por línea)</label>
        <textarea id={`${uid}-steps`} rows={4} value={steps} data-test-id={`${base}-steps`} onChange={(e) => setSteps(e.currentTarget.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${uid}-expected`}>Resultado esperado (vacío si se desconoce)</label>
        <textarea id={`${uid}-expected`} rows={2} value={expected} data-test-id={`${base}-expected`} onChange={(e) => setExpected(e.currentTarget.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${uid}-missing`}>Información faltante (una por línea)</label>
        <textarea id={`${uid}-missing`} rows={2} value={missing} data-test-id={`${base}-missing`} onChange={(e) => setMissing(e.currentTarget.value)} />
      </div>
      {error === null ? null : (
        <p role="alert" className="field-error" data-test-id={`${base}-error`}>
          Error: {error}
        </p>
      )}
      <div className="button-row">
        <button type="button" className="button button-primary" data-test-id={`${base}-save`} onClick={save}>
          Guardar edición
        </button>
        <button type="button" className="button button-secondary" data-test-id={`${base}-cancel`} onClick={onCancel}>
          Cancelar edición
        </button>
      </div>
    </div>
  );
}
