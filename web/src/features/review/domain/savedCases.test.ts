import { describe, expect, it } from "vitest";
import { DecideNextActionRequestSchema, SUPPORTED_CONTRACT_VERSIONS } from "@contract";
import { type ExportScope } from "./export";
import { MAX_SAVED_FILE_BYTES, SAVED_CASES_MESSAGE, checkSavedFileSize, describeSavedCounts, parseSavedCases } from "./savedCases";
import { editTestCase } from "./reviewState";
import { makeCompleted, makeRequest } from "../../../test/builders";
import { makeSavedExport as exportText, withHeader } from "../../../test/savedExport";

describe("parseSavedCases: the tool's own export", () => {
  it.each<ExportScope>(["approved_test_cases", "full"])("reads the %s scope and keeps only the approved cases", (scope) => {
    const result = parseSavedCases(exportText(scope));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.load.cases.map((item) => item.id)).toEqual(["TC-001"]);
    expect(result.load.title).toBe(makeRequest().title);
    expect(result.load.sourceModel).toBe("test-model");
    expect(result.load.scope).toBe(scope);
    // The ones in the file that are not approved: the full export keeps them, the approved-only one never had them.
    expect(result.load.ignored).toBe(scope === "full" ? 2 : 0);
  });

  it("carries everything the planner needs per case, with no review annotation (AC-X14)", () => {
    const result = parseSavedCases(exportText("approved_test_cases"));
    if (!result.ok) throw new Error(result.message);
    const [testCase] = result.load.cases;
    expect(testCase).not.toHaveProperty("review");
    expect(testCase).toMatchObject({
      id: "TC-001",
      title: expect.any(String),
      preconditions: expect.any(Array),
      testData: expect.any(Array),
      steps: expect.any(Array),
      expectedResult: expect.any(String),
    });
    const request = DecideNextActionRequestSchema.safeParse({
      testCase,
      placeholders: [],
      observation: { url: "https://example.com/", title: "Example", snapshot: "URL: https://example.com/" },
      history: [],
      remainingActions: 25,
      progress: { done: [], current: null, next: 1, total: testCase!.steps.length, obstaclesUsed: 0 },
      dataAuthorization: { classification: "synthetic" },
    });
    expect(request.success).toBe(true);
  });

  it("an edited case loads as edited", () => {
    const text = exportText("approved_test_cases", { edit: (review) => editTestCase(review, makeCompleted().testCases[0]!, { title: "Edited title" }) });
    const result = parseSavedCases(text);
    if (!result.ok) throw new Error(result.message);
    expect(result.load.cases[0]?.title).toBe("Edited title");
  });

  it.each(SUPPORTED_CONTRACT_VERSIONS)("accepts the contract version %s", (version) => {
    expect(parseSavedCases(withHeader(exportText("approved_test_cases"), { contractVersion: version })).ok).toBe(true);
  });

  it("describes the counts in the person's words", () => {
    expect(describeSavedCounts({ cases: [{}, {}, {}] as never, ignored: 5 })).toBe("3 aprobados cargados, 5 ignorados (pendientes o rechazados)");
    expect(describeSavedCounts({ cases: [{}] as never, ignored: 1 })).toBe("1 aprobado cargado, 1 ignorado (pendientes o rechazados)");
  });
});

describe("parseSavedCases: files that cannot be used (X-34, AC-X16)", () => {
  const valid = exportText("full");
  const noneApproved = JSON.stringify({ ...JSON.parse(valid), testCases: JSON.parse(valid).testCases.filter((item: { review: { decision: string } }) => item.review.decision !== "approved") });
  const noCases = JSON.stringify({ ...JSON.parse(valid), testCases: [] });
  const brokenCase = JSON.stringify({
    ...JSON.parse(valid),
    testCases: [{ ...JSON.parse(valid).testCases[0], steps: [] }],
  });
  const duplicated = (() => {
    const document = JSON.parse(valid) as { testCases: { id: string; review: { decision: string } }[] };
    return JSON.stringify({ ...document, testCases: [document.testCases[0], document.testCases[0]] });
  })();

  it.each([
    ["not JSON", "esto no es json {", "not_json", SAVED_CASES_MESSAGE.not_json],
    ["an array", "[1,2]", "not_export", SAVED_CASES_MESSAGE.not_export],
    ["another JSON", JSON.stringify({ name: "package", version: "1.0.0" }), "not_export", SAVED_CASES_MESSAGE.not_export],
    ["a review request, not an export", JSON.stringify(makeRequest()), "not_export", SAVED_CASES_MESSAGE.not_export],
    ["a version this screen does not know", withHeader(valid, { contractVersion: "9.9.9" }), "unsupported_version", SAVED_CASES_MESSAGE.unsupported_version],
    ["no test cases", noCases, "no_cases", SAVED_CASES_MESSAGE.no_cases],
    ["no approved case", noneApproved, "no_approved", SAVED_CASES_MESSAGE.no_approved(2)],
    ["an approved case that breaks the contract", brokenCase, "not_export", SAVED_CASES_MESSAGE.not_export],
    ["two cases with the same id", duplicated, "not_export", SAVED_CASES_MESSAGE.not_export],
    ["real data declared", withHeader(valid, { dataClassification: "real" }), "not_export", SAVED_CASES_MESSAGE.not_export],
  ])("%s", (_label, text, code, message) => {
    const result = parseSavedCases(text);
    expect(result).toEqual({ ok: false, code, message });
  });

  it("refuses a file over 1 MB before anything is read, and never echoes content in a message", () => {
    expect(checkSavedFileSize(MAX_SAVED_FILE_BYTES)).toBeNull();
    expect(checkSavedFileSize(MAX_SAVED_FILE_BYTES + 1)).toMatchObject({ ok: false, code: "too_large" });
    const secret = "SECRET-CONTENT-7";
    for (const text of [`{"x": "${secret}"`, JSON.stringify({ header: secret }), withHeader(exportText("full"), { contractVersion: secret })]) {
      const result = parseSavedCases(text);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message).not.toContain(secret);
    }
  });
});
