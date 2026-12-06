/** Validated settings for the server, read from environment variables. */
export interface Config {
  /** Base URL of the story-search API, without a trailing slash. */
  storySearchUrl: string;
  host: string;
  port: number;
  authToken: string;
  allowedOrigins: string[];
  allowedHosts: string[];
  ratePerMinute: number;
  ratePerDay: number;
  stateDir: string;
  /** Optional text that starts the tool description: what the collection is and when to use it. */
  collectionDescription: string | null;
}

/** A setting is missing or invalid. The message names the variable and never contains a secret value. */
export class ConfigError extends Error {
  readonly variable: string;

  constructor(variable: string, problem: string) {
    super(`${variable} ${problem}`);
    this.name = "ConfigError";
    this.variable = variable;
  }
}

const DEFAULT_ALLOWED_HOSTS = ["127.0.0.1", "localhost", "[::1]"];
const MIN_TOKEN_LENGTH = 32;
const MAX_COLLECTION_DESCRIPTION = 1000;

type Env = Record<string, string | undefined>;

function parseUrl(variable: string, value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(variable, "must be an http or https URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConfigError(variable, "must be an http or https URL");
  }
  if (url.username !== "" || url.password !== "") {
    throw new ConfigError(variable, "must not contain a user name or password");
  }
  return url.href.replace(/\/+$/, "");
}

function parseInteger(env: Env, variable: string, fallback: number, min: number, max: number): number {
  const raw = env[variable];
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) throw new ConfigError(variable, `must be a whole number from ${min} to ${max}`);
  const value = Number(raw);
  if (value < min || value > max) throw new ConfigError(variable, `must be a whole number from ${min} to ${max}`);
  return value;
}

function parseList(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function parseToken(raw: string | undefined): string {
  if (raw === undefined || raw === "") throw new ConfigError("MCP_AUTH_TOKEN", "is required");
  if (raw.length < MIN_TOKEN_LENGTH || /\s/.test(raw)) {
    throw new ConfigError("MCP_AUTH_TOKEN", `must be at least ${MIN_TOKEN_LENGTH} characters with no spaces`);
  }
  return raw;
}

function parseCollectionDescription(raw: string | undefined): string | null {
  const text = (raw ?? "").trim();
  if (text === "") return null;
  if (text.length > MAX_COLLECTION_DESCRIPTION) {
    throw new ConfigError("TOOL_COLLECTION_DESCRIPTION", `must be at most ${MAX_COLLECTION_DESCRIPTION} characters`);
  }
  return text;
}

/** Turns environment variables into a validated Config. Throws ConfigError on the first invalid setting. */
export function loadConfig(env: Env): Config {
  const allowedHosts = parseList(env.MCP_ALLOWED_HOSTS);
  return {
    storySearchUrl: parseUrl("STORY_SEARCH_URL", env.STORY_SEARCH_URL ?? "http://127.0.0.1:3000"),
    host: env.MCP_HOST || "127.0.0.1",
    port: parseInteger(env, "MCP_PORT", 3100, 1, 65535),
    authToken: parseToken(env.MCP_AUTH_TOKEN),
    allowedOrigins: parseList(env.MCP_ALLOWED_ORIGINS),
    allowedHosts: allowedHosts.length > 0 ? allowedHosts : DEFAULT_ALLOWED_HOSTS,
    ratePerMinute: parseInteger(env, "RATE_LIMIT_PER_MINUTE", 20, 0, Number.MAX_SAFE_INTEGER),
    ratePerDay: parseInteger(env, "RATE_LIMIT_PER_DAY", 500, 0, Number.MAX_SAFE_INTEGER),
    stateDir: env.STATE_DIR || "./state",
    collectionDescription: parseCollectionDescription(env.TOOL_COLLECTION_DESCRIPTION),
  };
}
