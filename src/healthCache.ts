/**
 * Cached GET /health. A failed refresh keeps the last good answer (marked not fresh). A contract-version mismatch
 * stays in force until a /health call actually reports the supported version: a down API is visible on its own,
 * a changed contract is not.
 */
import { StorySearchError, type ApiClient, type Health } from "./apiClient.js";
import type { Logger } from "./log.js";

export interface HealthSnapshot {
  /** The last successful /health, or null. */
  health: Health | null;
  /** The last attempt succeeded and is younger than the ttl. */
  fresh: boolean;
  /** apiVersion of the last known mismatch, until a /health returns the supported version. */
  versionMismatch: number | null;
}

export interface HealthCache {
  /** Refreshes if the last attempt is older than the ttl or was invalidated. Never throws. */
  get(): Promise<HealthSnapshot>;
  /** The current snapshot, without any I/O. */
  peek(): HealthSnapshot;
  /** Forces a refresh on the next get(). */
  invalidate(): void;
}

export function createHealthCache(opts: {
  client: Pick<ApiClient, "health">;
  log: Logger;
  ttlMs?: number;
  now?: () => number;
}): HealthCache {
  const ttlMs = opts.ttlMs ?? 60_000;
  const now = opts.now ?? Date.now;

  let health: Health | null = null;
  let versionMismatch: number | null = null;
  let lastAttemptAt: number | null = null;
  let lastAttemptOk = false;
  let inFlight: Promise<void> | null = null;

  function snapshot(): HealthSnapshot {
    const fresh = lastAttemptOk && lastAttemptAt !== null && now() - lastAttemptAt < ttlMs;
    return { health, fresh, versionMismatch };
  }

  async function refresh(): Promise<void> {
    try {
      health = await opts.client.health();
      versionMismatch = null;
      lastAttemptOk = true;
    } catch (err) {
      lastAttemptOk = false;
      if (err instanceof StorySearchError && err.kind === "version_mismatch" && err.apiVersion !== undefined) {
        versionMismatch = err.apiVersion;
        opts.log.log({ event: "version_mismatch", api_version: err.apiVersion });
      } else if (err instanceof StorySearchError && err.kind === "unreachable") {
        opts.log.log({ event: "api_unreachable" });
      }
    } finally {
      lastAttemptAt = now();
    }
  }

  return {
    async get() {
      const due = lastAttemptAt === null || now() - lastAttemptAt >= ttlMs;
      if (due) {
        inFlight ??= refresh().finally(() => {
          inFlight = null;
        });
      }
      if (inFlight) await inFlight;
      return snapshot();
    },
    peek: snapshot,
    invalidate() {
      lastAttemptAt = null;
    },
  };
}
