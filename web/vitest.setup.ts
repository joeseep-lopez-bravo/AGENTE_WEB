import "@testing-library/jest-dom/vitest";
import * as axeMatchers from "vitest-axe/matchers";
import { cleanup, configure } from "@testing-library/react";
import { MotionGlobalConfig } from "motion/react";
import { afterEach, expect } from "vitest";

expect.extend(axeMatchers);

// The screens change inside `AnimatePresence mode="wait"`: the next screen mounts only when the exit animation of the
// previous one ends. The tests drive a fake clock and read the DOM right away, so animations finish at once here.
// This only affects the test run; the app keeps its animations (and reduced motion handling).
MotionGlobalConfig.skipAnimations = true;

// The interface exposes stable `data-test-id` attributes (W-27).
configure({ testIdAttribute: "data-test-id" });

// axe probes canvas for color-contrast; jsdom does not implement it and logs noise.
HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;

afterEach(() => {
  cleanup();
});
