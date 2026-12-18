import { describe, expect, it } from "vitest";
import {
  checkAction,
  createTracker,
  describeMissing,
  isDrifting,
  missingSteps,
  progressView,
  registerTurn,
  type CaseTracker,
  type TurnOutcome,
} from "../src/execution/tracker.js";
import { EXPECTED_RESULT_REFUSAL, expectedText, isCheckQuotedFrom, refuseUngroundedCheck } from "../src/execution/safety.js";
import { isQuotedFrom, normalizeText } from "../src/execution/text.js";
import { makeCase } from "./execution-fixtures.js";

const TEXTS = ["Log in", "Open the product", "Check the product page"];
const work = (n: number | "obstacle", worked = true): TurnOutcome => ({ kind: "action", advances: n, worked });
const after = (outcomes: TurnOutcome[], total = 3): CaseTracker => outcomes.reduce(registerTurn, createTracker(total));
const click = (advances: number | "obstacle") => ({ action: "click", advances });

describe("case tracker (X-50, X-51)", () => {
  it("starts with nothing reached, and shows the agent the steps done, the current one and the next", () => {
    expect(progressView(createTracker(3))).toEqual({ done: [], current: null, next: 1, total: 3, obstaclesUsed: 0 });
    expect(progressView(after([work(1)]))).toEqual({ done: [], current: 1, next: 2, total: 3, obstaclesUsed: 0 });
    expect(progressView(after([work(1), work(2), work(3)]))).toEqual({ done: [1, 2], current: 3, next: null, total: 3, obstaclesUsed: 0 });
  });

  it("only an action that worked reaches a new step: a failed one does not, and neither does a wasted turn", () => {
    expect(after([work(1, false)]).highest).toBe(0);
    expect(after([{ kind: "wasted" }]).highest).toBe(0);
    expect(after([work(1)]).highest).toBe(1);
    // Working again on the current step or going back one does not lower it.
    expect(after([work(1), work(2), work(1)]).highest).toBe(2);
  });

  describe("which actions are allowed", () => {
    it("the first action works on step 1; later ones on the current step or the next", () => {
      const start = createTracker(3);
      expect(checkAction(start, click(1), TEXTS).ok).toBe(true);
      const two = after([work(1), work(2)]);
      for (const step of [1, 2, 3]) expect(checkAction(two, click(step), TEXTS).ok, `step ${step}`).toBe(true);
    });

    it("refuses skipping ahead, naming the step, where the case is and what to do", () => {
      const verdict = checkAction(after([work(1)]), click(3), TEXTS);
      expect(verdict).toEqual({ ok: false, reason: expect.stringContaining('works on case step 3 ("Check the product page"), but the case is at step 1 and the next one is 2') });
      expect(!verdict.ok && verdict.reason).toContain("Do not skip steps: work on step 1 or 2, in order");
      expect(checkAction(createTracker(3), click(2), TEXTS)).toMatchObject({ ok: false, reason: expect.stringContaining("no step has been reached yet and the next one is 1") });
    });

    it("refuses going back more than one step", () => {
      const three = after([work(1), work(2), work(3)]);
      expect(checkAction(three, click(2), TEXTS).ok).toBe(true);
      expect(checkAction(three, click(1), TEXTS)).toMatchObject({ ok: false, reason: expect.stringContaining("Do not go back") });
    });

    it("says it is the last step when there is no next one", () => {
      const verdict = checkAction(after([work(1), work(2), work(3)]), click(1), TEXTS);
      expect(!verdict.ok && verdict.reason).toContain("and it is the last one");
    });
  });

  describe("obstacles (X-50, X-70)", () => {
    const obstacles = (count: number) => Array.from({ length: count }, () => work("obstacle"));

    it("allows 6 in a row, and a step of the case in between starts the count again", () => {
      const six = after(obstacles(6));
      expect(six.obstacleStreak).toBe(6);
      expect(checkAction(six, click("obstacle"), TEXTS)).toMatchObject({ ok: false, reason: expect.stringContaining("6 obstacle actions in a row") });
      const reset = registerTurn(six, work(1));
      expect(reset.obstacleStreak).toBe(0);
      expect(reset.obstaclesUsed).toBe(6);
      expect(checkAction(reset, click("obstacle"), TEXTS).ok).toBe(true);
    });

    it("allows 10 in the case, whatever happens in between", () => {
      const ten = after([...obstacles(6), work(1), ...obstacles(4)]);
      expect(ten.obstaclesUsed).toBe(10);
      expect(checkAction(ten, click("obstacle"), TEXTS)).toMatchObject({ ok: false, reason: expect.stringContaining("10 obstacle actions of this case") });
      expect(progressView(ten).obstaclesUsed).toBe(10);
    });

    it("a failed obstacle is used up too, so retrying cannot go on for ever", () => {
      expect(after([work("obstacle", false)]).obstaclesUsed).toBe(1);
    });

    it("a click, a key press and dismiss_overlay can be an obstacle; nothing else can", () => {
      for (const action of ["fill", "select", "goto"]) {
        expect(checkAction(createTracker(3), { action, advances: "obstacle" }, TEXTS), action).toMatchObject({ ok: false });
      }
      for (const action of ["press", "click", "dismiss_overlay"]) {
        expect(checkAction(createTracker(3), { action, advances: "obstacle" }, TEXTS).ok, action).toBe(true);
      }
    });

    it("a scroll is neutral: it needs no step, spends no obstacle, and is never refused for order or limits (X-71)", () => {
      const used = after([...obstacles(6), work(1), ...obstacles(4)]);
      expect(checkAction(used, { action: "scroll", advances: "obstacle" }, TEXTS).ok).toBe(true);
      expect(checkAction(createTracker(3), { action: "scroll", advances: 3 }, TEXTS).ok).toBe(true);
      const scrolled = registerTurn(after([work(1), work("obstacle")]), { kind: "action", advances: "obstacle", worked: true, action: "scroll" });
      expect(scrolled.obstaclesUsed).toBe(1);
      expect(scrolled.obstacleStreak).toBe(1);
      expect(scrolled.highest).toBe(1);
      // A scroll reaches nothing: it counts toward the drift guard.
      expect(scrolled.sinceAdvance).toBe(1);
    });
  });

  describe("drift guard (X-51)", () => {
    it("counts turns that reach no new step, and stops at 8", () => {
      let tracker = after([work(1)]);
      for (let turn = 1; turn <= 7; turn += 1) {
        tracker = registerTurn(tracker, work(1));
        expect(isDrifting(tracker), `after ${turn}`).toBe(false);
      }
      expect(isDrifting(registerTurn(tracker, work(1)))).toBe(true);
    });

    it("a new step starts the count again; failures, refusals and wasted turns count, obstacles do not (X-70)", () => {
      const worn = after([work(1), work("obstacle"), work(1, false), { kind: "wasted" }, work(1), work("obstacle"), { kind: "wasted" }]);
      expect(worn.sinceAdvance).toBe(4);
      expect(worn.obstaclesUsed).toBe(2);
      expect(registerTurn(worn, work(2)).sinceAdvance).toBe(0);
    });
  });

  describe("coverage before asking to check (X-52)", () => {
    it("lists the steps not worked on, and the last one is covered by the check that verifies it", () => {
      const one = after([work(1)]);
      expect(missingSteps(one, [3])).toEqual([2]);
      expect(missingSteps(one, [2])).toEqual([2, 3]);
      expect(missingSteps(after([work(1), work(2)]), [3])).toEqual([]);
      expect(missingSteps(after([work(1), work(2)]), [])).toEqual([3]);
      expect(missingSteps(after([work(1), work(2), work(3)]), [])).toEqual([]);
      expect(missingSteps(createTracker(3), [3])).toEqual([1, 2]);
    });

    it("describes the missing steps with their text", () => {
      expect(describeMissing([2], TEXTS)).toBe('2 ("Open the product")');
      expect(describeMissing([1, 2], TEXTS)).toBe('1 ("Log in"), 2 ("Open the product")');
    });
  });
});

