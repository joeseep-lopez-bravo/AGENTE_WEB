import { describe, expect, it } from "vitest";
import {
  ExecutionStepSchema,
  MAX_GIVE_UP_PUSHBACKS,
  MIN_ACTIONS_TO_GIVE_UP,
  RunEventSchema,
  TraceEntrySchema,
  describeStep,
  replayableSteps,
  type TraceEntry,
} from "../src/contract/index.js";
import {
  BOT_WALL_NOTICE,
  MAX_CLICKABLES,
  MAX_CLICKABLE_CHARS,
  MAX_SNAPSHOT_CHARS,
  OVERLAY_NOTICE,
  SITE_ERROR_NOTICE,
  buildObservation,
  looksLikeSiteError,
  runCases,
  type RunCasesOptions,
  type RunEvent,
} from "../src/index.js";
import {
  decideGiveUp,
  describeTried,
  executedActionCount,
  pageWallOf,
  reachedGoalPlace,
  strategiesTried,
  targetNotFoundGuidance,
} from "../src/execution/persistence.js";
import { createTracker, registerTurn } from "../src/execution/tracker.js";
import {
  BASE_URL,
  TOKENS_PER_CALL,
  act,
  cannotContinue,
  deps,
  fakeDriver,
  makeCase,
  readyToCheck,
  routedClient,
  scriptedClient,
  userContent,
  verificationReply,
  type FakeDecision,
  type FakeDriverOptions,
} from "./execution-fixtures.js";

// ---------------------------------------------------------------------------------------------------------------
// The closed set grew by two actions (X-67, X-71)

