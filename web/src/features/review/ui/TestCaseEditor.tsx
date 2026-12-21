import type { TestCase } from "@contract";
import { useId, useState } from "react";
import {
  GHERKIN_BLOCK_HEADING,
  PRIORITY_LABEL,
  TEST_TYPE_LABEL,
  effectiveExamples,
  gherkinPatch,
  parseGherkinLists,
  previewTestCaseEdit,
  remapExamples,
  toStepLines,
  type ExamplesTable,
  type GherkinLanguage,
  type TestCasePatch,
} from "../index";
import { useExamples, useTestData } from "./context";
import { ExamplesTableEditor } from "./GherkinBlock";
import { testId } from "./ids";

interface TestCaseEditorProps {
  readonly original: TestCase;
  readonly current: TestCase;
  readonly onSave: (patch: TestCasePatch) => void;
  readonly onCancel: () => void;
  /** The language of the story: the keywords the Gherkin lists are labelled with. Defaults to Spanish. */
  readonly language?: GherkinLanguage;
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

const LIST_LABELS = {
  es: { given: "Dado (el estado previo, un paso por línea)", when: "Cuando (lo que hace la persona, un paso por línea)", then: "Entonces (lo que se observa, un paso por línea)" },
  en: { given: "Given (the starting state, one step per line)", when: "When (what the person does, one step per line)", then: "Then (what is observed, one step per line)" },
} as const;

/** Inline editor for the editable fields of a test case (W-18). The agent's original is never overwritten. */
export function TestCaseEditor({ original, current, onSave, onCancel, validate, language = "es" }: TestCaseEditorProps) {
  const uid = useId();
  const base = testId("test-case", original.id, "edit");
  const gherkin = current.gherkin;
  const { typed, store } = useExamples();
  const { entries } = useTestData();
  const [title, setTitle] = useState(current.title);
  const [priority, setPriority] = useState(current.priority);
  const [type, setType] = useState(current.type);
  const [preconditions, setPreconditions] = useState(toLines(current.preconditions));
  const [testData, setTestData] = useState(toLines(current.testData));
  const [steps, setSteps] = useState(toLines(current.steps));
  const [expected, setExpected] = useState(current.expectedResult ?? "");
  const [missing, setMissing] = useState(toLines(current.missingInformation));
  const [given, setGiven] = useState(toStepLines(gherkin?.given ?? []));
  const [when, setWhen] = useState(toStepLines(gherkin?.when ?? []));
  const [then, setThen] = useState(toStepLines(gherkin?.then ?? []));
  const [error, setError] = useState<string | null>(null);

  // A Gherkin case is written through its lists; the usual fields are derived from them and are read-only here (G-09).
  const ownTable = gherkin?.examples === undefined ? undefined : { columns: gherkin.examples.columns, rows: gherkin.examples.rows };
  const lists = gherkin === undefined ? undefined : parseGherkinLists({ given, when, then }, ownTable);
  const tableNow = effectiveExamples(current, typed, entries);
  // The table is edited here and written to the session memory only when the edit is saved: its columns follow the lists.
  const [editedTable, setEditedTable] = useState<ExamplesTable | undefined>(undefined);
  const shownTable = lists?.ok === true && lists.gherkin.examples !== undefined && (editedTable ?? tableNow) !== undefined ? remapExamples((editedTable ?? tableNow)!, lists.gherkin.examples.columns) : undefined;

  const save = () => {
    let patch: TestCasePatch;
    if (gherkin === undefined) {
      patch = {
        title,
        priority,
        type,
        preconditions: fromLines(preconditions),
        testData: fromLines(testData),
        steps: fromLines(steps),
        expectedResult: expected.trim().length === 0 ? null : expected,
        missingInformation: fromLines(missing),
      };
    } else {
      if (lists === undefined || !lists.ok) {
        setError(lists === undefined ? "El Gherkin no es válido." : lists.message);
        return;
      }
      patch = { title, priority, type, ...gherkinPatch(lists), missingInformation: fromLines(missing) };
    }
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
    // The table the person completed follows the columns of the new lists: a column that keeps its name keeps its values.
    if (lists?.ok === true) {
      if (shownTable === undefined) store.remove(original.id);
      else store.set(original.id, shownTable);
    }
    onSave(patch);
  };

  const words = LIST_LABELS[language];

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
      {gherkin === undefined ? (
        <>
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
        </>
      ) : (
        <fieldset className="criteria" data-test-id={`${base}-gherkin`}>
          <legend>{GHERKIN_BLOCK_HEADING}</legend>
          <p className="hint">
            Un paso por línea, sin la palabra clave (el programa la agrega). Un dato variable se escribe &lt;nombre&gt; y tiene su columna en la tabla de ejemplos.
          </p>
          <div className="field">
            <label htmlFor={`${uid}-given`}>{words.given}</label>
            <textarea id={`${uid}-given`} rows={2} value={given} data-test-id={`${base}-given`} onChange={(e) => setGiven(e.currentTarget.value)} />
          </div>
          <div className="field">
            <label htmlFor={`${uid}-when`}>{words.when}</label>
            <textarea id={`${uid}-when`} rows={3} value={when} data-test-id={`${base}-when`} onChange={(e) => setWhen(e.currentTarget.value)} />
          </div>
          <div className="field">
            <label htmlFor={`${uid}-then`}>{words.then}</label>
            <textarea id={`${uid}-then`} rows={3} value={then} data-test-id={`${base}-then`} onChange={(e) => setThen(e.currentTarget.value)} />
          </div>
          {shownTable === undefined ? null : (
            <ExamplesTableEditor caseId={original.id} table={shownTable} baseId={base} onChange={setEditedTable} />
          )}
          <p className="source-label">Se derivan de lo anterior y no se editan aquí</p>
          <dl className="details" data-test-id={`${base}-derived`}>
            <dt>Precondiciones</dt>
            <dd>{lists?.ok === true ? toLines(lists.derived.preconditions) || "Ninguna" : "-"}</dd>
            <dt>Pasos</dt>
            <dd>{lists?.ok === true ? toLines(lists.derived.steps) : "-"}</dd>
            <dt>Resultado esperado</dt>
            <dd>{lists?.ok === true ? lists.derived.expectedResult : "-"}</dd>
          </dl>
        </fieldset>
      )}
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
