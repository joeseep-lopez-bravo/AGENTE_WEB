import { describe, expect, it } from "vitest";
import * as entryPoint from "../src/index.js";

// The package entry point is what a sibling package (the local server) depends on.
// Renaming or dropping one of these exports is a breaking change for it.
describe("package entry point", () => {
  it("exports the review use case, the configuration loader and the ICA client", () => {
    expect(entryPoint.reviewStory).toBeTypeOf("function");
    expect(entryPoint.loadConfig).toBeTypeOf("function");
    expect(entryPoint.ConfigError).toBeTypeOf("function");
    expect(entryPoint.IcaClient).toBeTypeOf("function");
    expect(entryPoint.IcaError).toBeTypeOf("function");
  });

  it("exports the contract: version, schemas and error codes", () => {
    expect(entryPoint.CONTRACT_VERSION).toBe("0.5.0");
    expect(entryPoint.ReviewRequestSchema.safeParse).toBeTypeOf("function");
    expect(entryPoint.ReviewResponseSchema.safeParse).toBeTypeOf("function");
    expect(entryPoint.ERROR_CODES).toContain("input_invalid");
  });

  it("exports the chain operations, their schemas and the closure helper", () => {
    expect(entryPoint.improveStory).toBeTypeOf("function");
    expect(entryPoint.verifyImprovement).toBeTypeOf("function");
    expect(entryPoint.computeClosure).toBeTypeOf("function");
    for (const schema of [
      entryPoint.ImproveRequestSchema,
      entryPoint.ImproveResponseSchema,
      entryPoint.VerifyRequestSchema,
      entryPoint.VerifyResponseSchema,
      entryPoint.CasesInputSchema,
    ]) {
      expect(schema.safeParse).toBeTypeOf("function");
    }
  });

  it("exports the adaptive execution: the decision operation, the observation builder, the runner, the spec export and their schemas", () => {
    for (const operation of [
      entryPoint.decideNextAction,
      entryPoint.buildObservation,
      entryPoint.exploreSite,
      entryPoint.runCases,
      entryPoint.exportPlaywrightSpec,
      entryPoint.describeStep,
      entryPoint.replayableSteps,
      entryPoint.targetMatcher,
    ]) {
      expect(operation).toBeTypeOf("function");
    }
    for (const schema of [
      entryPoint.ExecutionStepSchema,
      entryPoint.DecisionSchema,
      entryPoint.DecideNextActionRequestSchema,
      entryPoint.DecideNextActionResponseSchema,
      entryPoint.RunResultSchema,
      entryPoint.RunEventSchema,
    ]) {
      expect(schema.safeParse).toBeTypeOf("function");
    }
    // The plan-first operations were replaced by the loop (v0.5.0).
    expect(entryPoint).not.toHaveProperty("planExecution");
    expect(entryPoint).not.toHaveProperty("healStep");
    expect(entryPoint).not.toHaveProperty("evaluateExecutionGate");
  });

  it("does not expose the authorization gate internals or the CLI", () => {
    expect(entryPoint).not.toHaveProperty("evaluateGate");
    expect(entryPoint).not.toHaveProperty("main");
  });

  it("loadConfig fails with a ConfigError that never echoes the environment", () => {
    const error = (() => {
      try {
        entryPoint.loadConfig({ ICA_BASE_URL: "http://insecure.example.test/v1", ICA_API_KEY: "sk-secret-value-123" });
      } catch (thrown) {
        return thrown;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(entryPoint.ConfigError);
    expect(String((error as Error).message)).not.toContain("sk-secret-value-123");
  });
});
