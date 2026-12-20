import { describe, expect, it } from "vitest";
import {
  DEFAULT_RUN_LIMITS,
  RUN_FORM_MESSAGE,
  RunConfigSchema,
  RunSnapshotSchema,
  StartRunAcceptedSchema,
  casesLimitMessage,
  describeAdvances,
  describeCaseProgress,
  describeRunFinished,
  describeStepImage,
  describeStepKind,
  describeStepLine,
  GIVE_UP_NOTE,
  hasExecuted,
  hasUsefulObservation,
  hostNotAllowedMessage,
  hostRuleOf,
  isDriftReason,
  isGiveUpNote,
  totalsOf,
  tokenUsageOf,
  validateRunForm,
  type HostRule,
  type RunFormValues,
  type TestDataRow,
} from "./execution";
import { RUN_CONFIG, RUN_CONFIG_OPEN, RUN_ID, makeCaseProgress, makeFinishedSnapshot, makeRunSnapshot, makeStepProgress } from "../../../test/runService";

const row = (key: string, name: string, value: string): TestDataRow => ({ key, name, value });
const ids = (count: number) => Array.from({ length: count }, (_, index) => `TC-${String(index + 1).padStart(3, "0")}`);

const form = (overrides: Partial<RunFormValues> = {}): RunFormValues => ({
  url: "https://www.saucedemo.com/",
  selectedCaseIds: ["TC-001"],
  rows: [],
  headed: true,
  ...overrides,
});

const LIST: HostRule = hostRuleOf(RUN_CONFIG);
const OPEN: HostRule = hostRuleOf(RUN_CONFIG_OPEN);
const HOSTS = RUN_CONFIG.allowedHosts;
const check = (values: RunFormValues, rule: HostRule | null = LIST) => validateRunForm(values, DEFAULT_RUN_LIMITS, rule);

