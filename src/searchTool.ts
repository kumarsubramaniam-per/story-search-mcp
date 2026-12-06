/** The search_stories tool: input schema, description and logic, independent of MCP and HTTP. */
import { z } from "zod";
import { StorySearchError, type ApiClient, type Mode, type SearchParams } from "./apiClient.js";
import type { HealthCache, HealthSnapshot } from "./healthCache.js";
import type { Logger } from "./log.js";
import type { RateLimiter } from "./rateLimiter.js";

export const TOOL_NAME = "search_stories";

const MODES = ["vector", "keyword", "hybrid"] as const;

export const searchInputSchema = z.object({
  query: z
    .string()
    .min(1)
    .max(500)
    .refine((q) => q.trim().length > 0, { message: "query must not be blank" })
    .describe("What to look for, in plain words (1–500 characters)."),
  k: z.number().int().min(1).max(10).optional().describe("How many passages to return, 1–10. Default 3."),
  mode: z.enum(MODES).optional().describe("Search method. Leave it out to use the collection's default."),
  view: z
    .enum(["full", "snippet"])
    .optional()
    .describe("full (default): each passage's whole text; snippet: its first 300 characters."),
});

export type SearchInput = z.infer<typeof searchInputSchema>;

export interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface SearchToolDeps {
  client: Pick<ApiClient, "search">;
  health: HealthCache;
  limiter: Pick<RateLimiter, "tryAcquire">;
  limits: { perMinute: number; perDay: number };
  log: Logger;
  monotonicNow?: () => number;
  /** Optional owner-written text that starts the tool description (never logged). */
  collectionDescription?: string | null;
}

const MODE_MEANINGS: Record<Mode, string> = {
  vector: "vector (by meaning; good for questions phrased in your own words)",
  keyword: "keyword (exact words; good for names and specific terms)",
  hybrid: "hybrid (combines both)",
};

function availableModes(snapshot: HealthSnapshot): Mode[] {
  const modes = snapshot.health?.modes;
  return modes ? MODES.filter((m) => modes[m]) : [...MODES];
}

export function describeTool(snapshot: HealthSnapshot, collectionDescription?: string | null): string {
  const modes = availableModes(snapshot);
  const keywordAvailable = modes.includes("keyword");
  const intro = collectionDescription
    ? [/[.!?]$/.test(collectionDescription) ? collectionDescription : `${collectionDescription}.`]
    : [];
  return [
    ...intro,
    "Search the owner's private story collection and return the best-matching passages, best first.",
    "The defaults are usually right: send just the query, and use the returned text as is to answer.",
    "An empty result list means nothing matched; it is not an error.",
    "One story can appear more than once, as separate passages.",
    "Scores rank results within one search but cannot be compared across modes.",
    `Available modes: ${modes.map((m) => MODE_MEANINGS[m]).join("; ")}.`,
    keywordAvailable
      ? "Only keyword is free of rate limits; the other modes count toward a per-minute and per-day limit."
      : "Every available mode counts toward a per-minute and per-day limit.",
  ].join(" ");
}

function errorResult(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

/** Runs one search. Never throws: every failure becomes a tool error the agent can read. */
export async function runSearch(input: SearchInput, deps: SearchToolDeps): Promise<ToolResult> {
  const monotonicNow = deps.monotonicNow ?? (() => performance.now());
  const started = monotonicNow();
  const snapshot = await deps.health.get();
  const effectiveMode: Mode | null = input.mode ?? snapshot.health?.defaultMode ?? null;

  const finish = (result: ToolResult, outcome: string, results: number | null): ToolResult => {
    deps.log.log({
      event: "search",
      mode: effectiveMode ?? "unknown",
      k: input.k ?? null,
      view: input.view ?? null,
      query_chars: input.query.length,
      results,
      ms: Math.round(monotonicNow() - started),
      outcome,
    });
    return result;
  };

  if (snapshot.versionMismatch !== null) {
    return finish(
      errorResult(`story-search API contract version ${snapshot.versionMismatch}, this server supports 1`),
      "version_mismatch",
      null,
    );
  }

  if (input.mode && snapshot.fresh && snapshot.health && !snapshot.health.modes[input.mode]) {
    const available = availableModes(snapshot).join(", ");
    return finish(
      errorResult(`mode ${input.mode} is not set up on the story-search API; available: ${available}`),
      "mode_unavailable_local",
      null,
    );
  }

  if (effectiveMode !== "keyword") {
    const acquired = await deps.limiter.tryAcquire();
    if (!acquired.allowed) {
      deps.log.log({ event: "rate_limited", limit: acquired.reason });
      const keywordHint = availableModes(snapshot).includes("keyword");
      let text: string;
      if (acquired.reason === "state_error") {
        text = "search refused: the daily search count could not be saved; check STATE_DIR on the server";
      } else if (acquired.retryAfterMs === null) {
        text = `paid searches are turned off on this server (limit is 0)${keywordHint ? "; use mode=keyword" : ""}`;
      } else {
        const limit =
          acquired.reason === "per_minute" ? `${deps.limits.perMinute} per minute` : `${deps.limits.perDay} per day`;
        const seconds = Math.ceil(acquired.retryAfterMs / 1000);
        text = `paid search limit reached (${limit}); retry in ${seconds} s${keywordHint ? " or use mode=keyword" : ""}`;
      }
      return finish(errorResult(text), "rate_limited", null);
    }
  }

  const params: SearchParams = { query: input.query };
  if (input.k !== undefined) params.k = input.k;
  if (input.mode !== undefined) params.mode = input.mode;
  if (input.view !== undefined) params.view = input.view;

  try {
    const response = await deps.client.search(params);
    return finish(
      { content: [{ type: "text", text: JSON.stringify(response) }], structuredContent: response },
      "ok",
      response.results.length,
    );
  } catch (err) {
    if (!(err instanceof StorySearchError)) return finish(errorResult("unexpected error"), "unexpected", null);
    if (err.kind === "unreachable" || err.kind === "http_status" || err.kind === "bad_response") {
      deps.health.invalidate();
    }
    const outcome = err.kind === "api_error" ? `api_error:${err.code}` : err.kind;
    return finish(errorResult(err.message), outcome, null);
  }
}
