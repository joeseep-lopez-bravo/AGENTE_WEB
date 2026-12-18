import { describe, expect, it, vi } from "vitest";
import type { ModelCatalog } from "../domain/models";
import { createModelChoice } from "./modelChoice";

const CATALOG: ModelCatalog = {
  default: "model-a",
  models: [
    { id: "model-a", label: "Model A", validated: true },
    { id: "model-b", label: "Model B", validated: false },
  ],
};

describe("model choice store (M-07)", () => {
  it("starts with no catalog and nothing to send", () => {
    const choice = createModelChoice();
    expect(choice.getState()).toEqual({ catalog: null, selected: null });
    expect(choice.modelToSend()).toBeUndefined();
  });

  it("ignores a choice while there is no catalog and any id the catalog does not list", () => {
    const choice = createModelChoice();
    choice.select("model-b");
    expect(choice.getState().selected).toBeNull();
    choice.setCatalog(CATALOG);
    choice.select("model-z");
    expect(choice.getState().selected).toBeNull();
    expect(choice.modelToSend()).toBeUndefined();
  });

  it("sends the chosen model, and nothing again once the default is chosen back", () => {
    const choice = createModelChoice();
    choice.setCatalog(CATALOG);
    choice.select("model-b");
    expect(choice.modelToSend()).toBe("model-b");
    choice.select("model-a");
    expect(choice.getState().selected).toBeNull();
    expect(choice.modelToSend()).toBeUndefined();
  });

  it("notifies subscribers on a real change only", () => {
    const choice = createModelChoice();
    const listener = vi.fn();
    const unsubscribe = choice.subscribe(listener);
    choice.setCatalog(CATALOG);
    choice.select("model-b");
    choice.select("model-b");
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    choice.select("model-a");
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("drops a choice the new catalog no longer lists", () => {
    const choice = createModelChoice();
    choice.setCatalog(CATALOG);
    choice.select("model-b");
    choice.setCatalog({ default: "model-a", models: [CATALOG.models[0]!] });
    expect(choice.getState().selected).toBeNull();
  });
});
