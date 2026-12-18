import { describe, expect, it } from "vitest";
import {
  BLOCKER_ONLY_FROM_ROUND,
  MAX_QUESTIONS_PER_ROUND,
  ReviewRequestSchema,
  areQuestionsSimilar,
  findRepeatedQuestion,
  questionTokens,
} from "../src/contract/index.js";
import * as entryPoint from "../src/index.js";
import { evaluateGate } from "../src/gate/index.js";

const request = {
  title: "Password reset",
  story: "As a user, I want to reset my password, so that I can sign in again.",
  acceptanceCriteria: [{ id: "AC-1", text: "The reset link expires after a short time." }],
  language: "en",
  dataAuthorization: { classification: "synthetic" },
};

describe("ReviewRequestSchema round and askedQuestions (CH-30, AC-C8)", () => {
  it("still validates a request that has neither field", () => {
    const parsed = ReviewRequestSchema.safeParse(request);
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.round).toBeUndefined();
    expect(parsed.success && parsed.data.askedQuestions).toBeUndefined();
  });

  it("accepts both fields in analysis mode", () => {
    const parsed = ReviewRequestSchema.safeParse({
      ...request,
      mode: "analysis",
      round: 3,
      askedQuestions: ["How long is the link valid?"],
    });
    expect(parsed.success && parsed.data.round).toBe(3);
  });

  it.each([1, 50])("accepts round %s", (round) => {
    expect(ReviewRequestSchema.safeParse({ ...request, round }).success).toBe(true);
  });

  it.each([0, -1, 51, 2.5, "3", null])("rejects round %j", (round) => {
    expect(ReviewRequestSchema.safeParse({ ...request, round }).success).toBe(false);
  });

  it("trims the asked questions and rejects empty ones", () => {
    const parsed = ReviewRequestSchema.safeParse({ ...request, askedQuestions: ["  How long?  "] });
    expect(parsed.success && parsed.data.askedQuestions).toEqual(["How long?"]);
    expect(ReviewRequestSchema.safeParse({ ...request, askedQuestions: [""] }).success).toBe(false);
    expect(ReviewRequestSchema.safeParse({ ...request, askedQuestions: ["   "] }).success).toBe(false);
  });

  it("bounds the asked questions at 100 items of 500 characters", () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => `Question ${index}?`);
    expect(ReviewRequestSchema.safeParse({ ...request, askedQuestions: many(100) }).success).toBe(true);
    expect(ReviewRequestSchema.safeParse({ ...request, askedQuestions: many(101) }).success).toBe(false);
    expect(ReviewRequestSchema.safeParse({ ...request, askedQuestions: ["x".repeat(500)] }).success).toBe(true);
    expect(ReviewRequestSchema.safeParse({ ...request, askedQuestions: ["x".repeat(501)] }).success).toBe(false);
  });

  it.each(["full", undefined] as const)("accepts and ignores the fields in the %s mode", (mode) => {
    const parsed = ReviewRequestSchema.safeParse({
      ...request,
      ...(mode === undefined ? {} : { mode }),
      round: 4,
      askedQuestions: ["How long?"],
    });
    expect(parsed.success).toBe(true);
  });

  it("accepts them in cases mode too", () => {
    const parsed = ReviewRequestSchema.safeParse({
      ...request,
      mode: "cases",
      casesInput: { closed: false },
      round: 2,
      askedQuestions: ["How long?"],
    });
    expect(parsed.success).toBe(true);
  });
});

describe("round constants and entry point", () => {
  it("exposes the limits the web application needs", () => {
    expect(MAX_QUESTIONS_PER_ROUND).toBe(5);
    expect(BLOCKER_ONLY_FROM_ROUND).toBe(3);
    expect(entryPoint.MAX_QUESTIONS_PER_ROUND).toBe(5);
    expect(entryPoint.BLOCKER_ONLY_FROM_ROUND).toBe(3);
    expect(entryPoint.areQuestionsSimilar).toBe(areQuestionsSimilar);
    expect(entryPoint.findRepeatedQuestion).toBe(findRepeatedQuestion);
  });
});

