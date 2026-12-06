# Milestone 3: MCP server — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One shared MCP server over Streamable HTTP exposing `search_stories`. It is protected by a token and by
Origin and Host checks, applies milestone 2's limits, keeps a health cache with contract-version checks, and
writes privacy-safe logs. It starts with `npm start`.

**Architecture:** Each module has one job, wired together in `src/main.ts`:
- `src/log.ts`: structured stderr lines, with event types that can only hold safe fields.
- `src/healthCache.ts`: cached `/health` and the version-mismatch rule.
- `src/searchTool.ts`: the tool's logic, input schema and description, independent of HTTP.
- `src/mcpServer.ts`: builds a fresh `McpServer` per request.
- `src/httpServer.ts`: `node:http` routing and checks in front of the stateless transport.

**Tech Stack:** Node 24, TypeScript, `tsx`, vitest. Runtime packages (approved in the spec):
`@modelcontextprotocol/server` 2.x, `@modelcontextprotocol/node` 2.x, `zod` 4.x.

**Spec:** `docs/superpowers/specs/2026-12-05-story-search-mcp-design.md` (sections "The tool", "Health and contract
version", "Errors the agent can get", "Rate limits", "HTTP server and security", "Logging", "Spike findings")

## Global Constraints

- **Packages:** install only `@modelcontextprotocol/server`, `@modelcontextprotocol/node` and `zod`. Nothing else.
- **Privacy:** never log query text, story text, titles, snippets, API error messages or the token. Logs are JSON
  lines on stderr only; stdout stays empty.
- **Generic:** no dataset-specific words in code, tool text, docs or tests.
- **Tests:** offline. The story-search API is always a fake `fetch` (milestone 1's `fakeFetch`). The HTTP tests
  may use real `fetch` against our own in-process server on `127.0.0.1` port 0.
- **Defaults:**
  - `k`, `mode` and `view` are not sent when the agent omits them.
  - The health cache lasts 60 s; the API timeout is 30 s (milestone 1).
  - The endpoint is `POST /mcp`; `GET /healthz` is unauthenticated and answers `{"ok":true}`.
- **Token:** every `/mcp` request needs `Authorization: Bearer <token>`, compared in constant time. Anything else
  gets 401, which must **not** carry a `WWW-Authenticate` header (spike finding: `mcp-remote` would otherwise start
  OAuth).
- **Discovery paths:** `/.well-known/*` and every other unknown path answer 404.
- **Origin:** a request with an `Origin` header is refused with 403 unless that exact origin is in
  `Config.allowedOrigins`.
- **Host:** refused with 403 unless its hostname is in `Config.allowedHosts`. Use `hostHeaderValidation` from
  `@modelcontextprotocol/node`.
- **Transport:** stateless. A new `McpServer` and a `NodeStreamableHTTPServerTransport({ sessionIdGenerator:
  undefined, enableJsonResponse: true })` per request. `GET` and `DELETE` on `/mcp` get 405 with `Allow: POST`
  (a stateless `GET` would hang open).

## Review Focus

1. **The API is down.** A tool call returns one clear "not reachable" tool error, never a crash, a JSON-RPC
   failure or a hang beyond the timeouts. The next call tries `/health` again. Pinned in Task 3 (`api down gives
   one clear error`).
2. **Near-miss Authorization headers** (lowercase `bearer`, extra spaces, a token prefix, the token plus one
   character, a token in another header). Each gets 401 with no `WWW-Authenticate`. Pinned in Task 4 (`near-miss
   tokens are refused`).
3. **Query text in logs on any path**, including an API error whose message contains the query. Never present.
   Pinned in Task 4 (`logs never contain query or token`).
4. **Several agents calling at once.** Each gets its own answer, with no cross-talk between per-request servers.
   Pinned in Task 4 (`parallel calls get their own results`).
5. **Host header variants.** `localhost:3100`, `127.0.0.1:3100` and `[::1]:3100` are accepted; `example.test` is
   refused even with a valid token. Pinned in Task 4 (`host check`).

---

### Task 1: Install runtime packages and the logger

**Files:**
- Modify: `package.json`, `package-lock.json`
- Create: `src/log.ts`, `test/log.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type LogEvent =
    | { event: "server_start"; host: string; port: number; api_url: string; per_minute: number; per_day: number }
    | { event: "server_stop" }
    | { event: "search"; mode: Mode | "unknown"; k: number | null; view: View | null; query_chars: number;
        results: number | null; ms: number; outcome: string }     // outcome: "ok", an error kind, or "api_error:<code>"
    | { event: "rate_limited"; limit: "per_minute" | "per_day" | "state_error" }
    | { event: "api_unreachable" }
    | { event: "version_mismatch"; api_version: number }
    | { event: "state_file_error" }
    | { event: "request_refused"; status: number; reason: "host" | "origin" | "token" | "method" | "not_found" };
  export interface Logger { log(e: LogEvent): void }
  /** Writes one JSON line per event: {"ts": ISO time, ...event}. Default write: process.stderr.write. */
  export function createLogger(write?: (line: string) => void, now?: () => Date): Logger
  ```
  `Mode` and `View` come from `src/apiClient.ts`.

- [ ] **Step 1: Install** `npm i @modelcontextprotocol/server @modelcontextprotocol/node zod`. Record the
  installed versions in the ledger.
- [ ] **Step 2: Write the failing test** `test/log.test.ts`:
  - `writes one JSON line per event`: with a capturing `write` and `now = () => new Date("2026-12-05T12:00:00Z")`,
    logging `{event:"rate_limited", limit:"per_day"}` writes exactly
    `{"ts":"2026-12-05T12:00:00.000Z","event":"rate_limited","limit":"per_day"}\n`.
- [ ] **Step 3: Run** `npx vitest run test/log.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 4: Implement `src/log.ts`.**
- [ ] **Step 5: Run** `npm test && npm run typecheck`. Expected: all pass.
- [ ] **Step 6: Commit** `feat: structured stderr logger with safe event types` (`package.json`, `package-lock.json`,
  `src/log.ts`, `test/log.test.ts`).

---

### Task 2: Health cache

**Files:**
- Create: `src/healthCache.ts`, `test/healthCache.test.ts`

**Interfaces:**
- Consumes: `ApiClient.health`, `Health`, `StorySearchError` (kinds include `version_mismatch` with
  `apiVersion`); `Logger`.
- Produces:
  ```ts
  export interface HealthSnapshot {
    health: Health | null;          // last successful /health, or null
    fresh: boolean;                 // last attempt succeeded and is under ttlMs old
    versionMismatch: number | null; // the apiVersion of the last known mismatch, until a /health returns 1
  }
  export interface HealthCache {
    get(): Promise<HealthSnapshot>; // refreshes if the last attempt is older than ttlMs or invalidated; never throws
    peek(): HealthSnapshot;         // no I/O
    invalidate(): void;             // forces a refresh on the next get()
  }
  export function createHealthCache(opts: {
    client: Pick<ApiClient, "health">; log: Logger; ttlMs?: number /* 60000 */; now?: () => number;
  }): HealthCache
  ```

- [ ] **Step 1: Write the failing tests** `test/healthCache.test.ts`. Use a fake `client.health` controlled per
  test, a fake clock and a capturing logger.
  - `caches for the ttl`: two `get()` calls at t=0 and t=59999 make 1 health call; at t=60000 a second call is
    made. `fresh` is true.
  - `invalidate forces a refresh`.
  - `concurrent gets share one request`: `Promise.all` of 3 `get()` makes 1 call.
  - `failure keeps last health, not fresh`: success, then (after the ttl) an `unreachable` error. `health` is still
    the first value, `fresh` is false, and one `api_unreachable` event is logged. A failed attempt also waits the
    ttl before retrying, unless invalidated.
  - `version mismatch is sticky`:
    - `health()` rejects with `version_mismatch`, `apiVersion: 2`. The snapshot has `versionMismatch: 2`, and
      `{event:"version_mismatch", api_version:2}` is logged.
    - After the ttl, `health()` rejects with `unreachable`: `versionMismatch` is still 2.
    - After the next ttl, `health()` resolves with `apiVersion` 1: `versionMismatch` is null.
  - `never throws`: when `health()` rejects with a plain `Error`, `get()` resolves with `fresh` false.
  - `peek does no I/O`: `peek()` before any `get()` is `{health:null, fresh:false, versionMismatch:null}` and makes
    no call.
- [ ] **Step 2: Run** `npx vitest run test/healthCache.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement `src/healthCache.ts`.** Keep one in-flight promise for concurrent refreshes. Never log
  error messages.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: all pass.
- [ ] **Step 5: Commit** `feat: health cache with sticky contract-version mismatch`.

---

### Task 3: The search tool's logic

**Files:**
- Create: `src/searchTool.ts`, `test/searchTool.test.ts`

**Interfaces:**
- Consumes: `ApiClient.search`, `SearchParams`, `StorySearchError`; `HealthCache`; `RateLimiter.tryAcquire`,
  `AcquireResult`; `Logger`.
- Produces:
  ```ts
  export const TOOL_NAME = "search_stories";
  export const searchInputSchema: z.ZodObject<...>;
    // query: string 1–500 chars, not blank after trim
    // k?: int 1–10; mode?: enum vector|keyword|hybrid; view?: enum full|snippet
  export type SearchInput = z.infer<typeof searchInputSchema>;
  export interface ToolResult {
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
    monotonicNow?: () => number;   // for the ms in the search log event
  }
  export function describeTool(snapshot: HealthSnapshot): string
  export function runSearch(input: SearchInput, deps: SearchToolDeps): Promise<ToolResult>   // never throws
  ```

**Flow of `runSearch`, in this order:**
1. `snap = await health.get()`.
2. **Version mismatch:** if `snap.versionMismatch !== null`, return an error with the message
   `story-search API contract version <n>, this server supports 1`. Make no search and count nothing.
3. **Effective mode:** `input.mode ?? snap.health?.defaultMode ?? null`.
4. **Unavailable mode:** if `input.mode` is set, `snap.fresh` is true and `snap.health.modes[input.mode]` is
   false, return `mode <m> is not set up on the story-search API; available: <comma list>`. Nothing is counted.
5. **Paid check:** the search is paid unless the effective mode is `"keyword"`. A `null` mode counts as paid.
   If paid, call `limiter.tryAcquire()`. On refusal, log `rate_limited` and return:
   - **per_minute or per_day:** `paid search limit reached (<n> per minute|per day); retry in <s> s`, where `<s>`
     is `ceil(retryAfterMs/1000)`. Add ` or use mode=keyword` unless the snapshot says keyword isn't available.
   - **Limit of 0** (`retryAfterMs` null): `paid searches are turned off on this server (limit is 0); use
     mode=keyword`, with the same keyword condition.
   - **state_error:** `search refused: the daily search count could not be saved; check STATE_DIR on the server`.
6. **Search:** call `client.search` with only the fields the agent gave.
   - **Success:** `content[0].text = JSON.stringify(body)`, `structuredContent = body`.
   - **`StorySearchError`:** return `err.message` as the error text. For `unreachable`, `http_status` or
     `bad_response`, also call `health.invalidate()`. Any other thrown value becomes `unexpected error`.
7. **Log** one `search` event in every case after step 1:
   - `mode`: effective mode, or `"unknown"`;
   - `k` and `view`: as given, or null;
   - `query_chars`;
   - `results`: count, or null on error;
   - `ms`;
   - `outcome`: `"ok"`, or the error kind. For an API error, `"api_error:<code>"`. For local refusals:
     `"version_mismatch"`, `"mode_unavailable_local"`, `"rate_limited"`.

**The description** (exact wording is the builder's within these points) must:
- name the tool's purpose generically: searching the owner's private story collection, returning the
  best-matching passages;
- say the defaults are usually right, and that the returned text is meant to be used as is;
- say empty results mean nothing matched;
- say one story can appear more than once;
- say scores can't be compared across modes;
- list the available modes from `snap.health.modes`, or all three when `health` is null, each with a short
  meaning, and say that only `keyword` is free of rate limits.

- [ ] **Step 1: Write the failing tests** `test/searchTool.test.ts`.
  - **Fakes:** a `fakeFetch` API through the real `createApiClient`; a stub `HealthCache` returning a set
    snapshot; a stub limiter recording calls; a capturing logger.
  - **Health fixture:** `{ok:true, apiVersion:1, modes:{vector:true, keyword:true, hybrid:false},
    defaultMode:"vector"}`, fresh.
  - `schema bounds`: `searchInputSchema.safeParse` rejects each of:
    - query `""`, `"   "` and 501 characters;
    - k `0`, `11` and `2.5`;
    - mode `"fuzzy"` and view `"brief"`.

    It accepts query of 500 characters, and `{query:"q", k:10, mode:"hybrid", view:"snippet"}`.
  - `success passes the body through`: the API body (milestone 1's neutral fixture) comes back as
    `JSON.parse(content[0].text)` and as `structuredContent`; `isError` is falsy. The request has only `q`.
  - `paid modes are counted, keyword is not`:
    - `{query, mode:"keyword"}`: no `tryAcquire` call.
    - `{query, mode:"vector"}`: 1 call.
    - `{query}` with `defaultMode:"keyword"`: 0 calls.
    - `{query}` with `health:null`: 1 call.
  - `version mismatch blocks`: with `versionMismatch: 2`, the result is an error with the exact message, and
    there is no fetch and no `tryAcquire`.
  - `unavailable mode is refused locally when fresh`: `mode:"hybrid"` gives the error
    `mode hybrid is not set up on the story-search API; available: vector, keyword`, with no fetch and no
    `tryAcquire`. With `fresh:false`, the request goes to the API.
  - `rate limit messages`:
    - `{reason:"per_minute", retryAfterMs:1500}` gives
      `paid search limit reached (20 per minute); retry in 2 s or use mode=keyword`;
    - `{reason:"per_day", retryAfterMs:null}` gives
      `paid searches are turned off on this server (limit is 0); use mode=keyword`;
    - `state_error` gives its message.

    In each case no fetch is made and one `rate_limited` event is logged. With `keyword:false` in the
    snapshot, there is no keyword suggestion.
  - `api error passes through`: a 400 `{error:{code:"invalid_request",message:"q too long"}}` gives the error text
    `invalid_request: q too long`, the log `outcome` `"api_error:invalid_request"`, and no `invalidate()`.
  - `api down gives one clear error`: with fetch rejecting, the error text is
    `story-search API not reachable at http://api.test:3000; is it running?`, `invalidate()` is called once, and
    the result is not a thrown rejection.
  - `search log event`: a success logs `{event:"search", mode:"vector", k:null, view:null, query_chars:<len>,
    results:1, outcome:"ok"}`, plus a numeric `ms`.
  - `description`: with the fixture, it contains `vector`, `keyword` and `free of rate limits`, and does not
    contain `hybrid`. With `health:null`, it contains all three modes.
- [ ] **Step 2: Run** `npx vitest run test/searchTool.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement `src/searchTool.ts`** following the flow above.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: all pass.
- [ ] **Step 5: Commit** `feat: search_stories tool logic, schema and description`.

---

### Task 4: MCP server and HTTP layer

**Files:**
- Create: `src/mcpServer.ts`, `src/httpServer.ts`, `test/httpServer.test.ts`, `test/helpers/mcpClient.ts`

**Interfaces:**
- Consumes: `TOOL_NAME`, `searchInputSchema`, `describeTool`, `runSearch`, `SearchToolDeps` (Task 3); `Config`;
  `Logger`.
- Produces:
  ```ts
  // src/mcpServer.ts
  /** A new McpServer with search_stories registered; the description is computed from deps.health.peek() now. */
  export function createMcpServer(deps: SearchToolDeps): McpServer
  // src/httpServer.ts
  export interface HttpDeps {
    config: Pick<Config, "authToken" | "allowedHosts" | "allowedOrigins">;
    tool: SearchToolDeps;
    log: Logger;
  }
  export function createRequestHandler(deps: HttpDeps): (req: IncomingMessage, res: ServerResponse) => Promise<void>
  ```
  `test/helpers/mcpClient.ts` exports `startTestServer(deps): Promise<{ url: string; close(): Promise<void> }>`.
  It listens on `127.0.0.1:0`. It also exports `callTool(url, args, headers?)` and `rpc(url, body, headers?)`, which
  POST JSON-RPC with `accept: application/json, text/event-stream` and return `{status, headers, json}`.

**Order of the request handler:**
1. **Host:** check with `hostHeaderValidation(config.allowedHosts)`. On refusal, log `request_refused` (403,
   `host`).
2. **Liveness:** `GET /healthz` answers 200 `{"ok":true}`.
3. **Unknown paths:** anything but `/mcp` (ignoring the query string) gets 404 `{"error":"not found"}`, logged as
   `not_found`.
4. **Origin:** an `Origin` header not in `allowedOrigins` gets 403, logged as `origin`.
5. **Token:**
   - The header must match `^Bearer (\S+)$`.
   - Compare `sha256(given)` with `sha256(token)` using `timingSafeEqual`.
   - Otherwise answer 401 with the JSON-RPC error `{"jsonrpc":"2.0","error":{"code":-32001,"message":"missing or
     invalid token"},"id":null}` and no `WWW-Authenticate`. Log as `token`.
6. **Method:** anything but `POST` gets 405 with `Allow: POST`, logged as `method`.
7. **MCP:** `createMcpServer(tool)` plus a new transport per request, then
   `await transport.handleRequest(req, res)`. Close the server and transport when `res` closes.

- [ ] **Step 1: Write the failing tests** `test/httpServer.test.ts`.
  - **Setup:** use the real `createMcpServer` and handler, with Task 3's fakes (a fake API fetch, a stub health
    snapshot, a stub limiter that always allows). `TOKEN = "t".repeat(40)`, `auth = {authorization: "Bearer " +
    TOKEN}`. Each test starts and closes its own server.
  - `healthz needs no token`: `GET /healthz` gives 200 `{"ok":true}`.
  - `discovery paths are 404`: `/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration` and
    `/mcp/.well-known/openid-configuration` each give 404, with or without the token.
  - `missing token is 401 without OAuth`: POST `/mcp` without auth gives 401, the body's `error.code` is -32001, and
    the response has no `www-authenticate` header.
  - `near-miss tokens are refused`: each of these gives 401 with no `www-authenticate`:
    - `bearer <T>` (lowercase scheme);
    - `Bearer  <T>` (two spaces);
    - `Bearer <T minus last char>`;
    - `Bearer <T>x`;
    - `Basic <T>`;
    - an `x-api-key: <T>` header with no `authorization`.
  - `origin`: with a valid token:
    - `Origin: http://example.test` gives 403;
    - with `allowedOrigins:["http://example.test"]`, the same request succeeds;
    - with no Origin, it succeeds.
  - `host check`: with a valid token:
    - Host `localhost:3100`, `127.0.0.1:3100` and `[::1]:3100` succeed;
    - Host `example.test` gives 403.

    Send these with `node:http` `request()`, because `fetch` drops a custom `Host` (spike finding).
  - `get and delete are 405`: with a valid token, `GET` and `DELETE /mcp` give 405 with `allow: POST`, and they
    don't hang.
  - `tools/list shows the tool`: `rpc(url, {jsonrpc:"2.0", id:1, method:"tools/list"}, auth)` lists one tool named
    `search_stories`, whose `inputSchema.properties` has `query`, `k`, `mode` and `view`, and whose `required` is
    `["query"]`.
  - `tools/call end to end`: `callTool` with `{query:"a quiet harbour at dawn"}` returns `result.structuredContent`
    equal to the fake API body, and the fake fetch saw `q` equal to that text.
  - `invalid input is an error the agent sees`: `{query:""}` gives a response with either `result.isError === true`
    or a JSON-RPC `error`. Whichever the SDK uses, record it in the ledger. The fake fetch saw no call.
  - `parallel calls get their own results`: 5 concurrent `callTool`s with queries `"alpha 1"` … `"alpha 5"`.
    - The fake API echoes `q` back as the body's `query`.
    - Each response's `structuredContent.query` equals the query it sent.
  - `logs never contain query or token`:
    - Run a success, an API error whose message includes the query (`{error:{code:"invalid_request",
      message:"bad query: <query>"}}`), a 401 and a 404.
    - Join every captured log line. It contains neither the query, nor `TOKEN`, nor `"Bearer"`.
- [ ] **Step 2: Run** `npx vitest run test/httpServer.test.ts`. Expected: FAIL (modules not found).
- [ ] **Step 3: Implement `src/mcpServer.ts` and `src/httpServer.ts`.** Register the tool with
  `server.registerTool(TOOL_NAME, { description: describeTool(deps.health.peek()), inputSchema: searchInputSchema
  }, (input) => runSearch(input, deps))`. Adapt to the v2 types as installed (record any adaptation as a ruling).
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: all pass.
- [ ] **Step 5: Commit** `feat: MCP server over Streamable HTTP with token, origin and host checks`.

---

### Task 5: Entry point and a manual run against the real API

**Files:**
- Create: `src/main.ts`
- Modify: `package.json` (add the script `"start": "tsx src/main.ts"`)

`main.ts` is not unit-tested (spec, "Testing"). It's checked by the manual run below.

**What `main.ts` does, in order:**
1. If `.env` exists, `process.loadEnvFile(".env")`.
2. `loadConfig(process.env)`. On `ConfigError`, write `story-search-mcp: <message>` to stderr and exit 1.
3. `createRateLimiter`. On `StateLockError`, write its message and exit 1. If `startupWarning` is set, log
   `state_file_error`.
4. Create the API client, the health cache and the logger. Call `health.get()` without awaiting a failure; the
   server starts either way.
5. `http.createServer(createRequestHandler(...)).listen(config.port, config.host)`. Log `server_start`. Its
   `api_url` is `config.storySearchUrl`, which can't contain credentials (milestone 1).
6. On SIGINT or SIGTERM: close the HTTP server, `limiter.close()`, log `server_stop`, exit 0.

- [ ] **Step 1: Implement `src/main.ts` and the `start` script.**
- [ ] **Step 2: Run** `npm test && npm run typecheck`. Expected: all pass (`main.ts` typechecks).
- [ ] **Step 3: Manual run (the story-search API must be up).**
  1. **Token:** if `.env` doesn't exist, create it from `.env.example` with a fresh token:
     `sed "s/^MCP_AUTH_TOKEN=.*/MCP_AUTH_TOKEN=$(openssl rand -hex 32)/" .env.example > .env`. Never print `.env`.
  2. **Start** with `npm start` in the background and wait for the `server_start` line on stderr.
  3. **Checks:**
     - `curl -s http://127.0.0.1:3100/healthz` gives `{"ok":true}`.
     - A tokenless POST gives 401 with no `www-authenticate`.
  4. **Claude Code over HTTP:**
     - Write a scratchpad config whose header is `"Authorization": "Bearer ${MCP_AUTH_TOKEN}"` (Claude Code expands
       env vars).
     - Run `claude -p` with the token exported from `.env` via `set -a; . ./.env; set +a`. Ask: "Call
       search_stories with the query 'a journey' and reply with only the number of results and the mode. Do not
       quote any result text."
     - Expected: a number and `vector`.
  5. **Through `mcp-remote`:** the same check, with
     `args: ["-y","mcp-remote","http://127.0.0.1:3100/mcp","--header","Authorization:Bearer ${MCP_AUTH_TOKEN}"]`.
  6. **Restart:** stop the server with SIGINT. Check that `server_stop` is logged and `state/server.lock` is gone.
     Delete the scratchpad config files.
- [ ] **Step 4: Commit** `feat: entry point and npm start`.

---

### Milestone wrap-up

- [ ] Run `npm test && npm run typecheck`. Everything must pass.
- [ ] Read the logger's event types. No field can hold free text from a request or from the API.
- [ ] Stop and summarise for the owner. Milestone 4 is deployment: README (Claude Code and Claude Desktop setup),
      `Dockerfile` with `--network host`, and the deferred notes (one instance per state volume; Docker Desktop's
      host-networking setting).
