import "@testing-library/jest-dom/vitest";
import * as axeMatchers from "vitest-axe/matchers";
import { cleanup, configure } from "@testing-library/react";
import { afterEach, expect } from "vitest";

expect.extend(axeMatchers);

// The interface exposes stable `data-test-id` attributes (W-27).
configure({ testIdAttribute: "data-test-id" });

// axe probes canvas for color-contrast; jsdom does not implement it and logs noise.
HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;

afterEach(() => {
  cleanup();
});
