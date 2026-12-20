/**
 * Public entry point of the agent package, for programs that embed it (the local server).
 * The CLI keeps importing the modules directly. Keep this surface small: everything exported
 * here is something a sibling package may depend on.
 */
export * from "./contract/index.js";
export { ConfigError, loadConfig, type AgentConfig } from "./config.js";
export { isRestrictedModel } from "./gate/index.js";
export { IcaClient, IcaError, type IcaChatRequest, type IcaChatResult, type IcaClientOptions } from "./ica/index.js";
export { renderMarkdown, reviewStory, type ChatClient, type ReviewDeps } from "./review/index.js";
export { improveStory, verifyImprovement, type OperationDeps } from "./chain/index.js";
export { analyzeTestConditions, DEFAULT_TEMPERATURE, TEMPERATURE_VARIABLE } from "./design/index.js";
export { routeKnowledge, KNOWLEDGE_VERSION, type KnowledgeRoute } from "./knowledge/index.js";
export {
  decideNextAction,
  verifyExpectation,
  buildObservation,
  looksLikeBotWall,
  looksLikeSiteError,
  BOT_WALL_NOTICE,
  SITE_ERROR_NOTICE,
  OVERLAY_NOTICE,
  MAX_CLICKABLES,
  MAX_CLICKABLE_CHARS,
  exploreSite,
  runCases,
  createRedactor,
  REDACTED,
  MIN_FREE_TEXT_LENGTH,
  RunInputError,
  exportPlaywrightSpec,
  type BrowserDriver,
  type DriverFailureKind,
  type DriverResult,
  type DriverSnapshot,
  type PerformOptions,
  type ExplorationResult,
  type ExploreOptions,
  type ObservationContext,
  type Clickable,
  type Redactor,
  type RunCasesOptions,
  type RunLimits,
  type TracedCase,
  type SpecOptions,
} from "./execution/index.js";
