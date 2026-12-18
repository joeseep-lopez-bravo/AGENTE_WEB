/**
 * Fixtures and the scenario selector are developer tools. They exist only in a development run and only
 * when the developer opens the page with `?escenarios`. Everywhere else the interface talks to the real
 * server, so a plain `npm run dev` already behaves like the product.
 */
export function fixturesEnabled(isDevelopment: boolean, search: string): boolean {
  return isDevelopment && new URLSearchParams(search).has("escenarios");
}

/** The selector picks the fixture scenario, so it is available exactly when fixtures are in use. */
export function scenarioSelectorEnabled(isDevelopment: boolean, search: string): boolean {
  return fixturesEnabled(isDevelopment, search);
}
