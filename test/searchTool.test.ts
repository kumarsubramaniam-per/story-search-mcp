import { describe, expect, it } from "vitest";
import { createApiClient, type Health } from "../src/apiClient.js";
import type { HealthCache, HealthSnapshot } from "../src/healthCache.js";
import type { LogEvent } from "../src/log.js";
import type { AcquireResult } from "../src/rateLimiter.js";
import { describeTool, runSearch, searchInputSchema, type SearchInput, type ToolResult } from "../src/searchTool.js";
import { fakeFetch, json } from "./helpers/fakeFetch.js";

const baseUrl = "http://api.test:3000";
const healthFixture: Health = {
  ok: true,
  apiVersion: 1,
  modes: { vector: true, keyword: true, hybrid: false },
  defaultMode: "vector",
};
const body = {
  query: "a lighthouse keeper's last winter",
  k: 3,
  mode: "vector",
  view: "full",
  minScore: 0.2,
  results: [
    { chunk_id: "c-1", story_id: "s-1", title: "Sample Title", score: 0.41, text: "Made-up neutral story text." },
  ],
};

interface SetupOptions {
  snapshot?: Partial<HealthSnapshot>;
  acquire?: AcquireResult;
  reply?: () => Response;
}

function setup(opts: SetupOptions = {}) {
  const snapshot: HealthSnapshot = { health: healthFixture, fresh: true, versionMismatch: null, ...opts.snapshot };
  const fetch = fakeFetch(opts.reply ?? (() => json(200, body)));
  const events: LogEvent[] = [];
  let acquireCalls = 0;
  let invalidations = 0;
  const health: HealthCache = {
    get: async () => snapshot,
    peek: () => snapshot,
    invalidate: () => {
      invalidations += 1;
    },
  };
  const deps = {
    client: createApiClient({ baseUrl, fetch }),
    health,
    limiter: {
      tryAcquire: async () => {
        acquireCalls += 1;
        return opts.acquire ?? { allowed: true as const };
      },
    },
    limits: { perMinute: 20, perDay: 500 },
    log: { log: (e: LogEvent) => events.push(e) },
  };
  return {
    run: (input: SearchInput) => runSearch(input, deps),
    fetch,
    events,
    acquireCalls: () => acquireCalls,
    invalidations: () => invalidations,
  };
}

function errorText(result: ToolResult): string {
  expect(result.isError).toBe(true);
  return result.content[0]!.text;
}

describe("searchInputSchema", () => {
  it("schema bounds", () => {
    const bad = [
      { query: "" },
      { query: "   " },
      { query: "x".repeat(501) },
      { query: "q", k: 0 },
      { query: "q", k: 11 },
      { query: "q", k: 2.5 },
      { query: "q", mode: "fuzzy" },
      { query: "q", view: "brief" },
    ];
    for (const input of bad) expect(searchInputSchema.safeParse(input).success, JSON.stringify(input)).toBe(false);
    expect(searchInputSchema.safeParse({ query: "x".repeat(500) }).success).toBe(true);
    expect(searchInputSchema.safeParse({ query: "q", k: 10, mode: "hybrid", view: "snippet" }).success).toBe(true);
  });
});

