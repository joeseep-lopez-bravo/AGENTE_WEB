import { describe, expect, it } from "vitest";
import {
  ActionStepSchema,
  CheckStepSchema,
  DecideNextActionRequestSchema,
  DecideNextActionResponseSchema,
  DecisionSchema,
  ExecutionStepSchema,
  MAX_ACTIONS_PER_CASE,
  MAX_SNAPSHOT_CHARS,
  describeStep,
  replayableSteps,
  resolveStepUrl,
  targetMatcher,
  urlMatches,
} from "../src/contract/index.js";
import { loginSteps, makeCase } from "./execution-fixtures.js";

const click = { action: "click", advances: 1, target: { role: "button", name: "Login" } };
const check = { action: "expect_visible", advances: 1, target: { text: "Products" } };

describe("step schema (X-02, X-05, X-29, X-49)", () => {
  it.each([
    ["goto a path", { action: "goto", advances: 1, url: "/cart" }],
    ["goto a URL", { action: "goto", advances: 1, url: "https://app.example.test/cart" }],
    ["click", click],
    ["an obstacle click", { action: "click", advances: "obstacle", target: { role: "button", name: "Dismiss" } }],
    ["an obstacle key press", { action: "press", advances: "obstacle", key: "Escape" }],
    ["fill with a literal", { action: "fill", advances: 2, target: { label: "Name" }, value: "Ana" }],
    ["fill with a placeholder", { action: "fill", advances: 2, target: { label: "Name" }, value: "{{name}}" }],
    ["fill with an empty literal", { action: "fill", advances: 2, target: { label: "Name" }, value: "" }],
    ["select", { action: "select", advances: 2, target: { role: "combobox", name: "Sort" }, value: "Price" }],
    ["press", { action: "press", advances: 3, key: "Control+A" }],
    ["expect_visible", check],
    ["expect_text", { action: "expect_text", advances: 3, target: { label: "Total" }, text: "10" }],
    ["expect_url", { action: "expect_url", advances: 3, url: "/done" }],
  ])("accepts %s", (_name, step) => {
    expect(ExecutionStepSchema.safeParse(step).success).toBe(true);
  });

  it.each([
    ["an unknown action", { action: "run_script", advances: 1, code: "alert(1)" }],
    ["an upload action", { action: "upload", advances: 1, target: { label: "File" }, file: "/etc/passwd" }],
    ["a download action", { action: "download", advances: 1, target: { text: "Export" } }],
    ["a CSS target", { action: "click", advances: 1, target: { css: "#login > button" } }],
    ["an XPath field next to a valid target", { ...click, xpath: "//button" }],
    ["a target mixing shapes", { action: "click", advances: 1, target: { role: "button", name: "A", label: "B" } }],
    ["a role that is not in the closed set", { action: "click", advances: 1, target: { role: "div", name: "A" } }],
    ["a javascript: URL", { action: "goto", advances: 1, url: "javascript:alert(1)" }],
    ["a file: URL", { action: "goto", advances: 1, url: "file:///etc/passwd" }],
    ["a protocol-relative URL", { action: "goto", advances: 1, url: "//evil.example/x" }],
    ["a backslash path", { action: "goto", advances: 1, url: "/\\evil.example" }],
    ["a placeholder mixed with text", { action: "fill", advances: 1, target: { label: "A" }, value: "x {{user}}" }],
    ["a step without advances", { action: "click", target: { text: "A" } }],
    ["the old caseStep field", { action: "click", caseStep: 1, target: { text: "A" } }],
    ["an advances of zero", { ...click, advances: 0 }],
    ["an advances that is free text", { ...click, advances: "banner" }],
    ["a check that is an obstacle", { action: "expect_visible", advances: "obstacle", target: { text: "A" } }],
    ["a control character in a name", { action: "click", advances: 1, target: { text: "a\nb" } }],
    ["a key that is free text", { action: "press", advances: 1, key: "Enter; rm -rf" }],
    ["an index below zero", { action: "click", advances: 1, target: { text: "A", index: -1 } }],
    ["an index above 20", { action: "click", advances: 1, target: { text: "A", index: 21 } }],
    ["a fractional index", { action: "click", advances: 1, target: { text: "A", index: 1.5 } }],
  ])("rejects %s", (_name, step) => {
    expect(ExecutionStepSchema.safeParse(step).success).toBe(false);
  });

  it("accepts an optional index from 0 to 20 in every target shape", () => {
    for (const target of [{ role: "link", name: "A", index: 20 }, { label: "A", index: 0 }, { text: "A", index: 3 }]) {
      expect(ExecutionStepSchema.safeParse({ action: "click", advances: 1, target }).success).toBe(true);
    }
  });

  it("splits actions from checks: an action is never a check and a check is never an action", () => {
    expect(ActionStepSchema.safeParse(click).success).toBe(true);
    expect(ActionStepSchema.safeParse(check).success).toBe(false);
    expect(CheckStepSchema.safeParse(check).success).toBe(true);
    expect(CheckStepSchema.safeParse(click).success).toBe(false);
  });
});

