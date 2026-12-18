import { describe, expect, it } from "vitest";
import { makeRequest } from "../../../test/builders";
import { requestToDraft } from "./input";
import {
  UNVALIDATED_MODEL_HINT,
  hasModelChoice,
  improveRequestWithModel,
  modelDisplayName,
  modelOptionLabel,
  modelToSend,
  reviewRequestWithModel,
  verifyRequestWithModel,
  type ModelCatalog,
} from "./models";
import { buildImproveRequest, buildVerifyRequest } from "./chain";
import { makeAnalysis, makeImproved } from "../../../test/builders";
import { applyReviewAction, createReviewState } from "./reviewState";

const CATALOG: ModelCatalog = {
  default: "model-a",
  models: [
    { id: "model-a", label: "Model A", validated: true },
    { id: "model-b", label: "Model B", validated: true },
    { id: "model-c", label: "Model C", validated: false },
  ],
};

describe("model catalog helpers (M-06)", () => {
  it("offers a choice only with two or more models", () => {
    expect(hasModelChoice(null)).toBe(false);
    expect(hasModelChoice({ default: "model-a", models: [CATALOG.models[0]!] })).toBe(false);
    expect(hasModelChoice(CATALOG)).toBe(true);
  });

  it("labels the default and the models that were not evaluated, in Spanish", () => {
    expect(modelOptionLabel(CATALOG, CATALOG.models[0]!)).toBe("Model A (predeterminado)");
    expect(modelOptionLabel(CATALOG, CATALOG.models[1]!)).toBe("Model B");
    expect(modelOptionLabel(CATALOG, CATALOG.models[2]!)).toBe("Model C (sin validar)");
    expect(UNVALIDATED_MODEL_HINT).toBe(
      "Este modelo no se evaluó con el conjunto de calidad del proyecto: revise sus resultados con más cuidado.",
    );
  });

  it("shows the label of a listed model and the bare id of any other (M-08)", () => {
    expect(modelDisplayName(CATALOG, "model-b")).toBe("Model B");
    expect(modelDisplayName(CATALOG, "unlisted-model")).toBe("unlisted-model");
    expect(modelDisplayName(null, "model-b")).toBe("model-b");
  });
});

describe("model to send (M-07)", () => {
  it("sends nothing without a choice, without a catalog or when the choice is the default", () => {
    expect(modelToSend(CATALOG, null)).toBeUndefined();
    expect(modelToSend(null, "model-b")).toBeUndefined();
    expect(modelToSend(CATALOG, "model-a")).toBeUndefined();
  });

  it("sends the chosen model when it differs from the default", () => {
    expect(modelToSend(CATALOG, "model-b")).toBe("model-b");
  });
});

describe("requests with the model (M-03, M-07)", () => {
  const request = makeRequest();

  it("leaves the request untouched, with no key at all, when there is no model", () => {
    const sent = reviewRequestWithModel(request, undefined);
    expect(sent).toBe(request);
    expect("model" in sent).toBe(false);
  });

  it("adds the model to a review request without changing the draft or the original", () => {
    const sent = reviewRequestWithModel(request, "model-b");
    expect(sent).toEqual({ ...request, model: "model-b" });
    expect(request.model).toBeUndefined();
    expect(requestToDraft(sent).title).toBe(request.title);
  });

  it("carries the model in original.model for improve and verify", () => {
    const analysis = makeAnalysis();
    const review = applyReviewAction(createReviewState(analysis), analysis, {
      type: "set_answer",
      id: "Q-001",
      answer: "No minimum.",
    });
    const improve = buildImproveRequest(request, analysis, review);
    const verify = buildVerifyRequest(request, analysis, review, makeImproved());
    if (!improve.ok || !verify.ok) throw new Error("expected valid requests");

    expect(improveRequestWithModel(improve.request, undefined)).toBe(improve.request);
    expect(improveRequestWithModel(improve.request, "model-b").original.model).toBe("model-b");
    expect(verifyRequestWithModel(verify.request, undefined)).toBe(verify.request);
    expect(verifyRequestWithModel(verify.request, "model-b").original.model).toBe("model-b");
    expect(improve.request.original.model).toBeUndefined();
  });
});
