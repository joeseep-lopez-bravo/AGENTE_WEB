import { describe, expect, it } from "vitest";
import {
  INPUT_LIMITS,
  addCriterion,
  criterionIdAt,
  draftToRequest,
  emptyDraft,
  importRequestJson,
  removeCriterion,
  requestToDraft,
  updateCriterion,
  validateDraft,
  type RequestDraft,
} from "./input";

function validDraft(overrides: Partial<RequestDraft> = {}): RequestDraft {
  return { ...emptyDraft(), title: "Title", story: "Story text.", ...overrides };
}

const fields = (draft: RequestDraft) => validateDraft(draft).map((e) => `${e.field.kind}:${e.code}`);

describe("input validation (W-02)", () => {
  it("requires title and story", () => {
    expect(fields(emptyDraft())).toEqual(["title:required", "story:required"]);
    expect(fields(validDraft({ title: "   ", story: "\n" }))).toEqual(["title:required", "story:required"]);
  });

  it("accepts values exactly at the limits and rejects one character over", () => {
    const at = validDraft({
      title: "t".repeat(INPUT_LIMITS.title),
      story: "s".repeat(INPUT_LIMITS.story),
      context: "c".repeat(INPUT_LIMITS.context),
    });
    expect(validateDraft(at)).toEqual([]);

    const over = validDraft({
      title: "t".repeat(INPUT_LIMITS.title + 1),
      story: "s".repeat(INPUT_LIMITS.story + 1),
      context: "c".repeat(INPUT_LIMITS.context + 1),
    });
    expect(fields(over)).toEqual(["title:too_long", "story:too_long", "context:too_long"]);
  });

  it("validates each criterion against its own limit and flags empty ones", () => {
    let draft = validDraft();
    draft = addCriterion(draft, "a".repeat(INPUT_LIMITS.criterion));
    draft = addCriterion(draft, "b".repeat(INPUT_LIMITS.criterion + 1));
    draft = addCriterion(draft, "  ");
    const errors = validateDraft(draft);
    expect(errors.map((e) => [e.field, e.code])).toEqual([
      [{ kind: "criterion", key: 2 }, "too_long"],
      [{ kind: "criterion", key: 3 }, "required"],
    ]);
    expect(errors[0]?.message).toContain("AC-2");
  });

  it("allows at most 20 criteria", () => {
    let draft = validDraft();
    for (let index = 0; index < INPUT_LIMITS.maxCriteria + 3; index += 1) {
      draft = addCriterion(draft, `Criterion ${index}`);
    }
    expect(draft.criteria).toHaveLength(INPUT_LIMITS.maxCriteria);
    expect(validateDraft(draft)).toEqual([]);

    const tooMany = { ...draft, criteria: [...draft.criteria, { key: 99, text: "extra" }] };
    expect(fields(tooMany)).toContain("criteria:too_many");
  });
});

describe("criteria ids (W-01)", () => {
  it("assigns AC-1, AC-2... by position and renumbers after a removal", () => {
    let draft = validDraft();
    draft = addCriterion(draft, "first");
    draft = addCriterion(draft, "second");
    draft = addCriterion(draft, "third");
    const secondKey = draft.criteria[1]?.key ?? -1;
    draft = removeCriterion(draft, secondKey);
    draft = addCriterion(draft, "fourth");

    const result = draftToRequest(draft);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.request.acceptanceCriteria).toEqual([
        { id: "AC-1", text: "first" },
        { id: "AC-2", text: "third" },
        { id: "AC-3", text: "fourth" },
      ]);
    }
    expect(criterionIdAt(0)).toBe("AC-1");
  });

  it("never reuses a key after a removal, so edits cannot hit the wrong row", () => {
    let draft = addCriterion(validDraft(), "a");
    const removedKey = draft.criteria[0]?.key ?? -1;
    draft = removeCriterion(draft, removedKey);
    draft = addCriterion(draft, "b");
    expect(draft.criteria[0]?.key).not.toBe(removedKey);
    expect(updateCriterion(draft, removedKey, "x").criteria[0]?.text).toBe("b");
  });
});

describe("draftToRequest", () => {
  it("returns the errors and no request when invalid", () => {
    const result = draftToRequest(emptyDraft());
    expect(result.ok).toBe(false);
  });

  it("trims, omits blank context and always declares synthetic data (W-03)", () => {
    const result = draftToRequest(validDraft({ title: "  T  ", story: " S ", context: "  ", language: "en" }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.request).toEqual({
        title: "T",
        story: "S",
        acceptanceCriteria: [],
        language: "en",
        dataAuthorization: { classification: "synthetic" },
      });
    }
  });

  it("keeps a non-blank context", () => {
    const result = draftToRequest(validDraft({ context: " Some context " }));
    expect(result.ok && result.request.context).toBe("Some context");
  });
});

describe("requestToDraft and importRequestJson (W-04, W-05)", () => {
  it("round-trips a request through the draft", () => {
    const draft = addCriterion(addCriterion(validDraft({ context: "ctx", language: "en" }), "one"), "two");
    const first = draftToRequest(draft);
    expect(first.ok).toBe(true);
    if (first.ok) {
      const second = draftToRequest(requestToDraft(first.request));
      expect(second).toEqual(first);
    }
  });

  it("imports a valid synthetic request", () => {
    const text = JSON.stringify({
      title: "T",
      story: "S",
      acceptanceCriteria: [{ id: "AC-7", text: "x" }],
      language: "en",
      dataAuthorization: { classification: "synthetic" },
    });
    const result = importRequestJson(text);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.draft.criteria.map((c) => c.text)).toEqual(["x"]);
    }
  });

  it("rejects invalid JSON, wrong shape and non-synthetic data", () => {
    expect(importRequestJson("{not json").ok).toBe(false);
    expect(importRequestJson(JSON.stringify({ title: "T" })).ok).toBe(false);
    const authorized = importRequestJson(
      JSON.stringify({
        title: "T",
        story: "S",
        dataAuthorization: { classification: "authorized", authorizationRef: "REF-1" },
      }),
    );
    expect(authorized.ok).toBe(false);
  });
});