describe("runSearch", () => {
  it("success passes the body through", async () => {
    const s = setup();
    const result = await s.run({ query: "q1" });
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.content[0]!.text)).toEqual(body);
    expect(result.structuredContent).toEqual(body);
    expect([...s.fetch.calls[0]!.url.searchParams.keys()]).toEqual(["q"]);
  });

  it("paid modes are counted, keyword is not", async () => {
    const keyword = setup();
    await keyword.run({ query: "q", mode: "keyword" });
    expect(keyword.acquireCalls()).toBe(0);

    const vector = setup();
    await vector.run({ query: "q", mode: "vector" });
    expect(vector.acquireCalls()).toBe(1);

    const keywordDefault = setup({ snapshot: { health: { ...healthFixture, defaultMode: "keyword" } } });
    await keywordDefault.run({ query: "q" });
    expect(keywordDefault.acquireCalls()).toBe(0);

    const unknown = setup({ snapshot: { health: null, fresh: false } });
    await unknown.run({ query: "q" });
    expect(unknown.acquireCalls()).toBe(1);
  });

  it("version mismatch blocks", async () => {
    const s = setup({ snapshot: { versionMismatch: 2 } });
    expect(errorText(await s.run({ query: "q" }))).toBe("story-search API contract version 2, this server supports 1");
    expect(s.fetch.calls).toHaveLength(0);
    expect(s.acquireCalls()).toBe(0);
  });

  it("unavailable mode is refused locally when fresh", async () => {
    const s = setup();
    expect(errorText(await s.run({ query: "q", mode: "hybrid" }))).toBe(
      "mode hybrid is not set up on the story-search API; available: vector, keyword",
    );
    expect(s.fetch.calls).toHaveLength(0);
    expect(s.acquireCalls()).toBe(0);

    const stale = setup({ snapshot: { fresh: false } });
    await stale.run({ query: "q", mode: "hybrid" });
    expect(stale.fetch.calls).toHaveLength(1);
  });

  it("rate limit messages", async () => {
    const cases: Array<[AcquireResult, string]> = [
      [
        { allowed: false, reason: "per_minute", retryAfterMs: 1500 },
        "paid search limit reached (20 per minute); retry in 2 s or use mode=keyword",
      ],
      [
        { allowed: false, reason: "per_day", retryAfterMs: null },
        "paid searches are turned off on this server (limit is 0); use mode=keyword",
      ],
      [
        { allowed: false, reason: "state_error" },
        "search refused: the daily search count could not be saved; check STATE_DIR on the server",
      ],
    ];
    for (const [acquire, message] of cases) {
      const s = setup({ acquire });
      expect(errorText(await s.run({ query: "q" }))).toBe(message);
      expect(s.fetch.calls).toHaveLength(0);
      expect(s.events.filter((e) => e.event === "rate_limited")).toHaveLength(1);
    }
    const noKeyword = setup({
      acquire: { allowed: false, reason: "per_day", retryAfterMs: 3_600_000 },
      snapshot: { health: { ...healthFixture, modes: { vector: true, keyword: false, hybrid: false } } },
    });
    expect(errorText(await noKeyword.run({ query: "q" }))).toBe("paid search limit reached (500 per day); retry in 3600 s");
  });

  it("api error passes through", async () => {
    const s = setup({ reply: () => json(400, { error: { code: "invalid_request", message: "q too long" } }) });
    expect(errorText(await s.run({ query: "q" }))).toBe("invalid_request: q too long");
    expect(s.events).toContainEqual(expect.objectContaining({ event: "search", outcome: "api_error:invalid_request" }));
    expect(s.invalidations()).toBe(0);
  });

  it("api down gives one clear error", async () => {
    const s = setup({
      reply: () => {
        throw new TypeError("fetch failed");
      },
    });
    expect(errorText(await s.run({ query: "q" }))).toBe(
      "story-search API not reachable at http://api.test:3000; is it running?",
    );
    expect(s.invalidations()).toBe(1);
  });

  it("search log event", async () => {
    const s = setup();
    await s.run({ query: "q12345" });
    const event = s.events.find((e) => e.event === "search");
    expect(event).toMatchObject({
      event: "search",
      mode: "vector",
      k: null,
      view: null,
      query_chars: 6,
      results: 1,
      outcome: "ok",
    });
    expect(typeof (event as { ms: unknown }).ms).toBe("number");
  });
});

describe("describeTool", () => {
  const fresh = { health: healthFixture, fresh: true, versionMismatch: null };

  it("starts with the collection description", () => {
    const text = describeTool(fresh, "These are sample notes. Use for team questions.");
    expect(text.startsWith("These are sample notes. Use for team questions. ")).toBe(true);
    expect(text).toContain("free of rate limits");
  });

  it("separates the collection description", () => {
    expect(describeTool(fresh, "These are sample notes").startsWith("These are sample notes. ")).toBe(true);
  });

  it("no collection description leaves the text unchanged", () => {
    expect(describeTool(fresh, null)).toBe(describeTool(fresh));
  });

  it("description", () => {
    const text = describeTool({ health: healthFixture, fresh: true, versionMismatch: null });
    expect(text).toContain("vector");
    expect(text).toContain("keyword");
    expect(text).toContain("free of rate limits");
    expect(text).not.toContain("hybrid");
    const all = describeTool({ health: null, fresh: false, versionMismatch: null });
    for (const mode of ["vector", "keyword", "hybrid"]) expect(all).toContain(mode);
  });
});
