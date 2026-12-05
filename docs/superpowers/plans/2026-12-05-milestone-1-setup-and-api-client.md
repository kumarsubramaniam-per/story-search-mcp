# Milestone 1: early checks, project setup and API client — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Confirm the deployment assumptions with a throwaway spike, then lay down the TypeScript project, its
settings module and a tested HTTP client for the story-search API's `GET /health` and `GET /search`.

**Architecture:** Three modules with no MCP code yet. `src/config.ts` turns environment variables into a
validated `Config`. `src/apiClient.ts` wraps `fetch` for the two routes and turns every failure into one error
type, `StorySearchError`. The MCP server (milestone 3) and the rate limiter (milestone 2) build on these.

**Tech Stack:** Node 24, TypeScript, `tsx`, vitest. Runtime packages approved but **not installed in this
milestone**: `@modelcontextprotocol/server`, `@modelcontextprotocol/node`, `zod`. The spike installs them only
in the scratchpad.

**Spec:** `docs/superpowers/specs/2026-12-05-story-search-mcp-design.md`

## Global Constraints

- Ask before installing any package not listed here. Approved: `@modelcontextprotocol/server` 2.x,
  `@modelcontextprotocol/node` 2.x, `zod` (runtime); `typescript`, `tsx`, `vitest`, `@types/node` (dev).
- Generic only: no dataset-specific words, titles, ids or text anywhere in the repo. Test fixtures use made-up
  neutral text (for example "a lighthouse keeper's last winter").
- Never log or store query or story text. Logs go to stderr. Never print `.env` or the token.
- Every logic change ships with offline vitest tests that mock `fetch`. They never call the real API.
- The API contract comes only from github.com/kumarsubramaniam-per/story-search at `71d2c78`. Never read a local
  clone of it.
- `tsconfig.json` has `"types": ["node"]`.
- The working branch is `design/mcp-server`. Commit after each task, with the `Co-Authored-By` line the session
  gives.

## Review Focus

1. **Query text with URL-special characters** (`&`, `#`, `%`, `+`, `=`, spaces, non-ASCII). The API must
   receive exactly what the agent typed. Pinned in Task 3 (`encodes special characters`).
2. **A failure message that leaks the query.** Network errors from `fetch` can embed the request URL, which
   holds `q`. Our errors must not carry it, because milestone 3 logs error kinds. Pinned in Task 3
   (`unreachable error never contains the query`).
