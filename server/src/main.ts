import { existsSync } from "node:fs";
import { ConfigError, IcaClient, loadConfig, type AgentConfig } from "@hackaton/qa-agent";
import { createAgentImprove, createAgentReview, createAgentVerify } from "./agentReview.js";
import { ServerConfigError, TOKEN_BUDGET_VARIABLE, loadSelectableModels, loadServerConfig, restrictedModelsWarning, type SelectableModels, type ServerSettings } from "./appConfig.js";
import { createServer } from "./createServer.js";
import { launchChromium, systemResolver } from "./browser/launchChromium.js";
import { describeHostPolicy } from "./browser/hostGuard.js";
import { RunsService, removeStaleRunFolders } from "./runs/runsService.js";

const SHUTDOWN_GRACE_MS = 10_000;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const LOOPBACK_HOST_NAMES = ["127.0.0.1", "localhost", "[::1]"] as const;

/** Reads and validates every setting once, before listening. A bad setting stops startup with a clear message. */
function readSettings(): { settings: ServerSettings; agentConfig: AgentConfig; selectable: SelectableModels } | null {
  try {
    const agentConfig = loadConfig();
    return { settings: loadServerConfig(), agentConfig, selectable: loadSelectableModels(process.env, agentConfig.model) };
  } catch (error) {
    if (error instanceof ConfigError || error instanceof ServerConfigError) {
      // These messages name the variable that is wrong. They never contain its value or the API key.
      console.error(`Cannot start the server. ${error.name}: ${error.message}`);
      return null;
    }
    console.error("Cannot start the server: unexpected error while reading the configuration.");
    return null;
  }
}

async function main(): Promise<void> {
  const loaded = readSettings();
  if (loaded === null) {
    process.exitCode = 1;
    return;
  }
  const { settings, agentConfig, selectable } = loaded;
  if (selectable.dropped.length > 0) console.warn(restrictedModelsWarning(selectable.dropped));

  const client = new IcaClient({
    apiKey: agentConfig.apiKey,
    baseUrl: agentConfig.baseUrl,
    allowCustomHost: agentConfig.allowCustomHost,
    timeoutMs: agentConfig.timeoutMs,
  });

  const hasWebBuild = existsSync(settings.webDistDir);
  if (!hasWebBuild) {
    console.warn(`Web build not found at ${settings.webDistDir}. Serving the API only. Run "npm run build" at the repository root.`);
  }

  const agentSettings = {
    client,
    model: agentConfig.model,
    authorizedModels: agentConfig.authorizedModels,
    maxTokens: agentConfig.maxTokens,
  };

  // Folders of a run that was killed before it could clean up are removed now (X-20).
  await removeStaleRunFolders();
  const runs = new RunsService({
    allowed: settings.execHostPolicy,
    resolver: systemResolver,
    launcher: launchChromium,
    agent: agentSettings,
    tokenBudget: settings.execTokenBudget,
  });

  const app = await createServer({
    review: createAgentReview(agentSettings),
    improve: createAgentImprove(agentSettings),
    verify: createAgentVerify(agentSettings),
    runs,
    ...(settings.logFailureDetail
      ? { failureDetailLog: (detail: { path: string; code: string; message: string }) => console.error(JSON.stringify({ event: "failure_detail", ...detail })) }
      : {}),
    config: {
      model: agentConfig.model,
      selectableModels: selectable.models,
      icaTimeoutMs: agentConfig.timeoutMs,
      maxConcurrentReviews: settings.maxConcurrentReviews,
      webDistDir: hasWebBuild ? settings.webDistDir : null,
    },
    // Only on a loopback bind: with another HOST the legitimate names are unknown.
    ...(LOOPBACK_HOSTS.has(settings.host) ? { allowedHosts: LOOPBACK_HOST_NAMES } : {}),
  });

  let isShuttingDown = false;
  const shutdown = (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`Received ${signal}. Stopping reviews and runs in flight and closing the server.`);
    // A hard stop in case a connection refuses to close.
    setTimeout(() => process.exit(1), SHUTDOWN_GRACE_MS).unref();
    app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  try {
    await app.listen({ host: settings.host, port: settings.port });
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "unknown";
    console.error(`Cannot listen on ${settings.host}:${settings.port} (${code}). Change PORT or stop the other process.`);
    process.exitCode = 1;
    return;
  }

  console.log(`QA Agent server listening on http://${settings.host}:${settings.port} (model: ${agentConfig.model}).`);
  console.log(describeHostPolicy(settings.execHostPolicy));
  console.log(`Web execution token budget per run: ${settings.execTokenBudget} (${TOKEN_BUDGET_VARIABLE}).`);
  if (!LOOPBACK_HOSTS.has(settings.host)) {
    console.warn(
      `WARNING: HOST=${settings.host} exposes the server beyond this computer. It has no login: anyone who can reach it can spend ICA tokens. Use it only behind access control.`,
    );
  }
}

main().catch(() => {
  console.error("Unexpected error while starting the server.");
  process.exitCode = 1;
});