describe("decision schema (X-40)", () => {
  const reason = "Escribo la búsqueda para llegar al producto.";

  it("accepts act, ready_to_check and cannot_continue", () => {
    expect(DecisionSchema.safeParse({ kind: "act", reason, step: click }).success).toBe(true);
    expect(DecisionSchema.safeParse({ kind: "ready_to_check", reason, checks: [check] }).success).toBe(true);
    expect(DecisionSchema.safeParse({ kind: "cannot_continue", reason }).success).toBe(true);
  });

  it("refuses an act that carries a check, a ready_to_check with an action or without checks, and a missing reason", () => {
    expect(DecisionSchema.safeParse({ kind: "act", reason, step: check }).success).toBe(false);
    expect(DecisionSchema.safeParse({ kind: "ready_to_check", reason, checks: [click] }).success).toBe(false);
    expect(DecisionSchema.safeParse({ kind: "ready_to_check", reason, checks: [] }).success).toBe(false);
    expect(DecisionSchema.safeParse({ kind: "act", step: click }).success).toBe(false);
    expect(DecisionSchema.safeParse({ kind: "passed", reason }).success).toBe(false);
  });
});

describe("request schemas", () => {
  const base = {
    testCase: makeCase(),
    observation: { url: "https://a.test/", title: "A", snapshot: "x" },
    remainingActions: MAX_ACTIONS_PER_CASE,
    progress: { done: [], current: null, next: 1, total: 3, obstaclesUsed: 0 },
    dataAuthorization: { classification: "synthetic" },
  };

  it("defaults the history and the placeholders, and refuses unknown fields", () => {
    const parsed = DecideNextActionRequestSchema.parse(base);
    expect(parsed.history).toEqual([]);
    expect(parsed.placeholders).toEqual([]);
    expect(DecideNextActionRequestSchema.safeParse({ ...base, testData: { username: "x" } }).success).toBe(false);
  });

  it("refuses an observation above 7000 characters, a history above 12 entries and duplicated placeholder names", () => {
    const observation = (size: number) => ({ ...base.observation, snapshot: "x".repeat(size) });
    expect(DecideNextActionRequestSchema.safeParse({ ...base, observation: observation(MAX_SNAPSHOT_CHARS) }).success).toBe(true);
    expect(DecideNextActionRequestSchema.safeParse({ ...base, observation: observation(MAX_SNAPSHOT_CHARS + 1) }).success).toBe(false);
    const entry = { action: "Click", reason: "x", outcome: "ok" };
    expect(DecideNextActionRequestSchema.safeParse({ ...base, history: Array.from({ length: 12 }, () => entry) }).success).toBe(true);
    expect(DecideNextActionRequestSchema.safeParse({ ...base, history: Array.from({ length: 13 }, () => entry) }).success).toBe(false);
    expect(DecideNextActionRequestSchema.safeParse({ ...base, placeholders: ["user", "User"] }).success).toBe(false);
    expect(DecideNextActionRequestSchema.safeParse({ ...base, placeholders: ["not valid"] }).success).toBe(false);
    expect(DecideNextActionRequestSchema.safeParse({ ...base, remainingActions: 26 }).success).toBe(false);
  });

  it("carries the progress the runner keeps, and refuses a request without it (X-53)", () => {
    const { progress: _progress, ...withoutProgress } = base;
    expect(DecideNextActionRequestSchema.safeParse(withoutProgress).success).toBe(false);
    expect(DecideNextActionRequestSchema.safeParse({ ...base, progress: { done: [1], current: 2, next: 3, total: 3, obstaclesUsed: 2 } }).success).toBe(true);
    expect(DecideNextActionRequestSchema.safeParse({ ...base, progress: { ...base.progress, obstaclesUsed: 11 } }).success).toBe(false);
    expect(DecideNextActionRequestSchema.safeParse({ ...base, progress: { ...base.progress, surprise: 1 } }).success).toBe(false);
    const entry = { action: "Click", advances: "obstacle", reason: "x", outcome: "ok" };
    expect(DecideNextActionRequestSchema.safeParse({ ...base, history: [entry] }).success).toBe(true);
  });

  it("the response schema carries a decision, a failure or a block, never a verdict", () => {
    const meta = { model: "m", attempts: 1 };
    const envelope = { status: "completed", contractVersion: "0.5.0", reviewStatus: "proposed", meta };
    const reason = "Cierro el aviso.";
    expect(DecideNextActionResponseSchema.safeParse({ ...envelope, decision: { kind: "act", reason, step: click } }).success).toBe(true);
    expect(DecideNextActionResponseSchema.safeParse({ ...envelope, decision: { kind: "passed", reason } }).success).toBe(false);
  });
});