describe("validateRunForm (X-21)", () => {
  it("accepts a valid form and trims the address", () => {
    expect(check(form({ url: "  https://www.saucedemo.com/  " }))).toEqual({ ok: true, baseUrl: "https://www.saucedemo.com/", testData: [] });
  });

  it.each([
    ["an empty address", "", RUN_FORM_MESSAGE.urlRequired],
    ["text that is not an address", "saucedemo", RUN_FORM_MESSAGE.urlInvalid],
    ["another scheme", "ftp://www.saucedemo.com/", RUN_FORM_MESSAGE.urlInvalid],
    ["a site that is not allowed (list mode)", "https://evil.example/", hostNotAllowedMessage(HOSTS)],
  ])("refuses %s", (_name, url, message) => {
    const result = check(form({ url }));
    expect(result).toMatchObject({ ok: false, errors: { url: message } });
  });

  it("lets the server decide the site while its config is unknown", () => {
    expect(check(form({ url: "https://anything.example/" }), null).ok).toBe(true);
  });

  it("open mode accepts any https site and asks for https, with no credentials; the server decides the rest", () => {
    for (const url of ["https://www.amazon.com/", "https://example.com:8443/x", "https://192.168.1.5/"]) {
      expect(check(form({ url }), OPEN).ok, url).toBe(true);
    }
    expect(check(form({ url: "http://www.amazon.com/" }), OPEN)).toMatchObject({ ok: false, errors: { url: RUN_FORM_MESSAGE.httpsRequired } });
    expect(check(form({ url: "https://user:pw@www.amazon.com/" }), OPEN)).toMatchObject({ ok: false, errors: { url: RUN_FORM_MESSAGE.credentialsInUrl } });
    expect(check(form({ url: "amazon" }), OPEN)).toMatchObject({ ok: false, errors: { url: RUN_FORM_MESSAGE.urlInvalid } });
  });

  it("open mode accepts http only for a local host the operator listed", () => {
    const withLocal: HostRule = { openMode: true, allowedHosts: ["localhost:3000"] };
    expect(check(form({ url: "http://localhost:3000/app" }), withLocal).ok).toBe(true);
    expect(check(form({ url: "http://localhost:4000/app" }), withLocal).ok).toBe(false);
    expect(check(form({ url: "http://localhost:3000/app" }), OPEN).ok).toBe(false);
  });

  it("an older server that sends no openMode is a list; with no hosts it is open", () => {
    expect(hostRuleOf({ ...RUN_CONFIG, openMode: undefined })).toEqual({ openMode: false, allowedHosts: HOSTS });
    expect(hostRuleOf({ ...RUN_CONFIG, openMode: undefined, allowedHosts: [] })).toEqual({ openMode: true, allowedHosts: [] });
    expect(RunConfigSchema.safeParse({ ...RUN_CONFIG_OPEN }).success).toBe(true);
  });

  it("needs at least one case and at most 20", () => {
    expect(check(form({ selectedCaseIds: [] }))).toMatchObject({ ok: false, errors: { cases: RUN_FORM_MESSAGE.noCases } });
    expect(check(form({ selectedCaseIds: ids(20) })).ok).toBe(true);
    expect(check(form({ selectedCaseIds: ids(21) }))).toMatchObject({ ok: false, errors: { cases: casesLimitMessage(21, 20) } });
  });

  it("checks the name, the value and duplicates of every test data row", () => {
    const result = check(
      form({
        rows: [
          row("a", "Usuario", "x"),
          row("b", "9dato", "x"),
          row("c", "usuario_ok", ""),
          row("d", "usuario_ok", "v".repeat(201)),
          row("e", "", "algo"),
        ],
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.rows).toEqual({
      a: { name: RUN_FORM_MESSAGE.namePattern },
      b: { name: RUN_FORM_MESSAGE.namePattern },
      c: { value: RUN_FORM_MESSAGE.valueRequired },
      d: { name: RUN_FORM_MESSAGE.nameDuplicated, value: RUN_FORM_MESSAGE.valueTooLong },
      e: { name: RUN_FORM_MESSAGE.nameRequired },
    });
  });

  it("drops a row with nothing typed and returns the others as test data", () => {
    const result = check(form({ rows: [row("a", "", ""), row("b", "usuario", "standard_user"), row("c", "clave_1", "secreto")] }));
    expect(result).toEqual({
      ok: true,
      baseUrl: "https://www.saucedemo.com/",
      testData: [
        { name: "usuario", value: "standard_user" },
        { name: "clave_1", value: "secreto" },
      ],
    });
  });

  it("allows 30 test data rows and refuses 31 (X-96)", () => {
    const rows = (count: number) => Array.from({ length: count }, (_, index) => row(`k${index}`, `dato${index}`, "v"));
    expect(check(form({ rows: rows(30) })).ok).toBe(true);
    expect(check(form({ rows: rows(31) })).ok).toBe(false);
  });
});

describe("what the server sends is untrusted", () => {
  it("accepts a well-formed snapshot, a finished one and a config", () => {
    expect(RunSnapshotSchema.safeParse(makeRunSnapshot()).success).toBe(true);
    expect(RunSnapshotSchema.safeParse(makeFinishedSnapshot()).success).toBe(true);
    expect(RunConfigSchema.safeParse(RUN_CONFIG).success).toBe(true);
    expect(StartRunAcceptedSchema.safeParse({ runId: RUN_ID, status: "running" }).success).toBe(true);
  });

  it.each([
    ["an id that is not 128 bits of hex", { runId: "../../etc" }],
    ["a status it does not know", { status: "paused" }],
    ["a field it does not know", { extra: "<img src=x onerror=alert(1)>" }],
    ["a negative duration", { durationMs: -1 }],
    ["a step status it does not know", { progress: { totalCases: 1, exploration: "ok", pagesExplored: 0, cases: [makeCaseProgress("TC-001", "running", { steps: [makeStepProgress(1, "weird" as never)] })] } }],
    ["a step of the old shape (no reason, a repaired status)", { progress: { totalCases: 1, exploration: "ok", pagesExplored: 0, cases: [makeCaseProgress("TC-001", "running", { steps: [{ index: 1, caseStep: 1, description: "x", status: "repaired" } as never] })] } }],
    ["a step with an unknown advances", { progress: { totalCases: 1, exploration: "ok", pagesExplored: 0, cases: [makeCaseProgress("TC-001", "running", { steps: [makeStepProgress(1, "ok", { advances: "later" as never })] })] } }],
    ["a case without its progress", { progress: { totalCases: 1, exploration: "ok", pagesExplored: 0, cases: [{ caseId: "TC-001", title: "x", status: "running", steps: [] } as never] } }],
    ["a result that breaks the agent's contract", { result: { status: "completed" } as never }],
  ])("refuses a snapshot with %s", (_name, change) => {
    expect(RunSnapshotSchema.safeParse({ ...makeRunSnapshot(), ...change }).success).toBe(false);
  });

  it("refuses a config whose hosts are not a list and a start answer with another status, and one with the old limits", () => {
    expect(RunConfigSchema.safeParse({ ...RUN_CONFIG, allowedHosts: "all" }).success).toBe(false);
    expect(RunConfigSchema.safeParse({ ...RUN_CONFIG, openMode: "yes" }).success).toBe(false);
    expect(RunConfigSchema.safeParse({ ...RUN_CONFIG, limits: { ...RUN_CONFIG.limits, maxStepsPerCase: 30 } }).success).toBe(false);
    expect(StartRunAcceptedSchema.safeParse({ runId: RUN_ID, status: "completed" }).success).toBe(false);
  });
});

describe("what each step and each case says about the case (X-49 to X-51)", () => {
  it("writes the text alternative of a step's image with the case step and the result (X-57)", () => {
    expect(describeStepImage({ advances: 2, description: 'Click link "Producto"', status: "ok" })).toBe('Paso 2 del caso: Click link "Producto", resultado hecho');
    expect(describeStepImage({ advances: "obstacle", description: 'Click button "Descartar"', status: "failed" })).toBe('Quitando un aviso: Click button "Descartar", resultado falló');
    expect(hasExecuted({ status: "ok" })).toBe(true);
    expect(hasExecuted({ status: "failed" })).toBe(true);
    expect(hasExecuted({ status: "refused" })).toBe(false);
    expect(hasExecuted({ status: "running" })).toBe(false);
  });

  it("labels a step with the case step it serves, or says it only clears a notice", () => {
    expect(describeAdvances(2)).toBe("Paso 2 del caso");
    expect(describeAdvances("obstacle")).toBe("Quitando un aviso");
  });

  it("shows the progress: the step reached while it runs or is blocked, and every step once its checks ran", () => {
    expect(describeCaseProgress({ status: "pending", reached: 0, totalSteps: 4 })).toBeNull();
    expect(describeCaseProgress({ status: "running", reached: 0, totalSteps: 4 })).toBe("Avance: 0 de 4 pasos");
    expect(describeCaseProgress({ status: "running", reached: 2, totalSteps: 4 })).toBe("Avance: 2 de 4 pasos");
    expect(describeCaseProgress({ status: "blocked", reached: 1, totalSteps: 4 })).toBe("Avance: 1 de 4 pasos");
    expect(describeCaseProgress({ status: "passed", reached: 3, totalSteps: 4 })).toBe("Avance: 4 de 4 pasos");
    expect(describeCaseProgress({ status: "failed", reached: 3, totalSteps: 1 })).toBe("Avance: 1 de 1 paso");
    expect(describeCaseProgress({ status: "running", reached: 9, totalSteps: 4 })).toBe("Avance: 4 de 4 pasos");
    expect(describeCaseProgress({ status: "running", reached: 0, totalSteps: 0 })).toBeNull();
  });

  it("recognises the reason of a case stopped for not getting anywhere", () => {
    expect(isDriftReason("El agente no avanza hacia el caso: 8 acciones sin llegar a un paso nuevo (va por el paso 1 de 3).")).toBe(true);
    expect(isDriftReason("The token budget ended")).toBe(false);
    expect(isDriftReason(undefined)).toBe(false);
  });
});

describe("run summaries", () => {
  it("counts from the result when there is one and from the progress while it runs", () => {
    expect(totalsOf(makeFinishedSnapshot())).toEqual({ passed: 1, failed: 0, blocked: 0 });
    const running = makeRunSnapshot({
      progress: {
        totalCases: 3,
        exploration: "ok",
        pagesExplored: 1,
        cases: [makeCaseProgress("TC-001", "passed"), makeCaseProgress("TC-002", "failed"), makeCaseProgress("TC-003", "running", { steps: [makeStepProgress(1, "running")] })],
      },
    });
    expect(totalsOf(running)).toEqual({ passed: 1, failed: 1, blocked: 0 });
  });

  it("shows the tokens used against the budget, only once there is a result, and says when it ran out", () => {
    expect(tokenUsageOf(makeRunSnapshot())).toBeNull();
    expect(tokenUsageOf(makeFinishedSnapshot())).toEqual({ used: 15, budget: 400_000, percent: 0, exhausted: false });
    const base = makeFinishedSnapshot();
    const spent = { ...base, result: { ...base.result!, tokenBudget: 100, budgetExhausted: true, usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 } } };
    expect(tokenUsageOf(spent)).toEqual({ used: 120, budget: 100, percent: 100, exhausted: true });
    expect(describeRunFinished(spent)).toContain("se agotó el presupuesto de tokens");
  });

  it("says that the verdicts are pending human review when a run ends", () => {
    expect(describeRunFinished(makeFinishedSnapshot())).toContain("Pendiente de revisión humana");
    expect(describeRunFinished(makeRunSnapshot({ status: "cancelled" }))).toContain("cancelada");
  });
});

describe("the new actions and the give-up note (X-67, X-69, X-71, AC-X43..AC-X47)", () => {
  it("names dismiss_overlay, scroll and the refused give-up in Spanish, and leaves every other step as before", () => {
    expect(describeStepKind({ advances: "obstacle", action: "dismiss_overlay" })).toBe("Cerrando ventana emergente");
    expect(describeStepKind({ advances: "obstacle", action: "scroll" })).toBe("Desplazando la página");
    expect(describeStepKind({ advances: 2, action: "scroll" })).toBe("Desplazando la página · Paso 2 del caso");
    expect(describeStepKind({ advances: "obstacle", action: "give_up" })).toBe("Intento rechazado");
    expect(describeStepKind({ advances: "obstacle", action: "click" })).toBe("Quitando un aviso");
    expect(describeStepKind({ advances: 3 })).toBe("Paso 3 del caso");
  });

  it("the give-up note says what it is and never calls the person's attention to the English description", () => {
    expect(isGiveUpNote({ action: "give_up" })).toBe(true);
    expect(isGiveUpNote({ action: "click" })).toBe(false);
    expect(describeStepLine({ action: "give_up", description: "The agent wanted to give up" })).toBe("El agente quiso rendirse");
    expect(describeStepLine({ action: "click", description: 'Click button "Ok"' })).toBe('Click button "Ok"');
    expect(GIVE_UP_NOTE).toContain("Intento rechazado: el agente quiso rendirse y se le pidió probar otra vía");
  });

  it("shows the strategy a pop-up closed with, only for a dismiss_overlay that worked", () => {
    expect(hasUsefulObservation({ status: "ok", action: "dismiss_overlay", observed: "Strategy used: Escape closed the dialog." })).toBe(true);
    expect(hasUsefulObservation({ status: "ok", action: "click", observed: "x" })).toBe(false);
    expect(hasUsefulObservation({ status: "failed", action: "dismiss_overlay", observed: "x" })).toBe(false);
    expect(hasUsefulObservation({ status: "ok", action: "dismiss_overlay" })).toBe(false);
  });

  it("the snapshot accepts the action name, with and without it, and still rejects unknown fields", () => {
    const base = makeRunSnapshot();
    const step = makeStepProgress(1, "ok", { action: "dismiss_overlay" });
    const withAction = { ...base, progress: { ...base.progress, cases: [makeCaseProgress("TC-001", "running", { steps: [step] })] } };
    expect(RunSnapshotSchema.safeParse(withAction).success).toBe(true);
    const withoutAction = { ...base, progress: { ...base.progress, cases: [makeCaseProgress("TC-001", "running", { steps: [makeStepProgress(1, "ok")] })] } };
    expect(RunSnapshotSchema.safeParse(withoutAction).success).toBe(true);
    const unknown = { ...base, progress: { ...base.progress, cases: [{ ...makeCaseProgress("TC-001", "running"), steps: [{ ...step, selector: "#close" }] }] } };
    expect(RunSnapshotSchema.safeParse(unknown).success).toBe(false);
  });
});