describe("gate and askedQuestions", () => {
  const policy = { authorizedModels: [] as string[] };

  it("blocks an analysis whose asked questions carry a credential, without echoing it", () => {
    const parsed = ReviewRequestSchema.parse({
      ...request,
      mode: "analysis",
      round: 2,
      askedQuestions: ["Is the key password=Sup3rS3cretValue!99 still valid?"],
    });
    const gate = evaluateGate(parsed, "claude-sonnet-5-5", policy);
    expect(gate.allowed).toBe(false);
    expect(JSON.stringify(gate)).not.toContain("Sup3rS3cretValue");
    expect(JSON.stringify(gate)).toContain("askedQuestions");
  });

  it("lets ordinary asked questions through", () => {
    const parsed = ReviewRequestSchema.parse({ ...request, mode: "analysis", round: 2, askedQuestions: ["How long?"] });
    expect(evaluateGate(parsed, "claude-sonnet-5-5", policy).allowed).toBe(true);
  });
});

describe("questionTokens", () => {
  it("lowercases, strips accents and punctuation and drops stopwords", () => {
    expect(questionTokens("¿Cuál es el LÍMITE máximo de intentos?")).toEqual(["cual", "limite", "maximo", "intento"]);
    expect(questionTokens("What is the maximum size of the file?")).toEqual(["what", "maximum", "size", "file"]);
  });

  it("keeps numbers and negations", () => {
    expect(questionTokens("Is the 5 not required?")).toEqual(["5", "not", "required"]);
  });
});

describe("areQuestionsSimilar (CH-34)", () => {
  it.each([
    ["How long is the reset link valid?", "How long is the reset link valid?"],
    ["How long is the reset link valid?", "how long is the RESET link valid"],
    ["How long is the reset link valid?", "For how long is the reset link valid?"],
    ["How many failed attempts lock the account?", "How many failed attempts will lock the user account?"],
    ["How many failed attempts lock the account?", "How many failed attempt lock the accounts?"],
    ["¿Cuántos intentos fallidos bloquean la cuenta?", "Cuantos intentos fallidos bloquean la cuenta"],
    ["¿Cuánto dura la sesión de un usuario inactivo?", "¿Cuánto dura la sesión del usuario inactivo?"],
    ["Which roles can deactivate a user from the admin panel?", "Which roles can deactivate a users from the admin panel?"],
  ])("flags a repeat: %s | %s", (first, second) => {
    expect(areQuestionsSimilar(first, second)).toBe(true);
    expect(areQuestionsSimilar(second, first)).toBe(true);
  });

  it.each([
    ["How long is the reset link valid?", "Can the reset link be used more than once?"],
    ["Is the account locked after repeated failures?", "How long does the lockout last after repeated failures?"],
    ["Is the account locked after 3 failures?", "Is the account locked after 5 failures?"],
    ["Is the reset link sent by email?", "Is the reset link sent by SMS?"],
    ["What is the maximum file size?", "What is the maximum file size for images uploaded by an administrator from the mobile application?"],
    ["How is the account locked?", "When is the account locked?"],
    ["Is the code required?", "Is the code not required?"],
    ["¿Cuántos intentos fallidos bloquean la cuenta?", "¿Cuánto tiempo dura el bloqueo de la cuenta?"],
    ["¿Qué pasa con la sesión al cambiar la contraseña?", "¿Qué pasa con las sesiones abiertas al bloquear la cuenta?"],
    ["How long is the reset link valid?", "What is the validity period of the reset link?"],
    ["¿Qué descuento aplica a un cliente Gold en compras de más de 200.000?", "¿Qué descuento aplica a un cliente Silver en compras de más de 200.000?"],
    ["What discount applies to a Gold member with a coupon on an order under 50.00?", "What discount applies to a Gold member with a coupon on an order under 200.00?"],
    ["Which roles can deactivate a user from the admin panel and the API?", "Which roles can deactivate a user from the admin panel and the SMS gateway?"],
    ["Which roles can deactivate a user from the admin panel?", "Which roles can deactivate a user from the admin panel and the API?"],
  ])("accepts a different question: %s | %s", (first, second) => {
    expect(areQuestionsSimilar(first, second)).toBe(false);
  });

  it("never matches a question made only of stopwords or punctuation", () => {
    expect(areQuestionsSimilar("¿Es el?", "¿Es el?")).toBe(false);
    expect(areQuestionsSimilar("???", "???")).toBe(false);
  });

  it("finds the first repeated question in a list", () => {
    const asked = ["How long is the link valid?", "Is SMS supported?"];
    expect(findRepeatedQuestion("Is SMS supported", asked)).toBe("Is SMS supported?");
    expect(findRepeatedQuestion("Who owns the story?", asked)).toBeUndefined();
    expect(findRepeatedQuestion("Anything?", [])).toBeUndefined();
  });
});