3. **A non-2xx reply that isn't the error contract**, such as the API's 503 at shutdown (Fastify's own body) or a
   proxy's HTML. Expected: a clean `http_status` error, not a crash or `undefined: undefined`. Pinned in Task 2
   (`non-contract error body`).
4. **`STORY_SEARCH_URL` with a trailing slash or a path prefix** (`http://h:3000/`, `http://h/api`). Expected:
   `/search` and `/health` are appended correctly. Pinned in Task 1 (`normalises the API URL`) and Task 2
   (`keeps a path prefix`).
5. **A bad token setting** (missing, short, padded with spaces). Expected: the server refuses to start, and the
   message names `MCP_AUTH_TOKEN` but never contains the value. Pinned in Task 1 (`never echoes the token`).

---

### Task 0: Spike — container reachability and v2 client compatibility (throwaway)

Throwaway work. Nothing here is committed except a short findings note in the spec. Work in the session
scratchpad (`$SCRATCH` below). The story-search API must be running on the laptop at `http://127.0.0.1:3000`.

- [ ] **Step 1: Baseline from the host**

Run: `curl -s http://127.0.0.1:3000/health`
Expected: JSON with `"apiVersion":1`. If it doesn't answer, ask the owner to start the API, and stop here.

- [ ] **Step 2: Container through `host.docker.internal`**

Run:
```bash
docker run --rm node:24-slim node -e "fetch('http://host.docker.internal:3000/health').then(async r=>console.log(r.status, await r.text())).catch(e=>console.log('ERR', e.cause?.code ?? e.message))"
```
Record the result. Expected (to be confirmed): `403` with `forbidden_host`, or `ERR ECONNREFUSED`.

- [ ] **Step 3: Container with host networking**

Run the same command with `--network host` and the URL `http://127.0.0.1:3000/health`.
Record the result. On Docker Desktop, host networking may need to be enabled in Settings → Resources →
Network. If it's off, say so to the owner rather than changing their settings.

- [ ] **Step 4: Decide**

- If Step 3 returns `200`: the supported container setup is `--network host`. Go on.
- If both Step 2 and Step 3 fail: **stop the milestone** and report to the owner (spec, Deployment, item 3).

- [ ] **Step 5: Minimal v2 server in the scratchpad**

In `$SCRATCH/v2spike`:
1. `npm init -y`, then `npm i @modelcontextprotocol/server @modelcontextprotocol/node zod tsx`.
2. Write `server.ts`: a stateless Streamable HTTP server on `127.0.0.1:3199` at `/mcp`, with one tool `ping`
   that returns the text `pong`. Follow the v2 docs (ts.sdk.modelcontextprotocol.io/v2).
3. Start it in the background.

- [ ] **Step 6: Claude Code over HTTP**

Write `$SCRATCH/v2spike/http.json`:
`{"mcpServers":{"spike":{"type":"http","url":"http://127.0.0.1:3199/mcp"}}}`

Run:
`claude -p --strict-mcp-config --mcp-config $SCRATCH/v2spike/http.json --allowedTools mcp__spike__ping "Call the ping tool and print its result."`

Expected: output contains `pong`.

- [ ] **Step 7: `mcp-remote` bridge (the path Claude Desktop will use)**

`mcp-remote` is a third-party package fetched by `npx`. **Ask the owner before running it.**

Write `$SCRATCH/v2spike/bridge.json`:
`{"mcpServers":{"spike":{"command":"npx","args":["-y","mcp-remote","http://127.0.0.1:3199/mcp"]}}}`

Run the Step 6 command with this file.
Expected: output contains `pong`. Then stop the spike server.

- [ ] **Step 8: Record findings and commit**

1. Add a dated "Spike findings (milestone 1)" note at the end of the spec's Deployment section: which container
   setup reaches the API, the Docker Desktop setting it needs, the protocol version Claude Code and `mcp-remote`
   negotiated, and anything surprising.
2. If any finding contradicts the spec, stop and report to the owner before Task 1.

```bash
git add docs/superpowers/specs/2026-12-05-story-search-mcp-design.md
git commit -m "docs: record milestone 1 spike findings"
```

---

### Task 1: Project setup and settings module

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.env.example`, `src/config.ts`,
  `test/config.test.ts`
- Modify: `.gitignore` (add `state/`)

**Interfaces:**
- Produces:
  ```ts
  export interface Config {
    storySearchUrl: string;      // no trailing slash
    host: string;                // MCP_HOST
    port: number;                // MCP_PORT
    authToken: string;           // MCP_AUTH_TOKEN
    allowedOrigins: string[];    // MCP_ALLOWED_ORIGINS
    allowedHosts: string[];      // MCP_ALLOWED_HOSTS
    ratePerMinute: number;       // RATE_LIMIT_PER_MINUTE
    ratePerDay: number;          // RATE_LIMIT_PER_DAY
    stateDir: string;            // STATE_DIR
  }
  export class ConfigError extends Error { readonly variable: string }
  export function loadConfig(env: Record<string, string | undefined>): Config  // throws ConfigError
  ```

- [ ] **Step 1: Set up the project (ask before the install)**

1. Get the owner's OK, then run `npm i -D typescript tsx vitest @types/node`.
2. `package.json`: `"type": "module"`, `"private": true`, `"engines": {"node": ">=24"}`, scripts
   `"test": "vitest run"` and `"typecheck": "tsc --noEmit"`.
3. `tsconfig.json`: `strict`, `module`/`moduleResolution` `nodenext`, `target` `es2024`, `"types": ["node"]`,
   `noEmit`, include `src` and `test`.
4. `vitest.config.ts`: `test.include: ["test/**/*.test.ts"]`.

- [ ] **Step 2: Write the failing tests** in `test/config.test.ts`

`const TOKEN = "t".repeat(32)`, and `base = { MCP_AUTH_TOKEN: TOKEN }`.

- `defaults`: `loadConfig(base)` equals:
  ```ts
  { storySearchUrl: "http://127.0.0.1:3000", host: "127.0.0.1", port: 3100, authToken: TOKEN,
    allowedOrigins: [], allowedHosts: ["127.0.0.1", "localhost", "[::1]"],
    ratePerMinute: 20, ratePerDay: 500, stateDir: "./state" }
  ```
- `normalises the API URL`: `"http://example.test:3000/"` → `"http://example.test:3000"`;
  `"http://example.test/api/"` → `"http://example.test/api"`.
- `rejects a non-http API URL`: `"ftp://x"` and `"not a url"` throw `ConfigError`, with
  `variable === "STORY_SEARCH_URL"`.
- `parses lists`: `MCP_ALLOWED_ORIGINS=" http://a.test , ,http://b.test"` → `["http://a.test", "http://b.test"]`.
  The same rule applies to `MCP_ALLOWED_HOSTS`. An empty string gives `[]` for origins and the default for hosts.
- `requires a token`: missing, `"short"`, and `" " + "t".repeat(31)` each throw `ConfigError`, with
  `variable === "MCP_AUTH_TOKEN"`. Tokens are not trimmed; whitespace counts as invalid.
- `never echoes the token`: a 31-character token made of a distinctive string (`"secret-value-abc"` plus padding).
  The thrown error's `message` and `String(err)` don't contain it.
- `validates numbers`:
  - `MCP_PORT` `"0"`, `"70000"` and `"3.5"` throw.
  - `RATE_LIMIT_PER_MINUTE` `"-1"` and `"abc"` throw; `"0"` is allowed (blocks paid searches).
  - `RATE_LIMIT_PER_DAY` follows the same rules.
  - Each error names its variable.
- `messages name the variable`: every `ConfigError.message` includes its `variable`.

- [ ] **Step 3: Run and confirm failure**

Run: `npx vitest run test/config.test.ts`
Expected: FAIL (module `../src/config.js` not found).

- [ ] **Step 4: Implement `loadConfig` in `src/config.ts`**

Pure function of `env`; it does not read `process.env` or load `.env` (milestone 3 does that).
- Integers must match `/^\d+$/`.
- The URL must parse with `new URL` and have the protocol `http:` or `https:`.

- [ ] **Step 5: Run and confirm pass**

Run: `npm test && npm run typecheck`
Expected: all pass, no type errors.

- [ ] **Step 6: Add `.env.example` and update `.gitignore`**

1. `.env.example`: every variable from the spec's Settings table, each with a one-line comment and its default.
   `MCP_AUTH_TOKEN=` left empty, with a comment suggesting `openssl rand -hex 32`.
2. `.gitignore`: add `state/`.

- [ ] **Step 7: Commit**

```bash
git add package.json package-lock.json tsconfig.json vitest.config.ts .env.example .gitignore src/config.ts test/config.test.ts
git commit -m "feat: project setup and validated settings"
```

---

### Task 2: API client — error type and `health()`

**Files:**
- Create: `src/apiClient.ts`, `test/apiClient.health.test.ts`, `test/helpers/fakeFetch.ts`

**Interfaces:**
- Consumes: `Config.storySearchUrl` (Task 1), passed in as `baseUrl`.
- Produces:
  ```ts
  export type Mode = "vector" | "keyword" | "hybrid";
  export type View = "full" | "snippet";
  export interface Health {
    ok: boolean; apiVersion: number;
    modes: { vector: boolean; keyword: boolean; hybrid: boolean };
    defaultMode: Mode;
  }
  export type StorySearchErrorKind = "unreachable" | "api_error" | "http_status" | "bad_response";
  export class StorySearchError extends Error {
    readonly kind: StorySearchErrorKind;
    readonly status?: number;   // http_status, api_error
    readonly code?: string;     // api_error: the API's error.code
  }
  export interface ApiClientOptions {
    baseUrl: string;                 // no trailing slash
    fetch?: typeof globalThis.fetch; // default globalThis.fetch
    timeoutMs?: number;              // default 30000
  }
  export interface ApiClient {
    health(): Promise<Health>;
    search(params: SearchParams): Promise<SearchResponse>; // Task 3
  }
  export function createApiClient(opts: ApiClientOptions): ApiClient
  ```
  `test/helpers/fakeFetch.ts` exports `fakeFetch(handler: (url: URL, init?: RequestInit) => Response | Promise<Response>)`.
  It returns a `typeof fetch` and records calls in `.calls: { url: URL; init?: RequestInit }[]`. Task 3 reuses it.

- [ ] **Step 1: Write the failing tests** in `test/apiClient.health.test.ts`

Use `baseUrl = "http://api.test:3000"`, a `fakeFetch`, and `const healthBody = { ok: true, apiVersion: 1,
modes: { vector: true, keyword: false, hybrid: false }, defaultMode: "vector" }`.

- `returns health`: a 200 with `healthBody` resolves to `healthBody`. The request URL is exactly
  `http://api.test:3000/health`, the method is GET, and the `accept` header is `application/json`.
- `keeps a path prefix`: `baseUrl = "http://api.test/prefix"` requests `http://api.test/prefix/health`.
- `keeps extra fields`: a body with an added `extra: 1` resolves including `extra: 1`.
- `contract error`: a 403 with `{error:{code:"forbidden_host",message:"Host not allowed"}}` rejects with a
  `StorySearchError` where:
  - `kind` is `"api_error"`, `status` 403, `code` `"forbidden_host"`;
  - `message` is `"forbidden_host: Host not allowed"`.
- `non-contract error body`: rejects with `kind: "http_status"`, `status: 503` and the message
  `"story-search API error 503"`, for each of:
  - a 503 with `{statusCode:503,error:"Service Unavailable",message:"Server is closing"}`;
  - a 502 with the HTML body `<html>bad gateway</html>` (the message then says 502).
- `bad body on 200`: rejects with `kind: "bad_response"` and the message
  `"unexpected response from story-search API"`, for each of:
  - the non-JSON body `"<html>"`;
  - `{}`;
  - `healthBody` with `apiVersion: "1"`;
  - `healthBody` with `modes` missing.
- `unreachable`: when fetch rejects with `new TypeError("fetch failed")`, the client rejects with
  `kind: "unreachable"` and the message `"story-search API not reachable at http://api.test:3000; is it running?"`.
- `timeout`: with `timeoutMs: 20` and a fetch that never resolves until its `signal` aborts (then rejects with the
  abort reason), the client rejects with `kind: "unreachable"` and the same message.

- [ ] **Step 2: Run and confirm failure**

Run: `npx vitest run test/apiClient.health.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `createApiClient` with `health()` in `src/apiClient.ts`**

1. One private `request(path)` helper, shared with Task 3:
   - `fetch(baseUrl + path, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) })`.
   - Any rejection becomes `unreachable`, with no `cause` attached (Task 3 explains why).
   - Read the body as text, then `JSON.parse` it inside a try.
   - Non-2xx with `error.code` and `error.message` strings → `api_error`.
   - Any other non-2xx → `http_status`.
   - 2xx that isn't JSON → `bad_response`.
2. `health()` checks the shape: `apiVersion` is a number, `modes` an object with three booleans, `defaultMode` one
   of the three modes, `ok` a boolean. Otherwise `bad_response`.
3. `search` throws "not implemented" until Task 3.

- [ ] **Step 4: Run and confirm pass**

Run: `npm test && npm run typecheck`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/apiClient.ts test/apiClient.health.test.ts test/helpers/fakeFetch.ts
git commit -m "feat: API client health check with one error type"
```

