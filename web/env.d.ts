/// <reference types="vite/client" />

import type { AxeMatchers } from "vitest-axe/matchers";

// vitest-axe still augments the legacy `Vi` namespace, so teach vitest 5 about
// `toHaveNoViolations` here.
declare module "vitest" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  interface Assertion<T = any> extends AxeMatchers {}
  interface AsymmetricMatchersContaining extends AxeMatchers {}
}
