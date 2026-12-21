import type { TestCase } from "@contract";
import { useEffect, useRef, useState } from "react";
import { hasGherkin, validateSavedCaseEdit, type TestCasePatch } from "../index";
import { Disclosure } from "./Disclosure";
import { GherkinBlock } from "./GherkinBlock";
import { TestCaseEditor } from "./TestCaseEditor";
import { testId } from "./ids";

interface SavedCaseRowProps {
  /** The case as the file has it. It is never changed. */
  readonly original: TestCase;
  /** The version that runs: the edit, or the original. */
  readonly current: TestCase;
  readonly edited: boolean;
  readonly onSave: (original: TestCase, patch: TestCasePatch) => void;
  readonly onRestore: (id: string) => void;
}

const List = ({ items, empty }: { readonly items: readonly string[]; readonly empty: string }) =>
  items.length === 0 ? (
    <span className="muted">{empty}</span>
  ) : (
    <ul>
      {items.map((item, index) => (
        <li key={`${index}-${item}`}>{item}</li>
      ))}
    </ul>
  );

/**
 * One loaded case on the saved-cases screen (X-62, X-63): its title, how many steps it has, a preview of what the
 * agent will run, and the actions to edit it (the same editor as the creator tab) and to restore the original. The
 * focus returns to the "Editar" button when the editor closes or the original is restored.
 */
export function SavedCaseRow({ original, current, edited, onSave, onRestore }: SavedCaseRowProps) {
  const base = testId("saved-case", original.id);
  const [editing, setEditing] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);

  useEffect(() => {
    if (!editing && returnFocus.current) {
      returnFocus.current = false;
      editButton.current?.focus();
    }
  }, [editing, edited]);

  const stepsLabel = `${current.steps.length} ${current.steps.length === 1 ? "paso" : "pasos"}`;

  return (
    <li className="row saved-case" data-test-id={base}>
      <div className="row-main">
        <p className="row-text">
          <strong>{original.id}</strong> · <span data-test-id={testId(base, "title")}>{current.title}</span>
        </p>
        <span className="chips">
          <span className="chip" data-test-id={testId(base, "steps")}>
            {stepsLabel}
          </span>
          {edited ? (
            <span className="chip chip-edited" data-test-id={testId(base, "edited")}>
              Editado
            </span>
          ) : null}
        </span>
      </div>

      {editing ? (
        <TestCaseEditor
          original={original}
          current={current}
          validate={validateSavedCaseEdit}
          onSave={(patch) => {
            // The editor already ran the same rules (`validateSavedCaseEdit` and the contract), so this cannot be refused.
            onSave(original, patch);
            returnFocus.current = true;
            setEditing(false);
          }}
          onCancel={() => {
            returnFocus.current = true;
            setEditing(false);
          }}
        />
      ) : (
        <>
          <Disclosure testId={testId(base, "detail")} label="Ver el caso">
            {hasGherkin(current) ? <GherkinBlock testCase={current} language="es" baseId={base} /> : null}
            <dl className="details">
              <dt>Precondiciones</dt>
              <dd>
                <List items={current.preconditions} empty="Ninguna" />
              </dd>
              <dt>Datos de prueba</dt>
              <dd>
                <List items={current.testData} empty="Ninguno" />
              </dd>
              <dt>Pasos</dt>
              <dd>
                <ol>
                  {current.steps.map((step, index) => (
                    <li key={`${index}-${step}`}>{step}</li>
                  ))}
                </ol>
              </dd>
              <dt>Resultado esperado</dt>
              <dd>{current.expectedResult ?? "Resultado esperado desconocido"}</dd>
            </dl>
          </Disclosure>
          <div className="button-row">
            <button
              ref={editButton}
              type="button"
              className="button button-small button-secondary"
              aria-label={`Editar ${original.id}`}
              data-test-id={testId(base, "edit")}
              onClick={() => setEditing(true)}
            >
              Editar
            </button>
            {edited ? (
              <button
                type="button"
                className="button button-small button-secondary"
                aria-label={`Restaurar el original de ${original.id}`}
                data-test-id={testId(base, "restore")}
                onClick={() => {
                  returnFocus.current = true;
                  onRestore(original.id);
                }}
              >
                Restaurar el original
              </button>
            ) : null}
          </div>
        </>
      )}
    </li>
  );
}