---

### Task 3: API client — `search()`

**Files:**
- Modify: `src/apiClient.ts`
- Create: `test/apiClient.search.test.ts`

**Interfaces:**
- Consumes: `createApiClient`, `StorySearchError`, `fakeFetch` (Task 2).
- Produces:
  ```ts
  export interface SearchParams { query: string; k?: number; mode?: Mode; view?: View }
  export interface SearchResult {
    chunk_id: string; story_id: string; title: string; score: number;
    text?: string; snippet?: string; ranks?: { vector?: number; keyword?: number };
    [extra: string]: unknown;
  }
  export interface SearchResponse {
    query: string; k: number; mode: Mode; view: View; minScore: number | null;
    results: SearchResult[];
    [extra: string]: unknown;
  }
  ```
  `ApiClient.search(params)` returns the parsed body unchanged, extra fields included.

- [ ] **Step 1: Write the failing tests** in `test/apiClient.search.test.ts`

Use the fixture:
```ts
const body = { query: "a lighthouse keeper's last winter", k: 3, mode: "vector", view: "full", minScore: 0.2,
  results: [{ chunk_id: "c-1", story_id: "s-1", title: "Sample Title", score: 0.41,
              text: "Made-up neutral story text." }] };
```

- `sends only what was given`: `search({ query: "q1" })` requests a URL whose `searchParams` has exactly one key,
  `q` = `"q1"`. No `k`, `mode` or `view`.