describe("grounding in the expected result (X-52)", () => {
  const expected = (text: string) => expectedText(makeCase("TC-001", { expectedResult: text }))!;
  const text = (value: string) => ({ action: "expect_text" as const, advances: 1, target: { text: "x" }, text: value });
  const visible = (value: string) => ({ action: "expect_visible" as const, advances: 1, target: { text: value } });
  const url = (value: string) => ({ action: "expect_url" as const, advances: 1, url: value });

  it("ignores accents, case and punctuation", () => {
    const haystack = expected("El carrito muestra: ¡Pedido añadido!");
    expect(isCheckQuotedFrom(text("pedido anadido"), haystack)).toBe(true);
    expect(isCheckQuotedFrom(visible("CARRITO"), haystack)).toBe(true);
  });

  it("reads singular and plural alike, in English and Spanish", () => {
    expect(isCheckQuotedFrom(text("product"), expected("The products are listed"))).toBe(true);
    expect(isCheckQuotedFrom(text("productos añadidos"), expected("Se muestra el producto añadido"))).toBe(true);
    expect(isQuotedFrom("class", "the classes")).toBe(false);
    expect(isQuotedFrom("glass", "glass")).toBe(true);
  });

  it("accepts words of the check that are all in the expected result, in another order, and refuses one that is not", () => {
    const haystack = expected("The cart shows the total price of the order");
    expect(isCheckQuotedFrom(text("order total"), haystack)).toBe(true);
    expect(isCheckQuotedFrom(text("free shipping"), haystack)).toBe(false);
    expect(isCheckQuotedFrom(text("total shipping"), haystack)).toBe(false);
  });

  it("a very short word is only a match as a whole word of the text, never by itself", () => {
    expect(isCheckQuotedFrom(text("ok"), expected("The page shows ok"))).toBe(true);
    expect(isCheckQuotedFrom(text("ok"), expected("The book is shown"))).toBe(false);
  });

  it("a URL check is grounded by a word of its path", () => {
    expect(isCheckQuotedFrom(url("/inventory.html"), expected("The inventory page is shown"))).toBe(true);
    expect(isCheckQuotedFrom(url("/checkout/step-two"), expected("The inventory page is shown"))).toBe(false);
    expect(isCheckQuotedFrom(url("/"), expected("The home page"))).toBe(false);
  });

  it("is the same rule that grounds a check in the whole case, and the case without an expected result has none", () => {
    expect(refuseUngroundedCheck(visible("Products"), normalizeText("Open the products page"))).toBeUndefined();
    expect(refuseUngroundedCheck(visible("Free shipping"), normalizeText("Open the products page"))).toContain("not in the case");
    expect(expectedText(makeCase("TC-001", { expectedResult: null, missingInformation: ["Not stated."] }))).toBeUndefined();
    expect(EXPECTED_RESULT_REFUSAL("The cart total is shown")).toContain('("The cart total is shown")');
  });
});