describe("pure helpers", () => {
  it("resolves paths and refuses another origin (X-29)", () => {
    expect(resolveStepUrl("/cart", "https://app.example.test/x")).toEqual({ ok: true, url: "https://app.example.test/cart" });
    expect(resolveStepUrl("https://app.example.test/a", "https://app.example.test/")).toMatchObject({ ok: true });
    expect(resolveStepUrl("https://evil.example/a", "https://app.example.test/")).toMatchObject({ ok: false });
    expect(resolveStepUrl("http://app.example.test/a", "https://app.example.test/")).toMatchObject({ ok: false });
    expect(resolveStepUrl("/a", "ftp://app.example.test/")).toMatchObject({ ok: false });
  });

  it("compares an expected path with the observed URL, ignoring the fragment", () => {
    expect(urlMatches("/inventory.html", "https://app.example.test/inventory.html#top", "https://app.example.test/")).toBe(true);
    expect(urlMatches("/inventory.html", "https://app.example.test/cart.html", "https://app.example.test/")).toBe(false);
    expect(urlMatches("/a?x=1", "https://app.example.test/a?x=2", "https://app.example.test/")).toBe(false);
  });

  it("describes steps keeping placeholders and the index, and reads a cut name as a prefix", () => {
    expect(describeStep(loginSteps[0]!)).toBe('Fill label "Username" with "{{username}}"');
    expect(describeStep({ action: "click", advances: 1, target: { role: "button", name: "Add to cart", index: 2 } })).toBe('Click button "Add to cart" #2');
    expect(targetMatcher({ text: "Exact" })).toEqual({ text: "Exact", exact: true });
    expect(targetMatcher({ role: "link", name: "A very long name…" })).toEqual({ text: "A very long name", exact: false });
  });

  it("keeps in a replay only what worked plus the checks that ran (X-45)", () => {
    const entry = (status: "ok" | "failed" | "refused", step: unknown) => ({ status, step: ExecutionStepSchema.parse(step) });
    const steps = replayableSteps([
      entry("ok", click),
      entry("failed", { action: "click", advances: 1, target: { text: "Nope" } }),
      entry("refused", check),
      entry("ok", check),
      entry("failed", { action: "expect_text", advances: 1, target: { text: "A" }, text: "B" }),
    ]);
    expect(steps.map((step) => step.action)).toEqual(["click", "expect_visible", "expect_text"]);
  });
});
