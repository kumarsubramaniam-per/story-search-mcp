/** Entry point: load settings, take the state lock, start the HTTP server, stop cleanly on SIGINT/SIGTERM. */
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { createApiClient } from "./apiClient.js";
import { ConfigError, loadConfig, type Config } from "./config.js";
import { createHealthCache } from "./healthCache.js";
import { createRequestHandler } from "./httpServer.js";
import { createLogger } from "./log.js";
import { createRateLimiter, type RateLimiter } from "./rateLimiter.js";
import { StateLockError } from "./stateLock.js";

function fail(message: string): never {
  process.stderr.write(`story-search-mcp: ${message}\n`);
  process.exit(1);
}

if (existsSync(".env")) process.loadEnvFile(".env");

let config: Config;
try {
  config = loadConfig(process.env);
} catch (err) {
  if (err instanceof ConfigError) fail(err.message);
  throw err;
}

const log = createLogger();

let limiter: RateLimiter;
try {
  limiter = await createRateLimiter({
    perMinute: config.ratePerMinute,
    perDay: config.ratePerDay,
    stateDir: config.stateDir,
  });
} catch (err) {
  if (err instanceof StateLockError) fail(err.message);
  fail(`cannot use the state directory ${config.stateDir} (${(err as NodeJS.ErrnoException).code ?? "error"})`);
}
if (limiter.startupWarning) log.log({ event: "state_file_error" });

const client = createApiClient({ baseUrl: config.storySearchUrl });
const health = createHealthCache({ client, log });
void health.get();

const server = createServer(
  createRequestHandler({
    config,
    tool: {
      client,
      health,
      limiter,
      limits: { perMinute: config.ratePerMinute, perDay: config.ratePerDay },
      log,
      collectionDescription: config.collectionDescription,
    },
    log,
  }),
);

server.on("error", async (err: NodeJS.ErrnoException) => {
  await limiter.close();
  fail(`cannot listen on ${config.host}:${config.port} (${err.code ?? "error"})`);
});

server.listen(config.port, config.host, () => {
  log.log({
    event: "server_start",
    host: config.host,
    port: config.port,
    api_url: config.storySearchUrl,
    per_minute: config.ratePerMinute,
    per_day: config.ratePerDay,
  });
});

let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await limiter.close();
  log.log({ event: "server_stop" });
  process.exit(0);
}

process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
