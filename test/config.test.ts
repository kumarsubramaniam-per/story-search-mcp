import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";

const TOKEN = "t".repeat(32);
const base = { MCP_AUTH_TOKEN: TOKEN };

function configError(fn: () => unknown): ConfigError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    return err as ConfigError;
  }
  throw new Error("expected loadConfig to throw");
}

describe("loadConfig", () => {
  it("defaults", () => {
    expect(loadConfig(base)).toEqual({
      storySearchUrl: "http://127.0.0.1:3000",
      host: "127.0.0.1",
      port: 3100,
      authToken: TOKEN,
      allowedOrigins: [],
      allowedHosts: ["127.0.0.1", "localhost", "[::1]"],
      ratePerMinute: 20,
      ratePerDay: 500,
      stateDir: "./state",
      collectionDescription: null,
    });
  });

  it("trims the collection description", () => {
    expect(loadConfig({ ...base, TOOL_COLLECTION_DESCRIPTION: "  These are sample notes.\n" }).collectionDescription).toBe(
      "These are sample notes.",
    );
    expect(loadConfig({ ...base, TOOL_COLLECTION_DESCRIPTION: "   " }).collectionDescription).toBeNull();
  });

  it("limits the collection description", () => {
    const max = "n".repeat(1000);
    expect(loadConfig({ ...base, TOOL_COLLECTION_DESCRIPTION: max }).collectionDescription).toBe(max);
    const tooLong = "sample-text-".padEnd(1001, "x");
    const err = configError(() => loadConfig({ ...base, TOOL_COLLECTION_DESCRIPTION: tooLong }));
    expect(err.variable).toBe("TOOL_COLLECTION_DESCRIPTION");
    expect(err.message).not.toContain("sample-text-");
  });

  it("normalises the API URL", () => {
    expect(loadConfig({ ...base, STORY_SEARCH_URL: "http://example.test:3000/" }).storySearchUrl).toBe(
      "http://example.test:3000",
    );
    expect(loadConfig({ ...base, STORY_SEARCH_URL: "http://example.test/api/" }).storySearchUrl).toBe(
      "http://example.test/api",
    );
  });

  it("rejects a non-http API URL", () => {
    for (const value of ["ftp://x", "not a url"]) {
      expect(configError(() => loadConfig({ ...base, STORY_SEARCH_URL: value })).variable).toBe("STORY_SEARCH_URL");
    }
  });

  it("rejects an API URL with credentials without echoing them", () => {
    for (const value of ["http://user:pw-secret@127.0.0.1:3000", "http://user-secret@127.0.0.1:3000"]) {
      const err = configError(() => loadConfig({ ...base, STORY_SEARCH_URL: value }));
      expect(err.variable).toBe("STORY_SEARCH_URL");
      expect(String(err)).not.toContain("secret");
    }
  });

  it("parses lists", () => {
    const list = " http://a.test , ,http://b.test";
    expect(loadConfig({ ...base, MCP_ALLOWED_ORIGINS: list }).allowedOrigins).toEqual([
      "http://a.test",
      "http://b.test",
    ]);
    expect(loadConfig({ ...base, MCP_ALLOWED_HOSTS: list }).allowedHosts).toEqual(["http://a.test", "http://b.test"]);
    expect(loadConfig({ ...base, MCP_ALLOWED_ORIGINS: "" }).allowedOrigins).toEqual([]);
    expect(loadConfig({ ...base, MCP_ALLOWED_HOSTS: "" }).allowedHosts).toEqual(["127.0.0.1", "localhost", "[::1]"]);
  });

  it("requires a token", () => {
    for (const env of [{}, { MCP_AUTH_TOKEN: "short" }, { MCP_AUTH_TOKEN: " " + "t".repeat(31) }]) {
      expect(configError(() => loadConfig(env)).variable).toBe("MCP_AUTH_TOKEN");
    }
  });

  it("never echoes the token", () => {
    const secret = "secret-value-abc".padEnd(31, "x");
    const err = configError(() => loadConfig({ MCP_AUTH_TOKEN: secret }));
    expect(err.message).not.toContain("secret-value-abc");
    expect(String(err)).not.toContain("secret-value-abc");
  });

  it("validates numbers", () => {
    const bad: Array<[string, string]> = [
      ["MCP_PORT", "0"],
      ["MCP_PORT", "70000"],
      ["MCP_PORT", "3.5"],
      ["RATE_LIMIT_PER_MINUTE", "-1"],
      ["RATE_LIMIT_PER_MINUTE", "abc"],
      ["RATE_LIMIT_PER_DAY", "-1"],
      ["RATE_LIMIT_PER_DAY", "abc"],
    ];
    for (const [variable, value] of bad) {
      expect(configError(() => loadConfig({ ...base, [variable]: value })).variable).toBe(variable);
    }
    expect(loadConfig({ ...base, RATE_LIMIT_PER_MINUTE: "0" }).ratePerMinute).toBe(0);
    expect(loadConfig({ ...base, RATE_LIMIT_PER_DAY: "0" }).ratePerDay).toBe(0);
  });

  it("messages name the variable", () => {
    const errors = [
      configError(() => loadConfig({})),
      configError(() => loadConfig({ ...base, MCP_PORT: "x" })),
      configError(() => loadConfig({ ...base, STORY_SEARCH_URL: "nope" })),
    ];
    for (const err of errors) expect(err.message).toContain(err.variable);
  });
});