- `sends every option`: `{ query: "q1", k: 5, mode: "hybrid", view: "snippet" }` gives the params `q=q1`, `k=5`,
  `mode=hybrid`, `view=snippet`.
- `encodes special characters`: for `query = "rock & roll #1 50% a+b=c café 雪"`, the recorded URL's
  `searchParams.get("q")` equals the query exactly, and the path is `/search`.
- `returns the body unchanged`: it resolves to `body`, plus an extra field `future: true` that is kept. A result
  that has `ranks` keeps them.
- `empty results are fine`: a body with `results: []` resolves normally.
- `bad body on 200`: rejects with `kind: "bad_response"` for each of:
  - a non-JSON body;
  - `{}`;
  - `results` that isn't an array;
  - `null`.
- `contract error passes through`: a 400 with `{error:{code:"mode_unavailable",message:"keyword search needs ELASTICSEARCH_URL"}}`
  gives `kind: "api_error"`, `code: "mode_unavailable"`, and that message prefixed with the code.
- `unreachable error never contains the query`:
  - Fetch rejects with `new TypeError("fetch failed: http://api.test:3000/search?q=secret+words")`.
  - `kind` is `"unreachable"`.
  - `message`, `String(err)`, `JSON.stringify(err)` and `err.stack` contain neither `"secret"` nor `"q="`.
  - `err.cause` is `undefined`.
