import { describe, expect, it } from "vitest";
import { ServerConfigError, loadServerConfig } from "../src/appConfig.js";

describe("QA_AGENT_EXEC_TOKEN_BUDGET (X-44)", () => {
  it("defaults to 400000", () => {
    expect(loadServerConfig({}).execTokenBudget).toBe(400_000);
  });

  it("reads a value between 10000 and 5000000", () => {
    expect(loadServerConfig({ QA_AGENT_EXEC_TOKEN_BUDGET: "10000" }).execTokenBudget).toBe(10_000);
    expect(loadServerConfig({ QA_AGENT_EXEC_TOKEN_BUDGET: "5000000" }).execTokenBudget).toBe(5_000_000);
  });

  it.each(["9999", "5000001", "abc", "1.5", "-1"])("stops the start-up for %s, naming the variable and the bounds", (value) => {
    const attempt = () => loadServerConfig({ QA_AGENT_EXEC_TOKEN_BUDGET: value });
    expect(attempt).toThrow(ServerConfigError);
    expect(attempt).toThrow(/QA_AGENT_EXEC_TOKEN_BUDGET must be an integer between 10000 and 5000000/);
  });
});

describe("QA_AGENT_EXEC_ALLOWED_HOSTS (X-24, revised)", () => {
  it("defaults to open mode with no explicit entries", () => {
    expect(loadServerConfig({}).execHostPolicy).toEqual({ open: true, hosts: [] });
  });

  it("reads a list as list mode, with ports and local entries", () => {
    const policy = loadServerConfig({ QA_AGENT_EXEC_ALLOWED_HOSTS: "www.saucedemo.com,localhost:3000" }).execHostPolicy;
    expect(policy.open).toBe(false);
    expect(policy.hosts.map((entry) => [entry.host, entry.port, entry.isLocal])).toEqual([
      ["www.saucedemo.com", undefined, false],
      ["localhost", 3000, true],
    ]);
  });

  it("reads * with explicit extras as open mode plus those extras", () => {
    const policy = loadServerConfig({ QA_AGENT_EXEC_ALLOWED_HOSTS: "*,localhost" }).execHostPolicy;
    expect(policy.open).toBe(true);
    expect(policy.hosts.map((entry) => entry.host)).toEqual(["localhost"]);
  });

  it("stops the start-up with the variable name and the entry position, never the entry", () => {
    const attempt = () => loadServerConfig({ QA_AGENT_EXEC_ALLOWED_HOSTS: "ok.test,https://user:SECRET@evil.test/" });
    expect(attempt).toThrow(ServerConfigError);
    try {
      attempt();
    } catch (error) {
      const { message } = error as Error;
      expect(message).toContain("QA_AGENT_EXEC_ALLOWED_HOSTS");
      expect(message).toContain("entry 2");
      expect(message).not.toContain("SECRET");
    }
  });
});
