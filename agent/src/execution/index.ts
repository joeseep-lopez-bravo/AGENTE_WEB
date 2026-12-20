export { decideNextAction } from "./decide.js";
export { verifyExpectation } from "./verify-expectation.js";
export { buildObservation, looksLikeBotWall, looksLikeSiteError, BOT_WALL_NOTICE, SITE_ERROR_NOTICE, OVERLAY_NOTICE, MAX_NAME_CHARS, MAX_CLICKABLES, MAX_CLICKABLE_CHARS, type Clickable, type ObservationContext } from "./observation.js";
export { exploreSite, type ExplorationResult, type ExploreOptions } from "./explore.js";
export { runCases, RunInputError, type RunCasesOptions, type RunLimits } from "./runner.js";
export { exportPlaywrightSpec, type TracedCase, type SpecOptions } from "./spec.js";
export { createRedactor, REDACTED, MIN_FREE_TEXT_LENGTH, type Redactor } from "./redaction.js";
export type {
  BrowserDriver,
  DriverFailureKind,
  DriverResult,
  DriverSnapshot,
  PerformOptions,
} from "./driver.js";