- `timeout` and `unreachable` mirror the Task 2 tests for `search`.

- [ ] **Step 2: Run and confirm failure**

Run: `npx vitest run test/apiClient.search.test.ts`
Expected: FAIL ("not implemented").

- [ ] **Step 3: Implement `search()` in `src/apiClient.ts`**

1. Build the query with `URLSearchParams`, adding `k`, `mode` and `view` only when they're defined.
2. Use the shared `request` helper.
3. Validate only that the body is an object with an array `results`, then return it as is.
4. Don't re-check `q` length or `k` range: the API enforces its own limits, and milestone 3's tool schema checks
   inputs before calling.

- [ ] **Step 4: Run and confirm pass**

Run: `npm test && npm run typecheck`
Expected: all pass, including Task 1 and Task 2 tests.

- [ ] **Step 5: Commit**

```bash
git add src/apiClient.ts test/apiClient.search.test.ts
git commit -m "feat: API client search with privacy-safe errors"
```

---

### Milestone wrap-up

- [ ] Run `npm test && npm run typecheck`. Everything must pass.
- [ ] Read every string literal in `test/` and `.env.example`. Each must be made-up neutral text or a setting
      name, never a real title, id or passage. There is no word list to grep against, because the collection
      itself is never read here.
- [ ] Stop and summarise for the owner:
  - the spike findings;
  - what was built;
  - the test count;
  - anything left for milestone 2 (the rate limiter).
