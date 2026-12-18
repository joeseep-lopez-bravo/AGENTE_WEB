import { describe, expect, it } from "vitest";
import {
  MAX_EDIT_FIELD_LENGTH,
  MAX_EDIT_LIST_ITEMS,
  SAVED_EDIT_MESSAGE,
  effectiveSavedCases,
  isSavedCaseEdited,
  restoreSavedCase,
  saveSavedEdit,
  validateSavedCaseEdit,
} from "./savedCasesEdit";
import { makeTestCase } from "../../../test/builders";

const first = makeTestCase("TC-001");
const second = makeTestCase("TC-002");
const valid = { title: "Nuevo título", steps: ["Un paso."], expectedResult: "Algo pasa.", preconditions: [], testData: [], missingInformation: [] };

describe("validateSavedCaseEdit: what can be saved (X-63)", () => {
  it("accepts a case with a title, a step and an expected result", () => {
    expect(validateSavedCaseEdit(valid)).toBeNull();
    // An unknown expected result is fine when the missing information says why.
    expect(validateSavedCaseEdit({ ...valid, expectedResult: null, missingInformation: ["No se sabe."] })).toBeNull();
  });

  it.each([
    ["an empty title", { ...valid, title: "   " }, SAVED_EDIT_MESSAGE.titleRequired],
    ["no steps", { ...valid, steps: [] }, SAVED_EDIT_MESSAGE.stepsRequired],
    ["no expected result and nothing said about it", { ...valid, expectedResult: null }, SAVED_EDIT_MESSAGE.expectedOrMissing],
    ["a title over the limit", { ...valid, title: "x".repeat(MAX_EDIT_FIELD_LENGTH + 1) }, SAVED_EDIT_MESSAGE.fieldTooLong("El título")],
    ["a step over the limit", { ...valid, steps: ["x".repeat(MAX_EDIT_FIELD_LENGTH + 1)] }, SAVED_EDIT_MESSAGE.fieldTooLong("Una línea de «Pasos»")],
    ["an expected result over the limit", { ...valid, expectedResult: "x".repeat(MAX_EDIT_FIELD_LENGTH + 1) }, SAVED_EDIT_MESSAGE.fieldTooLong("El resultado esperado")],
    ["too many test data lines", { ...valid, testData: Array.from({ length: MAX_EDIT_LIST_ITEMS + 1 }, (_, index) => `d${index}`) }, SAVED_EDIT_MESSAGE.tooManyLines("«Datos de prueba»")],
  ])("refuses %s with a Spanish message", (_label, patch, message) => {
    expect(validateSavedCaseEdit(patch)).toBe(message);
  });

  it("allows a field exactly at the limit", () => {
    expect(validateSavedCaseEdit({ ...valid, title: "x".repeat(MAX_EDIT_FIELD_LENGTH) })).toBeNull();
    expect(validateSavedCaseEdit({ ...valid, steps: Array.from({ length: MAX_EDIT_LIST_ITEMS }, (_, index) => `p${index}`) })).toBeNull();
  });
});

describe("saved edits: edit, run, restore (X-62, X-64)", () => {
  it("keeps the edited version apart, never changes the original and never changes the id", () => {
    const result = saveSavedEdit({}, first, { ...valid, title: "Editado" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.edits["TC-001"]).toMatchObject({ id: "TC-001", title: "Editado", steps: ["Un paso."] });
    expect(first.title).toBe("Case TC-001");
    expect(isSavedCaseEdited(result.edits, "TC-001")).toBe(true);
    expect(isSavedCaseEdited(result.edits, "TC-002")).toBe(false);
    // What runs: the edit where there is one, the file's case everywhere else, in the file's order.
    expect(effectiveSavedCases([first, second], result.edits).map((item) => `${item.id}:${item.title}`)).toEqual(["TC-001:Editado", "TC-002:Case TC-002"]);
  });

  it("a patch that carries another id cannot change the case id", () => {
    const patch = { ...valid, id: "TC-999" } as never;
    const result = saveSavedEdit({}, first, patch);
    expect(result.ok && result.edits["TC-001"]?.id).toBe("TC-001");
    expect(result.ok && Object.keys(result.edits)).toEqual(["TC-001"]);
  });

  it("an edit that changes nothing is not an edit, and restoring forgets the edit", () => {
    const same = {
      title: first.title,
      priority: first.priority,
      type: first.type,
      preconditions: first.preconditions,
      testData: first.testData,
      steps: first.steps,
      expectedResult: first.expectedResult,
      missingInformation: first.missingInformation,
    };
    const unchanged = saveSavedEdit({}, first, same);
    expect(unchanged).toEqual({ ok: true, edits: {} });

    const edited = saveSavedEdit({}, first, valid);
    if (!edited.ok) throw new Error(edited.message);
    expect(restoreSavedCase(edited.edits, "TC-001")).toEqual({});
    expect(effectiveSavedCases([first], restoreSavedCase(edited.edits, "TC-001"))).toEqual([first]);
    // Editing the same text back also returns to the original.
    expect(saveSavedEdit(edited.edits, first, same)).toEqual({ ok: true, edits: {} });
  });

  it("an invalid edit is refused with the message and leaves the edits as they were", () => {
    const before = saveSavedEdit({}, second, valid);
    if (!before.ok) throw new Error(before.message);
    const refused = saveSavedEdit(before.edits, first, { ...valid, steps: [] });
    expect(refused).toEqual({ ok: false, message: SAVED_EDIT_MESSAGE.stepsRequired });
  });

  it("keeps the case content as typed, test data included, because it is case content", () => {
    const result = saveSavedEdit({}, first, { ...valid, testData: ["usuario: ana_perez"] });
    expect(result.ok && result.edits["TC-001"]?.testData).toEqual(["usuario: ana_perez"]);
  });
});
