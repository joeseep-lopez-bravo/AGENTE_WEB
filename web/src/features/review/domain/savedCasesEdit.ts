import { linkTestData, type TestCase } from "@contract";
import { previewTestCaseEdit, type TestCasePatch } from "./reviewState";

/**
 * Editing a loaded case before running it (qa-agent-web-execution X-62 to X-64). Pure and in memory only: the edits are
 * never written back to the file the cases came from, and they are lost when the page is reloaded. The case id cannot
 * change (the editor has no field for it, and the patch only touches the fields the creator tab already edits).
 */

/** Same bounds as the Markdown reader: more than this is not a case of ours. */
export const MAX_EDIT_FIELD_LENGTH = 2000;
export const MAX_EDIT_LIST_ITEMS = 100;

export const SAVED_EDIT_HINT = "Los cambios solo viven en esta pantalla: no se guardan en el archivo y se pierden al recargar.";

export const SAVED_EDIT_MESSAGE = {
  titleRequired: "Falta el título del caso.",
  stepsRequired: "Agregue al menos un paso: el agente ejecuta el caso paso a paso.",
  expectedOrMissing: "Si deja vacío el resultado esperado, indique en «Información faltante» por qué se desconoce.",
  fieldTooLong: (field: string) => `${field} es demasiado largo (máximo ${MAX_EDIT_FIELD_LENGTH} caracteres).`,
  tooManyLines: (field: string) => `${field} tiene demasiadas líneas (máximo ${MAX_EDIT_LIST_ITEMS}).`,
} as const;

const LISTS: readonly (readonly [keyof TestCasePatch, string])[] = [
  ["preconditions", "«Precondiciones»"],
  ["testData", "«Datos de prueba»"],
  ["steps", "«Pasos»"],
  ["missingInformation", "«Información faltante»"],
];

/** The first problem of an edit, in Spanish, or null when it can be saved. Checked before the contract's own rules. */
export function validateSavedCaseEdit(patch: TestCasePatch): string | null {
  const title = patch.title?.trim() ?? "";
  if (title === "") {
    return SAVED_EDIT_MESSAGE.titleRequired;
  }
  if (title.length > MAX_EDIT_FIELD_LENGTH) {
    return SAVED_EDIT_MESSAGE.fieldTooLong("El título");
  }
  for (const [key, label] of LISTS) {
    const items = patch[key];
    if (!Array.isArray(items)) {
      continue;
    }
    if (items.length > MAX_EDIT_LIST_ITEMS) {
      return SAVED_EDIT_MESSAGE.tooManyLines(label);
    }
    if (items.some((item) => typeof item === "string" && item.length > MAX_EDIT_FIELD_LENGTH)) {
      return SAVED_EDIT_MESSAGE.fieldTooLong(`Una línea de ${label}`);
    }
  }
  if ((patch.steps?.length ?? 0) === 0) {
    return SAVED_EDIT_MESSAGE.stepsRequired;
  }
  const expected = patch.expectedResult;
  if (typeof expected === "string" && expected.length > MAX_EDIT_FIELD_LENGTH) {
    return SAVED_EDIT_MESSAGE.fieldTooLong("El resultado esperado");
  }
  if ((expected === null || expected === undefined) && (patch.missingInformation?.length ?? 0) === 0) {
    return SAVED_EDIT_MESSAGE.expectedOrMissing;
  }
  return null;
}

/** The edited versions by case id. A case that is not here runs as the file has it. */
export type SavedEdits = Readonly<Record<string, TestCase>>;

export type SavedEditResult =
  | { readonly ok: true; readonly edits: SavedEdits }
  | { readonly ok: false; readonly message: string };

/** Only the fields the editor offers. Anything else in a patch (an id, a status) is dropped: the id cannot change. */
function editableFields(patch: TestCasePatch): TestCasePatch {
  const { title, priority, type, preconditions, testData, steps, expectedResult, missingInformation, gherkin } = patch;
  return {
    ...(title === undefined ? {} : { title }),
    ...(priority === undefined ? {} : { priority }),
    ...(type === undefined ? {} : { type }),
    ...(preconditions === undefined ? {} : { preconditions }),
    ...(testData === undefined ? {} : { testData }),
    ...(steps === undefined ? {} : { steps }),
    ...(expectedResult === undefined ? {} : { expectedResult }),
    ...(missingInformation === undefined ? {} : { missingInformation }),
    ...(gherkin === undefined ? {} : { gherkin }),
  };
}

/** Stores the edited version of a case. An edit that changes nothing leaves the case as it was loaded. */
export function saveSavedEdit(edits: SavedEdits, original: TestCase, rawPatch: TestCasePatch): SavedEditResult {
  const patch = editableFields(rawPatch);
  const problem = validateSavedCaseEdit(patch);
  if (problem !== null) {
    return { ok: false, message: problem };
  }
  const preview = previewTestCaseEdit(original, patch);
  if (!preview.ok) {
    return { ok: false, message: preview.message };
  }
  const { [original.id]: _previous, ...rest } = edits;
  return { ok: true, edits: JSON.stringify(preview.testCase) === JSON.stringify(original) ? rest : { ...rest, [original.id]: preview.testCase } };
}

/** «Restaurar el original»: forgets the edit of one case. */
export function restoreSavedCase(edits: SavedEdits, id: string): SavedEdits {
  const { [id]: _removed, ...rest } = edits;
  return rest;
}

export const LINK_DATA_BUTTON = "Enlazar datos con los pasos";
export const LINK_DATA_HINT =
  "Escribe como {{nombre}}, en los pasos, los valores que los datos de prueba de cada caso indican (por ejemplo «Usuario: standard_user»). Solo cambia esta pantalla, no el archivo, y puede restaurar cada caso.";
export const describeLinked = (updated: number): string =>
  updated === 0 ? "Ningún caso necesitaba cambios: los pasos ya nombran sus datos o no repiten ningún valor." : `${updated} ${updated === 1 ? "caso actualizado" : "casos actualizados"}.`;

/**
 * Links the test data of the loaded cases by name, in memory (user-triggered): the same deterministic rule the agent applies to
 * the cases it generates (`linkTestData`), as an edit the person can restore. A literal that a «Label: value» line states and a
 * step repeats becomes `{{label}}`; no value is invented and the file is never written. Cases that change are counted.
 */
export function linkSavedCases(cases: readonly TestCase[], edits: SavedEdits): { readonly edits: SavedEdits; readonly updated: number } {
  const effective = effectiveSavedCases(cases, edits);
  const linked = linkTestData(effective, { language: "es" });
  let next = edits;
  let updated = 0;
  for (const [index, after] of linked.cases.entries()) {
    const before = effective[index]!;
    const original = cases[index]!;
    if (after === before) continue;
    const saved = saveSavedEdit(next, original, {
      title: after.title,
      preconditions: after.preconditions,
      testData: after.testData,
      steps: after.steps,
      expectedResult: after.expectedResult,
      missingInformation: after.missingInformation,
    });
    if (saved.ok) {
      next = saved.edits;
      updated += 1;
    }
  }
  return { edits: next, updated };
}

/** What runs: the edited version of each case, or the original when it was not edited. The order is the file's. */
export function effectiveSavedCases(cases: readonly TestCase[], edits: SavedEdits): readonly TestCase[] {
  return cases.map((testCase) => edits[testCase.id] ?? testCase);
}

export const isSavedCaseEdited = (edits: SavedEdits, id: string): boolean => edits[id] !== undefined;
