import type { Assumption, TestCase } from "@contract";
import {
  PRIORITY_LABEL,
  TECHNIQUE_LABEL,
  TEST_TYPE_LABEL,
  formatSourceRef,
} from "./labels";

function list(title: string, items: readonly string[], numbered = false): string[] {
  if (items.length === 0) {
    return [];
  }
  return [
    `${title}:`,
    ...items.map((item, index) => (numbered ? `${index + 1}. ${item}` : `- ${item}`)),
  ];
}

/**
 * Plain-text rendering of one test case for the clipboard (W-22). It is a
 * proposal: the text says nothing about approval.
 */
export function formatTestCaseText(
  testCase: TestCase,
  assumptions: readonly Assumption[],
): string {
  const lines = [
    `${testCase.id}: ${testCase.title}`,
    `Prioridad: ${PRIORITY_LABEL[testCase.priority]}. Tipo: ${TEST_TYPE_LABEL[testCase.type]}.`,
    `Origen: ${testCase.sourceRefs.map(formatSourceRef).join(", ")}`,
    `Técnica: ${TECHNIQUE_LABEL[testCase.technique]}. ${testCase.techniqueRationale}`,
    ...list("Precondiciones", testCase.preconditions),
    ...list("Datos de prueba", testCase.testData),
    ...list("Pasos", testCase.steps, true),
    testCase.expectedResult === null
      ? "Resultado esperado desconocido"
      : `Resultado esperado: ${testCase.expectedResult}`,
    ...list("Información faltante", testCase.missingInformation),
    ...list(
      "Supuestos",
      assumptions.map((assumption) => `${assumption.id}: ${assumption.statement}`),
    ),
  ];
  return lines.join("\n");
}
