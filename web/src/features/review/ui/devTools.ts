import { DevScenarioSelector as DevScenarioSelectorImpl } from "./DevScenarioSelector";

/**
 * The selector exists only in development builds. In production the constant is
 * `null` and the bundler drops the component with its markup.
 */
export const DevScenarioSelector = import.meta.env.DEV ? DevScenarioSelectorImpl : null;
