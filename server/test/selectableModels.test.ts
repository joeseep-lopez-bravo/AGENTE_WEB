import { describe, expect, it } from "vitest";
import {
  MAX_SELECTABLE_MODELS,
  ServerConfigError,
  loadSelectableModels,
  restrictedModelsWarning,
} from "../src/appConfig.js";

const DEFAULT_MODEL = "gpt-6.1-terra";

const failureOf = (env: Record<string, string | undefined>, defaultModel = DEFAULT_MODEL): unknown => {
  try {
    loadSelectableModels(env, defaultModel);
  } catch (thrown) {
    return thrown;
  }
  return undefined;
};

describe("loadSelectableModels (M-01)", () => {
  it("offers the default and the other evaluated model when the variable is absent", () => {
    expect(loadSelectableModels({}, "gpt-6.1-terra")).toEqual({
      models: ["gpt-6.1-terra", "claude-sonnet-5-5"],
      dropped: [],
    });
  });

  it("does not repeat the evaluated model when it is already the default", () => {
    expect(loadSelectableModels({}, "claude-sonnet-5-5").models).toEqual(["claude-sonnet-5-5", "gpt-6.1-terra"]);
  });

  it("offers the default first and the evaluated model after it when the default is another model", () => {
    expect(loadSelectableModels({}, "custom-model").models).toEqual(["custom-model", "gpt-6.1-terra", "claude-sonnet-5-5"]);
  });

  it("treats an empty variable as absent", () => {
    expect(loadSelectableModels({ QA_AGENT_SELECTABLE_MODELS: "  " }, DEFAULT_MODEL).models).toEqual([
      "gpt-6.1-terra",
      "claude-sonnet-5-5",
    ]);
  });

  it("uses the listed models when the variable is present, with the default always first", () => {
    const { models } = loadSelectableModels({ QA_AGENT_SELECTABLE_MODELS: "model-a,model-b" }, DEFAULT_MODEL);
    expect(models).toEqual(["gpt-6.1-terra", "model-a", "model-b"]);
  });

  it("does not add the other evaluated model when the variable is present and does not list it", () => {
    const { models } = loadSelectableModels({ QA_AGENT_SELECTABLE_MODELS: "model-a" }, DEFAULT_MODEL);
    expect(models).not.toContain("claude-sonnet-5-5");
  });

  it("moves the default to the front when the list has it elsewhere", () => {
    const { models } = loadSelectableModels(
      { QA_AGENT_SELECTABLE_MODELS: "model-a, gpt-6.1-terra ,model-b" },
      DEFAULT_MODEL,
    );
    expect(models).toEqual(["gpt-6.1-terra", "model-a", "model-b"]);
  });

  it("trims, ignores empty entries and removes duplicates keeping the first position", () => {
    const { models } = loadSelectableModels(
      { QA_AGENT_SELECTABLE_MODELS: " model-b , ,model-a,model-b,,model-a " },
      DEFAULT_MODEL,
    );
    expect(models).toEqual(["gpt-6.1-terra", "model-b", "model-a"]);
  });

  it("accepts the ids ICA uses, with dots, colons and slashes", () => {
    const { models } = loadSelectableModels({ QA_AGENT_SELECTABLE_MODELS: "vendor/model:1.5_x" }, DEFAULT_MODEL);
    expect(models).toContain("vendor/model:1.5_x");
  });

  it("drops restricted ids and names them in dropped, regardless of case (AC-M3)", () => {
    const result = loadSelectableModels(
      { QA_AGENT_SELECTABLE_MODELS: "model-a,rits/zai-org/glm-5-3,RITS/other" },
      DEFAULT_MODEL,
    );
    expect(result.models).toEqual(["gpt-6.1-terra", "model-a"]);
    expect(result.dropped).toEqual(["rits/zai-org/glm-5-3", "RITS/other"]);
  });

  it("writes a warning that names the dropped ids", () => {
    const warning = restrictedModelsWarning(["rits/zai-org/glm-5-3", "RITS/other"]);
    expect(warning).toContain("QA_AGENT_SELECTABLE_MODELS");
    expect(warning).toContain("rits/zai-org/glm-5-3");
    expect(warning).toContain("RITS/other");
  });

  it(`accepts exactly ${MAX_SELECTABLE_MODELS} distinct ids and counts them after removing duplicates`, () => {
    const ids = Array.from({ length: MAX_SELECTABLE_MODELS }, (_, index) => `model-${index}`);
    expect(loadSelectableModels({ QA_AGENT_SELECTABLE_MODELS: ids.join(",") }, DEFAULT_MODEL).models).toHaveLength(
      MAX_SELECTABLE_MODELS + 1,
    );
    const withDuplicates = [...ids, ...ids].join(",");
    expect(() => loadSelectableModels({ QA_AGENT_SELECTABLE_MODELS: withDuplicates }, DEFAULT_MODEL)).not.toThrow();
  });

  it("refuses more than the maximum with a ServerConfigError that names the variable", () => {
    const ids = Array.from({ length: MAX_SELECTABLE_MODELS + 1 }, (_, index) => `model-${index}`);
    const error = failureOf({ QA_AGENT_SELECTABLE_MODELS: ids.join(",") });
    expect(error).toBeInstanceOf(ServerConfigError);
    expect((error as Error).message).toContain("QA_AGENT_SELECTABLE_MODELS");
    expect((error as Error).message).toContain(String(MAX_SELECTABLE_MODELS));
  });

  it.each(["good,bad id", "good,<script>", 'good,"quoted"', "good,gpt;rm", `good,${"m".repeat(101)}`, "good,mödel"])(
    "refuses the invalid id in %j with a ServerConfigError that does not echo the value",
    (value) => {
      const error = failureOf({ QA_AGENT_SELECTABLE_MODELS: value });
      expect(error).toBeInstanceOf(ServerConfigError);
      expect((error as Error).message).toContain("QA_AGENT_SELECTABLE_MODELS");
      expect((error as Error).message).not.toContain("script");
      expect((error as Error).message).not.toContain("quoted");
      expect((error as Error).message).not.toContain("mödel");
    },
  );
});
