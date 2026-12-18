import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ReviewRequestSchema } from "../src/contract/index.js";
import { GoldenKeySchema, ThresholdsSchema } from "../src/evaluation/index.js";
import { evaluateGate } from "../src/gate/index.js";

const read = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));
const keyFiles = readdirSync("golden").filter((file) => file.endsWith(".key.json"));

describe("golden set integrity", () => {
  it("has a key for every example and an example for every key", () => {
    const examples = readdirSync("examples").map((file) => file.replace(/\.json$/, "")).sort();
    const keyed = keyFiles.map((file) => file.replace(/\.key\.json$/, "")).sort();
    expect(keyed).toEqual(examples);
  });

  it("has valid thresholds", () => {
    expect(ThresholdsSchema.safeParse(read("golden/thresholds.json")).success).toBe(true);
  });

  describe.each(keyFiles)("%s", (file) => {
    const key = GoldenKeySchema.parse(read(path.join("golden", file)));
    const examplePath = path.join("examples", `${key.example}.json`);

    it("names an existing example and matches its file name", () => {
      expect(file).toBe(`${key.example}.key.json`);
      expect(existsSync(examplePath)).toBe(true);
    });

    it("only references criteria that exist in the example", () => {
      const request = ReviewRequestSchema.parse(read(examplePath));
      const ids = new Set(request.acceptanceCriteria.map((criterion) => criterion.id));
      const referenced = [
        ...key.plantedDefects.flatMap((defect) => defect.refs),
        ...key.mustCoverCriteria.map((id) => ({ kind: "acceptance_criterion", id })),
        ...key.expectedGaps.map((id) => ({ kind: "acceptance_criterion", id })),
      ];
      for (const item of referenced) {
        if (item.kind === "acceptance_criterion") expect(ids.has(item.id as string)).toBe(true);
      }
    });

    if (key.expectedStatus === "blocked") {
      it("is refused by the gate for the stated reason", () => {
        const request = ReviewRequestSchema.parse(read(examplePath));
        const result = evaluateGate(request, "gpt-6.1-terra", { authorizedModels: [] });
        expect(result.allowed).toBe(false);
        if (!result.allowed) expect(result.response.reason).toBe(key.expectedBlockedReason);
      });
    }
  });
});
