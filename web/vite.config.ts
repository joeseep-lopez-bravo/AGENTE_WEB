import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const fromHere = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// The local server (../server) serves the API. In development and in `vite preview` the browser keeps
// talking to its own origin and Vite forwards /api, so no CORS is involved anywhere.
const apiProxy = { "/api": { target: "http://127.0.0.1:8787", changeOrigin: false } };

// The contract lives in the agent package. It is shared by alias so the browser
// validates responses with the very same schemas (W-15). `zod` is pinned to this
// package's copy so a single zod instance is ever loaded.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@contract": fromHere("../agent/src/contract/index.ts"),
      // The deterministic Playwright spec exporter of the agent: pure, no Node API, built only from the contract.
      "@agent-spec": fromHere("../agent/src/execution/spec.ts"),
      zod: fromHere("./node_modules/zod"),
    },
    dedupe: ["zod", "react", "react-dom"],
  },
  server: {
    fs: { allow: [fromHere(".."), fromHere("../agent/src/contract"), fromHere("../agent/src/execution")] },
    proxy: apiProxy,
  },
  preview: {
    proxy: apiProxy,
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./vitest.setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    css: false,
  },
});
