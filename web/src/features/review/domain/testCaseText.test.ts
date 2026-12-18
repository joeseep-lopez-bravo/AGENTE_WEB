import { describe, expect, it } from "vitest";
import { makeCompleted, makeTestCase } from "../../../test/builders";
import { formatTestCaseText } from "./testCaseText";

describe("formatTestCaseText", () => {
  const response = makeCompleted();

  it("renders all fields in plain text with numbered steps and resolved assumptions", () => {
    const testCase = makeTestCase("TC-002", { assumptionIds: ["A-001"] });
    const text = formatTestCaseText(testCase, response.assumptions);
    expect(text).toContain("TC-002: Case TC-002");
    expect(text).toContain("1. Add items.");
    expect(text).toContain("2. Pay.");
    expect(text).toContain("Resultado esperado: 15% is deducted.");
    expect(text).toContain("A-001: Discounts are rounded to cents.");
  });

  it("states an unknown expected result and lists the missing information", () => {
    const testCase = makeTestCase("TC-009", { expectedResult: null, missingInformation: ["Rounding rule."] });
    const text = formatTestCaseText(testCase, []);
    expect(text).toContain("Resultado esperado desconocido");
    expect(text).toContain("- Rounding rule.");
    expect(text).not.toContain("Supuestos");
  });
});