describe("the new steps: dismiss_overlay and scroll", () => {
  it("dismiss_overlay is always an obstacle and has no target and no extra field", () => {
    expect(ExecutionStepSchema.safeParse({ action: "dismiss_overlay", advances: "obstacle" }).success).toBe(true);
    for (const wrong of [
      { action: "dismiss_overlay", advances: 2 },
      { action: "dismiss_overlay", advances: "obstacle", target: { text: "×" } },
      { action: "dismiss_overlay", advances: "obstacle", selector: ".close" },
    ]) {
      expect(ExecutionStepSchema.safeParse(wrong).success).toBe(false);
    }
  });

  it("scroll goes down or up, carries no target, and may serve a step or be an obstacle", () => {
    expect(ExecutionStepSchema.safeParse({ action: "scroll", advances: 2, direction: "down" }).success).toBe(true);
    expect(ExecutionStepSchema.safeParse({ action: "scroll", advances: "obstacle", direction: "up" }).success).toBe(true);
    for (const wrong of [
      { action: "scroll", advances: 1 },
      { action: "scroll", advances: 1, direction: "left" },
      { action: "scroll", advances: 1, direction: "down", pixels: 500 },
      { action: "scroll", advances: 1, direction: "down", target: { text: "x" } },
    ]) {
      expect(ExecutionStepSchema.safeParse(wrong).success).toBe(false);
    }
  });

  it("describes them for the progress views", () => {
    expect(describeStep({ action: "dismiss_overlay", advances: "obstacle" })).toBe("Dismiss the dialog or overlay");
    expect(describeStep({ action: "scroll", advances: 1, direction: "down" })).toBe("Scroll down");
  });

  it("a give-up note is a trace entry with no step, it is never replayed, and its live event may name the action", () => {
    const note: TraceEntry = { index: 1, advances: "obstacle", action: "give_up", description: "The agent wanted to give up", reason: "No puedo.", status: "refused", durationMs: 0, observed: "Refused." };
    expect(TraceEntrySchema.safeParse(note).success).toBe(true);
    expect(replayableSteps([note])).toEqual([]);
    expect(RunEventSchema.safeParse({ type: "step_started", caseId: "TC-001", index: 1, advances: "obstacle", action: "give_up", description: "x", reason: "y" }).success).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// What the model reads (X-68, X-69)

describe("the observation: clickable elements, overlay and site errors", () => {
  const ARIA = '- searchbox "Search"\n- button "Go"';
  const CONTEXT = { url: "https://shop.example.test/", title: "Shop" };

  it("lists role-less elements as CLICKABLE, close-like ones first, without repeating what the page lists by name", () => {
    const text = buildObservation(ARIA, {
      ...CONTEXT,
      clickables: [
        { text: "Ver más ofertas", kind: "div" },
        { text: "×", kind: "div" },
        { text: "Go", kind: "span" },
        { text: "Cerrar", kind: "img" },
        { text: "×", kind: "div" },
      ],
    });
    const lines = text.split("\n");
    const section = lines.slice(lines.indexOf("CLICKABLE (no role: click it with a text target):") + 1);
    expect(section.slice(0, 3)).toEqual(['- text "×" (div)', '- text "Cerrar" (img)', '- text "Ver más ofertas" (div)']);
    // "Go" is already a button of the page; the second "×" is a duplicate.
    expect(text).not.toContain('- text "Go"');
    expect(text.match(/- text "×"/g)).toHaveLength(1);
  });

  it("caps the list at 30 elements of 60 characters and keeps the whole observation within its limit", () => {
    const clickables = Array.from({ length: 80 }, (_, index) => ({ text: `Elemento ${index} ${"x".repeat(100)}`, kind: "div" }));
    const text = buildObservation(ARIA, { ...CONTEXT, clickables });
    const lines = text.split("\n").filter((line) => line.startsWith("- text "));
    expect(lines.length).toBeLessThanOrEqual(MAX_CLICKABLES);
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(MAX_CLICKABLE_CHARS + 20);
    expect(text.length).toBeLessThanOrEqual(MAX_SNAPSHOT_CHARS);
    expect(text).toContain('searchbox "Search"');
  });

  it("says that a dialog covers the page when the driver says so, and when the page has a dialog, and not otherwise", () => {
    expect(buildObservation(ARIA, { ...CONTEXT, overlay: true })).toContain(OVERLAY_NOTICE);
    const withDialog = buildObservation('- dialog "Oferta":\n  - button "Cerrar"\n- searchbox "Search"', CONTEXT);
    expect(withDialog).toContain(OVERLAY_NOTICE);
    expect(buildObservation(ARIA, CONTEXT)).not.toContain(OVERLAY_NOTICE);
  });

  describe("site error heuristic", () => {
    it.each([
      ["a title that says it", '- text: nothing', "403 Forbidden"],
      ["an English error title", '- text: x', "Service Unavailable"],
      ["a heading that says it", '- heading "Error 404" [level=1]\n- link "Home"', "Shop"],
      ["a short page that says it", "- text: This site can't be reached\n- text: refused to connect", "Shop"],
      ["a Spanish one", '- heading "Acceso denegado"', "Tienda"],
    ])("flags %s", (_label, aria, title) => {
      expect(looksLikeSiteError(aria, title)).toBe(true);
      expect(buildObservation(aria, { url: "https://x.test/", title })).toContain(SITE_ERROR_NOTICE);
    });

    it("does not flag a long page that only mentions an error in its text, nor a normal page", () => {
      const long = `${Array.from({ length: 200 }, (_, index) => `- link "Producto ${index}"`).join("\n")}\n- text: Si ve error 404 o service unavailable, escríbanos.`;
      expect(looksLikeSiteError(long, "Tienda")).toBe(false);
      expect(looksLikeSiteError('- heading "Resultados" [level=1]\n- link "Item"', "Búsqueda")).toBe(false);
      expect(buildObservation(long, { url: "https://x.test/", title: "Tienda" })).not.toContain(SITE_ERROR_NOTICE);
    });

    it("a robot wall is its own notice, and the runner tells the two apart", () => {
      const bot = buildObservation("- text: Please verify you are human", CONTEXT);
      expect(pageWallOf(bot)).toBe("robot");
      expect(pageWallOf(buildObservation('- heading "Service Unavailable"', CONTEXT))).toBe("site_error");
      expect(pageWallOf(buildObservation(ARIA, CONTEXT))).toBeUndefined();
      expect(bot).toContain(BOT_WALL_NOTICE);
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The pure policy (X-69, X-70, X-72)

const entry = (index: number, step: TraceEntry["step"], status: TraceEntry["status"] = "ok"): TraceEntry => ({
  index,
  advances: step?.advances ?? "obstacle",
  action: step?.action ?? "give_up",
  description: "d",
  reason: "r",
  status,
  durationMs: 1,
  ...(step === undefined ? {} : { step }),
});
const clickRole = { action: "click", advances: "obstacle", target: { role: "button", name: "×" } } as const;
const clickText = { action: "click", advances: "obstacle", target: { text: "×" } } as const;
const escape = { action: "press", advances: "obstacle", key: "Escape" } as const;
const dismiss = { action: "dismiss_overlay", advances: "obstacle" } as const;
const scroll = { action: "scroll", advances: "obstacle", direction: "down" } as const;

describe("what the agent already tried, read from the trace", () => {
  it("counts only what ran: a refused proposal, a note and a check are not a try", () => {
    const trace = [entry(1, clickRole, "failed"), entry(2, escape), entry(3, clickText, "refused"), entry(4, undefined, "refused")];
    expect([...strategiesTried(trace)].sort()).toEqual(["click_role", "escape"]);
    expect(executedActionCount(trace)).toBe(2);
    expect(describeTried(trace)).toBe("clic por nombre (rol), tecla Escape");
    expect(describeTried([])).toBe("ninguna (solo miró la página)");
    expect(describeTried([entry(1, clickRole), entry(2, clickText), entry(3, escape), entry(4, dismiss), entry(5, scroll), entry(6, { action: "goto", advances: 1, url: "/a" })])).toBe(
      "clic por nombre (rol), clic por texto, tecla Escape, cerrar la ventana emergente (dismiss_overlay), desplazar la página, ir directo a otra página",
    );
  });
});

describe("decideGiveUp: when a cannot_continue is accepted (X-69)", () => {
  const tracker = createTracker(3);
  const page = `URL: ${BASE_URL}\nTITLE: Shop\n- button "Go"`;
  const covered = `URL: ${BASE_URL}\n${OVERLAY_NOTICE}\n- text "×"`;

  it("is accepted at once on a site error page, but not on a robot wall", () => {
    expect(decideGiveUp({ trace: [], tracker, observation: `${page}\n${SITE_ERROR_NOTICE}`, refused: 0 })).toEqual({ accept: true, why: "wall" });
    expect(decideGiveUp({ trace: [], tracker, observation: `${page}\n${BOT_WALL_NOTICE}`, refused: 0 }).accept).toBe(false);
    expect(decideGiveUp({ trace: [], tracker, observation: `${page}\n${BOT_WALL_NOTICE}`, refused: 2 })).toEqual({ accept: true, why: "insisted" });
  });

  it(`is accepted at once after ${MIN_ACTIONS_TO_GIVE_UP} executed actions, and not after ${MIN_ACTIONS_TO_GIVE_UP - 1}`, () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => entry(index + 1, clickRole));
    expect(decideGiveUp({ trace: many(MIN_ACTIONS_TO_GIVE_UP), tracker, observation: page, refused: 0 })).toEqual({ accept: true, why: "tried_enough" });
    expect(decideGiveUp({ trace: many(MIN_ACTIONS_TO_GIVE_UP - 1), tracker, observation: page, refused: 0 }).accept).toBe(false);
  });

  it(`refuses the first ${MAX_GIVE_UP_PUSHBACKS} with guidance and accepts the third`, () => {
    const first = decideGiveUp({ trace: [], tracker, observation: page, refused: 0 });
    const second = decideGiveUp({ trace: [], tracker, observation: page, refused: 1 });
    expect(first).toMatchObject({ accept: false, guidance: expect.stringContaining("(1 of 2)") });
    expect(second).toMatchObject({ accept: false, guidance: expect.stringContaining("(2 of 2)") });
    expect(decideGiveUp({ trace: [], tracker, observation: page, refused: 2 })).toEqual({ accept: true, why: "insisted" });
  });

  it("lists the ways NOT yet tried, taken from the trace, and mentions Escape and dismiss_overlay only when a pop-up is reported", () => {
    const withOverlay = decideGiveUp({ trace: [entry(1, clickRole, "failed")], tracker, observation: covered, refused: 0 });
    expect(withOverlay.accept === false && withOverlay.guidance).toContain("text target");
    expect(withOverlay.accept === false && withOverlay.guidance).toContain("press Escape");
    expect(withOverlay.accept === false && withOverlay.guidance).toContain("dismiss_overlay");
    expect(withOverlay.accept === false && withOverlay.guidance).not.toContain("click it by role and name");

    const later = decideGiveUp({ trace: [entry(1, clickRole, "failed"), entry(2, escape), entry(3, clickText, "failed")], tracker, observation: covered, refused: 1 });
    expect(later.accept === false && later.guidance).toContain("dismiss_overlay");
    expect(later.accept === false && later.guidance).not.toContain("press Escape");

    const clean = decideGiveUp({ trace: [], tracker, observation: page, refused: 0 });
    expect(clean.accept === false && clean.guidance).not.toContain("dismiss_overlay");
    expect(clean.accept === false && clean.guidance).toContain("scroll");
    expect(clean.accept === false && clean.guidance.length).toBeLessThanOrEqual(300);
  });

  it("at the place of the case it asks for checks that quote the expected result instead", () => {
    const reached = [1, 2].reduce((current, step) => registerTurn(current, { kind: "action", advances: step, worked: true }), createTracker(3));
    expect(reachedGoalPlace(reached)).toBe(true);
    expect(reachedGoalPlace(createTracker(3))).toBe(false);
    expect(reachedGoalPlace(registerTurn(createTracker(3), { kind: "action", advances: 1, worked: true }))).toBe(false);
    const verdict = decideGiveUp({ trace: [], tracker: reached, observation: page, refused: 0 });
    expect(verdict.accept === false && verdict.guidance).toContain("ready_to_check");
    expect(verdict.accept === false && verdict.guidance).toContain("expected result");
  });

  it("the guidance after a target is not found suggests another kind of target, and dismiss_overlay when a pop-up is reported (X-70)", () => {
    expect(targetNotFoundGuidance(false)).toContain("another target kind");
    expect(targetNotFoundGuidance(false)).not.toContain("dismiss_overlay");
    expect(targetNotFoundGuidance(true)).toContain("dismiss_overlay");
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The loop (X-67 to X-72)

const SEARCH_URL = `${BASE_URL}s?k=spyderprint`;
const store = (state: { popup: boolean; page: "home" | "results"; found: boolean }): string => {
  if (state.page === "results") {
    return `URL: ${SEARCH_URL}\nTITLE: Resultados\nHEADINGS:\n- heading "${state.found ? "datacolor SpyderPrint" : "No hay resultados para spyderprint"}"\nCONTENT:\n- link "Inicio"`;
  }
  return [
    `URL: ${BASE_URL}`,
    "TITLE: Licores",
    ...(state.popup ? [OVERLAY_NOTICE, 'CLICKABLE (no role: click it with a text target):', '- text "×" (div)'] : []),
    "SEARCH:",
    '- searchbox "Buscar"',
    'CONTENT:\n- link "Inicio"',
  ].join("\n");
};

/** The store of the incident: a promo pop-up whose × is a div. Only dismiss_overlay (or a click on the text "×") closes it. */
function incidentStore(options: { found?: boolean; closeByText?: boolean } = {}) {
  const state = { popup: true, page: "home" as "home" | "results", found: options.found ?? true };
  const driverOptions: FakeDriverOptions = {
    snapshotText: () => store(state),
    perform: (step, _opts, _call, control) => {
      if (step.action === "click" && "target" in step && "role" in step.target) return { ok: false, kind: "target_not_found", observed: "No element matches the target." };
      if (step.action === "click" && "target" in step && "text" in step.target && step.target.text === "×") {
        if (options.closeByText !== true) return { ok: false, kind: "target_not_found", observed: "No element matches the target." };
        state.popup = false;
        return { ok: true };
      }
      if (step.action === "press" && step.key === "Escape") return { ok: true };
      if (step.action === "dismiss_overlay") {
        if (!state.popup) return { ok: false, kind: "target_not_found", observed: "There is no dialog or overlay to dismiss." };
        state.popup = false;
        return { ok: true, observed: "Closed with a click on a close control." };
      }
      if (step.action === "press" && step.key === "Enter") {
        state.page = "results";
        control.goTo(SEARCH_URL);
        return { ok: true };
      }
      if (step.action === "expect_text" || step.action === "expect_visible") {
        return state.page === "results" && state.found ? { ok: true } : { ok: false, kind: "check_failed", observed: 'The page shows "No hay resultados para spyderprint".' };
      }
      return { ok: true };
    },
  };
  return { ...fakeDriver(driverOptions), state };
}

const product = makeCase("TC-001", {
  title: "Buscar el producto datacolor SpyderPrint",
  steps: ["Abrir la tienda", "Buscar datacolor SpyderPrint", "Comprobar la página del producto"],
  expectedResult: "Se muestra la página del producto datacolor SpyderPrint",
});

const closeByRole = act({ action: "click", advances: "obstacle", target: { role: "button", name: "×" } }, "Cierro la ventana emergente con su botón.");
const pressEscape = act({ action: "press", advances: "obstacle", key: "Escape" }, "Pruebo con la tecla Escape.");
const giveUp = cannotContinue("Intenté cerrar el diálogo con el botón y con Escape, pero sigue bloqueando.");
const dismissOverlay = act({ action: "dismiss_overlay", advances: "obstacle" }, "Pido cerrar la ventana emergente.");
const fillSearch = act({ action: "fill", advances: 1, target: { role: "searchbox", name: "Buscar" }, value: "datacolor SpyderPrint" }, "Escribo la búsqueda.");
const pressEnter = act({ action: "press", advances: 2, key: "Enter" }, "Envío la búsqueda.");
const checkProduct = readyToCheck([{ action: "expect_text", advances: 3, target: { role: "heading", name: "datacolor SpyderPrint" }, text: "datacolor SpyderPrint" }], "Compruebo el producto.");

function collect() {
  const events: RunEvent[] = [];
  return { events, onEvent: (event: RunEvent) => void events.push(event) };
}

function options(driver: ReturnType<typeof fakeDriver>["driver"], client: ReturnType<typeof routedClient>["client"], extra: Partial<RunCasesOptions> = {}): RunCasesOptions {
  return { cases: [product], driver, deps: deps(client), baseUrl: BASE_URL, dataAuthorization: { classification: "synthetic" }, ...extra };
}

const inputOf = (call: Parameters<typeof userContent>[0]) =>
  JSON.parse(/<decide_input>\n([\s\S]*?)\n<\/decide_input>/.exec(userContent(call))![1]!) as {
    progress: { obstaclesUsed: number };
    history: { action: string; outcome: string; observed?: string }[];
  };

describe("regression of the incident: a pop-up whose × has no role (X-67 to X-70)", () => {
  it("the first click fails, Escape does nothing, the give-up is refused with guidance, dismiss_overlay works and the case is reached and passes", async () => {
    const { driver, log } = incidentStore();
    const { client, calls } = scriptedClient([closeByRole, pressEscape, giveUp, dismissOverlay, fillSearch, pressEnter, checkProduct]);
    const { events, onEvent } = collect();
    const result = await runCases(options(driver, client, { onEvent }));

    const trace = result.cases[0]!.trace;
    expect(result.cases[0]).toMatchObject({ verdict: "passed", reached: 2, totalSteps: 3 });
    expect(trace.map((item) => `${item.action}:${item.status}`)).toEqual([
      "click:failed",
      "press:ok",
      "give_up:refused",
      "dismiss_overlay:ok",
      "fill:ok",
      "press:ok",
      "expect_text:ok",
    ]);
    // The note carries the agent's own words and the guidance, and has no step.
    expect(trace[2]).toMatchObject({ advances: "obstacle", reason: expect.stringContaining("Intenté cerrar"), observed: expect.stringContaining("Refused (1 of 2)") });
    expect(trace[2]!.step).toBeUndefined();
    // The driver reports the strategy that worked, and the trace keeps it.
    expect(trace[3]!.observed).toBe("Closed with a click on a close control.");
    expect(log.performed.map((item) => item.step.action)).toEqual(["click", "press", "dismiss_overlay", "fill", "press", "expect_text"]);

    // After the failed click the model was told to change the kind of target, and that an overlay covers the page.
    expect(inputOf(calls[1]!).history[0]).toMatchObject({ outcome: "failed", observed: expect.stringContaining("another target kind") });
    expect(inputOf(calls[1]!).history[0]!.observed).toContain("dismiss_overlay");
    // After the refused give-up it was told what was left to try: a text target, dismiss_overlay.
    const told = inputOf(calls[3]!).history.at(-1)!;
    expect(told).toMatchObject({ outcome: "failed", observed: expect.stringContaining("do not give up yet") });
    expect(told.observed).toContain("dismiss_overlay");
    expect(told.observed).toContain("text target");
    expect(told.observed).not.toContain("press Escape");
    // Three obstacles were spent; the note was not one of them.
    expect(inputOf(calls[4]!).progress.obstaclesUsed).toBe(3);

    // The note and the strategy are visible live.
    const started = events.filter((event) => event.type === "step_started");
    expect(started[2]).toMatchObject({ action: "give_up", advances: "obstacle", description: "The agent wanted to give up" });
    expect(started[3]).toMatchObject({ action: "dismiss_overlay" });
    expect(events.filter((event) => event.type === "step_finished")[3]).toMatchObject({ status: "ok", observed: "Closed with a click on a close control." });
  });

  it("clicking the text × works too, because the observation lists it as CLICKABLE", async () => {
    const { driver } = incidentStore({ closeByText: true });
    const closeByText = act({ action: "click", advances: "obstacle", target: { text: "×" } }, "Cierro con el texto ×.");
    const { client, calls } = scriptedClient([closeByRole, closeByText, fillSearch, pressEnter, checkProduct]);
    const result = await runCases(options(driver, client));
    expect(result.cases[0]!.verdict).toBe("passed");
    expect(userContent(calls[0]!)).toContain('- text "×" (div)');
    expect(userContent(calls[2]!)).not.toContain("CLICKABLE");
  });

  it("the model's give-up costs a decision: the pushbacks count in the token budget, not as failed actions", async () => {
    const { driver } = incidentStore();
    const { client, calls } = scriptedClient([giveUp]);
    const result = await runCases(options(driver, client, { tokenBudget: 3 * TOKENS_PER_CALL - 1 }));
    // Two refused give-ups spend two decisions; the third one crosses the budget.
    expect(calls).toHaveLength(3);
    expect(result.budgetExhausted).toBe(true);
    expect(result.usage?.totalTokens).toBe(3 * TOKENS_PER_CALL);
    expect(result.cases[0]!.trace.map((item) => item.status)).toEqual(["refused", "refused"]);
  });

  it("a refused give-up neither counts as a failed action nor resets the failures: three real failures still end the case", async () => {
    const { driver } = incidentStore();
    // Distinct targets (a different index each) so the repeated-action rule does not end the case first.
    const attempt = (index: number) => act({ action: "click", advances: "obstacle", target: { text: "×", index } }, `Pruebo la opción ${index}.`);
    const { client, calls } = scriptedClient([attempt(0), attempt(1), giveUp, attempt(2)]);
    const result = await runCases(options(driver, client));
    // Failed, failed, (refused give-up: neutral), failed: three in a row, so the case ends at the fourth decision.
    expect(result.cases[0]!.reason).toContain("Three consecutive actions failed");
    expect(calls).toHaveLength(4);
    expect(result.cases[0]!.trace.map((item) => `${item.action}:${item.status}`)).toEqual(["click:failed", "click:failed", "give_up:refused", "click:failed"]);
  });
});

describe("give-up policy in the loop (X-69, X-72)", () => {
  const home = (extra = "") => ({ snapshotText: () => `URL: ${BASE_URL}\nTITLE: Tienda\n${extra}SEARCH:\n- searchbox "Buscar"\nCONTENT:\n- link "Inicio"` });

  it("a third consecutive give-up is accepted: blocked, in Spanish, with the agent's words and the ways it tried", async () => {
    const { driver } = fakeDriver(home());
    const { client, calls } = scriptedClient([giveUp]);
    const result = await runCases(options(driver, client));
    expect(calls).toHaveLength(3);
    expect(result.cases[0]).toMatchObject({ verdict: "blocked" });
    expect(result.cases[0]!.reason).toBe(`El agente no pudo continuar: ${"Intenté cerrar el diálogo con el botón y con Escape, pero sigue bloqueando."} Formas que probó: ninguna (solo miró la página).`);
    expect(result.cases[0]!.trace.map((item) => item.action)).toEqual(["give_up", "give_up"]);
    expect(result.totals).toEqual({ passed: 0, failed: 0, blocked: 1 });
  });

  it("the count of refused give-ups starts again when the agent does something else", async () => {
    const { driver } = incidentStore();
    const { client } = scriptedClient([giveUp, giveUp, dismissOverlay, giveUp, giveUp, giveUp]);
    const result = await runCases(options(driver, client));
    // 2 refused, an action, 2 refused, and the fifth answer in all (the third in a row) is accepted.
    expect(result.cases[0]!.trace.map((item) => item.action)).toEqual(["give_up", "give_up", "dismiss_overlay", "give_up", "give_up"]);
    expect(result.cases[0]!.verdict).toBe("blocked");
  });

  it("after 8 executed actions a give-up is accepted at once", async () => {
    const names = Array.from({ length: 8 }, (_, index) => `Boton ${index + 1}`);
    const { driver } = fakeDriver({ snapshotText: () => `URL: ${BASE_URL}\nCONTENT:\n${names.map((name) => `- button "${name}"`).join("\n")}` });
    const { client, calls } = scriptedClient([...names.map((name) => act({ action: "click", advances: 1, target: { role: "button", name } })), giveUp]);
    const long = makeCase("TC-001", { steps: ["Uno", "Dos", "Tres", "Cuatro"], expectedResult: "Se ve el resultado" });
    const result = await runCases(options(driver, client, { cases: [long] }));
    expect(calls).toHaveLength(9);
    expect(result.cases[0]!.trace.some((item) => item.action === "give_up")).toBe(false);
    expect(result.cases[0]).toMatchObject({ verdict: "blocked", reason: expect.stringContaining("Formas que probó: clic por nombre (rol)") });
  });

  it("a site error ends the case at once, and the reason says what the page is", async () => {
    const { driver } = fakeDriver({ snapshotText: () => `URL: ${BASE_URL}\n${SITE_ERROR_NOTICE}\nCONTENT:\n- link "Inicio"` });
    const { client, calls } = scriptedClient([giveUp]);
    const result = await runCases(options(driver, client));
    expect(calls).toHaveLength(1);
    expect(result.cases[0]).toMatchObject({ verdict: "blocked", reason: expect.stringContaining("error del sitio") });
  });

  it("a robot wall does not end the case: the agent is sent back twice and can keep working", async () => {
    const { driver } = fakeDriver({ snapshotText: () => `URL: ${BASE_URL}\n${BOT_WALL_NOTICE}\nCONTENT:\n- link "Inicio"` });
    const { client, calls } = scriptedClient([giveUp]);
    const result = await runCases(options(driver, client));
    expect(calls).toHaveLength(3);
    expect(result.cases[0]!.trace.filter((item) => item.action === "give_up")).toHaveLength(2);
    expect(result.cases[0]).toMatchObject({ verdict: "blocked", reason: expect.stringContaining("verificación de robots") });
  });

  it("the place was reached but the thing is not there: asked for a check, the case is FAILED, not blocked, and says what the page shows (X-72)", async () => {
    const { driver } = incidentStore({ found: false });
    // The heading the case names is not on the page, so the expected result is judged by meaning; the judge reads the page.
    const { client } = scriptedClient([dismissOverlay, fillSearch, pressEnter, checkProduct], (observation) =>
      observation.includes("No hay resultados") ? verificationReply(false, "", 'La página muestra "No hay resultados para spyderprint".') : verificationReply(true, "x", "x"),
    );
    const result = await runCases(options(driver, client));
    expect(result.cases[0]).toMatchObject({ verdict: "failed", reached: 2 });
    expect(result.cases[0]!.failure).toMatchObject({
      description: expect.stringContaining("datacolor SpyderPrint"),
      observed: expect.stringContaining('La página muestra "No hay resultados para spyderprint".'),
      expected: "Se muestra la página del producto datacolor SpyderPrint",
    });
    expect(result.totals).toEqual({ passed: 0, failed: 1, blocked: 0 });
  });

  it("the agent that insists on giving up at the place of the case ends FAILED with a Spanish reason after being sent back twice", async () => {
    const { driver } = incidentStore({ found: false });
    const absent = cannotContinue("Busqué datacolor SpyderPrint y los resultados dicen que no hay resultados.");
    const { client, calls } = scriptedClient([dismissOverlay, fillSearch, pressEnter, absent]);
    const result = await runCases(options(driver, client));
    expect(calls).toHaveLength(6);
    expect(result.cases[0]).toMatchObject({ verdict: "failed", reached: 2 });
    expect(result.cases[0]!.reason).toBe("Llegó al lugar del caso (paso 2 de 3) pero no encontró lo que el caso necesita: Busqué datacolor SpyderPrint y los resultados dicen que no hay resultados.");
    expect(result.cases[0]!.failure).toMatchObject({ caseStep: 2, observed: expect.stringContaining("no hay resultados") });
    // It was told, twice, to ask for a check instead.
    expect(inputOf(calls[4]!).history.at(-1)!.observed).toContain("ready_to_check");
    expect(result.cases[0]!.trace.filter((item) => item.action === "give_up")).toHaveLength(2);
  });

  it("a give-up before the place of the case, with a pop-up still on top, stays blocked (the site did not let it through)", async () => {
    const { driver } = incidentStore();
    const { client } = scriptedClient([closeByRole, pressEscape, giveUp]);
    const result = await runCases(options(driver, client));
    expect(result.cases[0]).toMatchObject({ verdict: "blocked", reached: 0 });
    expect(result.cases[0]!.reason).toContain("Formas que probó: clic por nombre (rol), tecla Escape.");
  });
});

describe("obstacles, scroll and the drift guard (X-70, X-71)", () => {
  const buttons = (names: string[]) => ({ snapshotText: () => `URL: ${BASE_URL}\nCONTENT:\n${names.map((name) => `- button "${name}"`).join("\n")}` });
  const click = (advances: number | "obstacle", name: string): FakeDecision => act({ action: "click", advances, target: { role: "button", name } }, `Hago «${name}».`);

  it("obstacle actions do not count toward the drift guard: six of them and a few failed tries still reach the next step", async () => {
    const names = ["P1", "O1", "O2", "O3", "O4", "O5", "O6", "A", "B", "C", "P2"];
    const { driver } = fakeDriver(buttons(names));
    const { client } = scriptedClient([
      click(1, "P1"),
      ...["O1", "O2", "O3", "O4", "O5", "O6"].map((name) => click("obstacle", name)),
      ...["A", "B", "C"].map((name) => click(1, name)),
      click(2, "P2"),
      cannotContinue("Listo."),
    ]);
    const result = await runCases(options(driver, client, { cases: [makeCase("TC-001", { steps: ["Uno", "Dos", "Tres", "Cuatro"], expectedResult: "Se ve el resultado" })] }));
    const reasons = result.cases[0]!.reason ?? "";
    // Counting the obstacles, 9 turns would have gone by without a new step and the guard would have stopped it.
    expect(reasons).not.toContain("no avanza");
    expect(result.cases[0]!.reached).toBe(2);
  });

  it("a scroll is allowed twice on the same page, advances nothing, spends no obstacle and is visible in the trace", async () => {
    const { driver, log } = fakeDriver(buttons(["Ver mas", "Siguiente"]));
    const scrollDown = act({ action: "scroll", advances: 1, direction: "down" }, "Bajo para ver más.");
    const { client } = scriptedClient([scrollDown, scrollDown, click(1, "Siguiente"), cannotContinue("Listo.")]);
    const { events, onEvent } = collect();
    const result = await runCases(options(driver, client, { onEvent, cases: [makeCase("TC-001", { steps: ["Uno", "Dos", "Tres", "Cuatro"], expectedResult: "Se ve el resultado" })] }));
    expect(log.performed.map((item) => item.step.action).slice(0, 3)).toEqual(["scroll", "scroll", "click"]);
    expect(result.cases[0]!.trace.slice(0, 2).map((item) => `${item.action}:${item.status}`)).toEqual(["scroll:ok", "scroll:ok"]);
    expect(events.find((event) => event.type === "step_started")).toMatchObject({ action: "scroll", description: "Scroll down" });
    expect(result.cases[0]!.reached).toBe(1);
  });

  it("scrolling forever is still caught: eight scrolls that reach nothing end the case as drift", async () => {
    const { driver } = fakeDriver(buttons(["Uno"]));
    const { client } = scriptedClient([act({ action: "scroll", advances: 1, direction: "down" })]);
    const result = await runCases(options(driver, client));
    expect(result.cases[0]).toMatchObject({ verdict: "blocked", reason: expect.stringContaining("no avanza") });
  });

  it("guidance never carries test data: what the page or the driver showed is redacted before the model reads it", async () => {
    const SECRET = "Zq7-SECRET-value";
    const { driver } = fakeDriver({
      snapshotText: () => `URL: ${BASE_URL}\n${OVERLAY_NOTICE}\nCONTENT:\n- textbox "Usuario" = "${SECRET}"\n- button "Cerrar"`,
      perform: () => ({ ok: false, kind: "target_not_found", observed: `No element for ${SECRET}` }),
    });
    const { client, calls } = scriptedClient([act({ action: "click", advances: "obstacle", target: { role: "button", name: "Cerrar" } }), cannotContinue("No puedo.")]);
    await runCases(options(driver, client, { testData: { usuario: SECRET }, cases: [makeCase("TC-001", { testData: ["usuario: {{usuario}}"] })] }));
    expect(calls.length).toBeGreaterThan(1);
    expect(inputOf(calls[1]!).history[0]!.observed).toContain("[redacted]");
    expect(JSON.stringify(calls)).not.toContain(SECRET);
  });
});
