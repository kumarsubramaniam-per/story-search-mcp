# story-search-mcp: design

*2026-12-05. Status: approved by the owner; milestones 1–4 built. How to set up and run it: [README](../../../README.md).*
*Contract read from github.com/kumarsubramaniam-per/story-search at commit `71d2c78` (`spec.md` §6, §8, §11).*

## Intent

The owner has a local story-search API (separate repo) that finds the best-matching chunks of a private story
collection for a search string. Today the owner copies results out of its web page into a chat. This project
lets AI agents (Claude Desktop, Claude Code, any MCP client) call that search themselves as a tool and answer
with their own model.

The API already decides which chunks are relevant; agents are expected to use what it returns as is.

## Goals

- One MCP tool that runs a story search through the API's `GET /search` and gives the agent the full text of
  each matching chunk.
- **One shared server** that several agents connect to at the same time (not a copy per agent).
- Runs on the owner's laptop for testing; can also run in a container.
- Caps paid searches **per minute** (stops a runaway agent loop) and **per day** (spend ceiling), shared by all
  agents.
- Stays up and gives agents clear tool errors when the API is down, refuses a request or changes its contract
  version.

## Non-goals (for now)

- Access from other machines. The design keeps it possible (listening address is a setting, the server can sit
  behind a reverse proxy), but HTTPS and OAuth sign-in are not built now.
- An `/ask` tool (the agent has its own model), or any other API route besides `/search` and `/health`.
- Talking to Milvus, Elasticsearch or OpenAI directly.
- A launch-per-agent (stdio) mode. See Approaches.

## Anti-goals (a failure even if it works)

- Query or story text in any log or file.
- Stories readable by anything that can reach the port without the token.
- Spend that the limits don't actually bound (for example, a restart that resets the daily count).
- Anything specific to the owner's collection in code, tool text, docs or tests. Examples use made-up neutral text.

## Constraints

- TypeScript on Node 24, run with `tsx`. Approved packages: the MCP TypeScript SDK **v2**,
  `@modelcontextprotocol/server` and `@modelcontextprotocol/node` (2.x), with `zod` (runtime); `typescript`,
  `tsx`, `vitest`, `@types/node` (dev). Anything else needs the owner's approval first.
  - Why v2 and not v1: the single `@modelcontextprotocol/sdk` package (1.x) is the maintenance line. It stops at
    the 2025-11-25 spec and has guaranteed fixes only until about 2027-01-27. v2 is the stable line, implements the
    2026-07-28 spec and pulls in far fewer packages. The owner approved the switch.
  - With TypeScript ≥ 6, `tsconfig.json` needs `"types": ["node"]` (the v2 README notes its type files reference
    `Buffer`).
- One instance at a time: "one shared server" is one process. See Rate limits for how this is enforced.
- Tests are vitest, offline: `fetch` is mocked, the real API is never called.
- Logs go to stderr only, never contain query or story text, the token or other secrets.
- The API repo is not changed from here. Its contract is read only from its GitHub repo.

## The API contract this wraps (summary of `spec.md` §6 at `71d2c78`)

- `GET /search?q=&k=&mode=&view=`
  - `q`: 1–500 characters, not blank.
  - `k`: integer 1–10, default 3.
  - `mode`: `vector`, `keyword` or `hybrid`, default set by the API.
  - `view`: `full` (default) or `snippet`.
- Response: `{query, k, mode, view, minScore, results[]}`. Each result is `{chunk_id, story_id, title, score}`
  plus `text` (full) or `snippet` (300 characters), and `ranks` in hybrid mode. Results are best first. Scores
  can't be compared across modes. Empty results are a normal answer.
- Errors on every route: `{error: {code, message}}`.
  - Codes: `invalid_request`, `mode_unavailable`, `not_found`, `forbidden_host`, `forbidden_origin`,
    `internal`.
  - While shutting down, the server answers 503 in another shape.
- `GET /health`: `{ok, apiVersion, modes: {vector, keyword, hybrid}, defaultMode}`. It reports configuration,
  not whether the backends are up.
- The API refuses any `Host` other than `127.0.0.1`, `localhost` or `[::1]` (any port), and requests a browser
  marks as cross-site. A Node client sends neither browser header.
- Cost: `vector` and `hybrid` each make one paid embedding call; `keyword` is free.

## Approaches considered

- **A. Official MCP SDK (v2), one shared HTTP server (chosen).** One process serves MCP's Streamable HTTP transport.
  Claude Code connects directly. Claude Desktop connects through the `mcp-remote` bridge, because its config file
  only launches local programs and its built-in connectors need https and go through the cloud. All agents share
  one rate budget. The trade-off is depending on the SDK, which is small in v2 (`zod`, its own `core` package,
  `hono` for Node HTTP), in exchange for not owning the protocol, sessions or spec revisions.
- **B. A plus a stdio mode** so Claude Desktop needs no bridge. Rejected: every stdio copy is its own process, so
  the per-minute limit can't see a loop running in one of them, which defeats the runaway-loop goal.
- **C. Hand-written JSON-RPC on `node:http`, no SDK.** Rejected: fewer packages, but we'd own protocol handling
  and every spec revision for what should be a thin wrapper.

The owner picked A.

## Design

### Shape

```
agent (Claude Code)  ──HTTP + token──┐
agent (Claude Desktop) → mcp-remote ─┼─► story-search-mcp ─► story-search API (GET /search, /health)
other MCP client     ──HTTP + token──┘   (127.0.0.1:3100/mcp)
```

The code splits into four modules so each can be tested on its own:

- **config**: reads and validates settings at startup.
- **API client**: `search()` and `health()` over `fetch`, mapping every failure to one error type.
- **rate limiter**: per-minute and per-day counts, the daily count saved to a file.
- **MCP server**: the tool, the HTTP listener, the token and Origin checks.

### The tool: `search_stories`

- **Inputs:**
  - `query` (string, required, 1–500 characters).
  - `k` (optional, 1–10).
  - `mode` (optional, one of the modes the API reports as set up).
  - `view` (optional, `full` or `snippet`).
  - Anything left out is not sent, so the API's own defaults apply (`k`=3, its default mode, `view=full`).
- **Description:** written for an agent to pick correctly, in generic terms. *(Added 2026-12-06.)* When `TOOL_COLLECTION_DESCRIPTION` is set, its text comes first, saying what the collection is and when to use it. Then the description says:
  - it searches the owner's private story collection and returns the best-matching passages;
  - the defaults are usually right, and the returned text is meant to be used as is;
  - an empty result means nothing matched (not an error);
  - one story can appear more than once, as separate chunks;
  - scores rank results within one search but can't be compared across modes;
  - which modes are available. Keyword is exact-word matching, vector is by meaning, hybrid combines both.
    Only keyword is free of rate limits.
- **Output:** the API's response as JSON. It goes in the tool result's text content, plus `structuredContent`
  for clients that use it. Fields are passed through as the API sends them (adding a field doesn't bump
  `apiVersion`, so unknown fields are kept, not rejected).
- **Errors:** returned as tool errors (`isError: true`) with a short message the agent can act on. The MCP
  request itself succeeds, so the agent sees the error.

### Health and contract version

- At startup the server calls `/health` once. If the API is down, the server still starts.
- The health result is cached for 60 seconds. It's refreshed on the next tool call after it expires, or after a
  failed search.
- `apiVersion` other than `1`: every search fails with a tool error naming the expected and actual version, until
  a later `/health` reports 1. The server doesn't exit.
- The tool description's list of modes comes from the cached health. If health has never succeeded, all three
  are listed and the API decides.
- *(Builder's call, settled in review.)* **If `/health` fails** (never succeeded, or a refresh fails), searches
  still go ahead. `/search` itself reports a down API. With no known `defaultMode`, a search without `mode` counts
  as paid. A **known version mismatch stays in force** until a `/health` call actually returns `apiVersion` 1: a
  failed refresh doesn't clear it. The reasoning is that a down API is visible on its own, while a changed contract
  is not.
- *(Builder's call.)* **Modes that aren't set up.** The input schema's `mode` enum is fixed at all three, because
  in stateless mode the server can't tell clients the tool list has changed. Availability is only in the
  description. If fresh cached health (under 60 s) says a requested mode isn't set up, the tool refuses it locally,
  before any counting, so it uses no rate budget. Otherwise the request goes to the API, which answers
  `mode_unavailable`.

### Errors the agent can get

| Situation | Tool error message (gist) |
|---|---|
| API not reachable, or timed out (30 s for `/search`, 5 s for `/health`) | story-search API not reachable at `<url>`; is it running? |
| API returns `{error:{code,message}}` | `<code>`: `<message>`, passed through |
| API returns any other non-2xx (such as the 503 at shutdown) | story-search API error `<status>` |
| API response isn't valid JSON or lacks `results` | unexpected response from story-search API |
| `apiVersion` ≠ 1 | story-search API contract version `<n>`, this server supports 1 |
| Rate limit hit | paid search limit reached (per minute / per day); retry after `<time>` or use `mode=keyword` |

API error messages can contain the query text. They go back to the agent that sent it, which is fine, but never
into a log.

### Rate limits

- **What counts:** a search whose effective mode is `vector` or `hybrid`. The effective mode is the `mode` input,
  or the API's `defaultMode` from cached health when it's left out. If health is unknown, the search counts as
  paid (fail safe).
- **When it counts:** before the API call, so a failed call still counts. The API may already have made the
  embedding call when it fails.
- **Per minute:** a rolling 60-second window, in memory. Default **20**.
- **Per day:** a calendar day in **UTC**, default **500**. The count is saved to a small JSON file
  (`{"date":"YYYY-MM-DD","count":N}`, numbers only) in a state directory, so a restart doesn't reset it. In a
  container the state directory is a mounted volume.
  - The file is written after each counted search: write a temp file, then rename.
  - If the file can't be read at startup, the server starts from the limit, so no paid searches until the next
    UTC day, and logs why. A missing file starts from 0.
  - If the file can't be written, the search is refused, because a ceiling it can't record would not hold.
- **Keyword** searches are not limited.
- Both limits are settings. Setting one to 0 blocks paid searches entirely; there is no "unlimited" value.
- **Concurrency:** limits are checked and counted together (no await between check and count), so parallel calls
  from several agents can't overshoot. Writes to the file are serialized.
- *(Builder's call.)* **One instance per state directory.** At startup the server takes a lock file in `STATE_DIR`
  (created with exclusive create, holding its process id). If another live process holds it, the server refuses to
  start, so two processes can't share one daily count. A stale lock from a dead process is replaced. Two instances
  with *different* state directories can't be detected; the README says to run one instance.

### HTTP server and security

- **Transport:** Streamable HTTP at `POST /mcp`. Stateless mode: a fresh SDK server and transport per request, no
  session ids, because the server keeps no per-agent state.
- **Listening address:** `127.0.0.1` by default (the MCP spec recommends loopback for local servers), port
  `3100` by default. Both are settings.
- **Token:**
  - Every request to `/mcp` must carry `Authorization: Bearer <token>`. Anything else gets 401 before the
    request reaches the MCP layer.
  - The token comes from a setting, and the server refuses to start without one (at least 32 characters).
  - Compared in constant time. Never logged.
- **Origin:** a request carrying an `Origin` header is refused with 403, unless that Origin is in an allow-list
  setting (empty by default). Agents aren't browsers and send none. The MCP spec requires this against DNS
  rebinding.
- **Host:** the SDK's DNS-rebinding protection allows only loopback Host values while the server listens on
  loopback. The allow-list is a setting for when the address changes.
- **Liveness:** `GET /healthz` answers `{ok:true}` with no token and no API call, for container health checks.
  It reveals nothing else.
- **Request size:** bodies are capped at the SDK's default limit.

### Settings

Settings come from environment variables. A `.env` file is loaded with Node's built-in `process.loadEnvFile`
when it exists. A `.env.example` lists every setting with comments.

| Variable | Default | Notes |
|---|---|---|
| `STORY_SEARCH_URL` | `http://127.0.0.1:3000` | Base URL of the API |
| `MCP_HOST` | `127.0.0.1` | Listening address |
| `MCP_PORT` | `3100` | |
| `MCP_AUTH_TOKEN` | none (required) | At least 32 characters |
| `MCP_ALLOWED_ORIGINS` | empty | Comma-separated |
| `MCP_ALLOWED_HOSTS` | loopback names | Comma-separated, Host header allow-list |
| `RATE_LIMIT_PER_MINUTE` | `20` | Paid searches, all agents together |
| `RATE_LIMIT_PER_DAY` | `500` | Paid searches per UTC day |
| `STATE_DIR` | `./state` (git-ignored) | Holds the daily counter file |
| `TOOL_COLLECTION_DESCRIPTION` | empty | *(Added 2026-12-06.)* Optional owner-written text, at most 1000 characters, that starts the tool description. Never logged. Keeps collection-specific words out of the repo. |

Invalid settings stop the server at startup with a message naming the variable. The message never includes the
value of `MCP_AUTH_TOKEN`.

### Logging

- JSON lines on stderr.
- **Events:**
  - `server_start`: address, API URL, limits; never the token.
  - `search`: effective mode, `k`, `view`, query length, result count, duration in ms, outcome (`ok` or error
    code).
  - `rate_limited`: which limit.
  - `api_unreachable`, `version_mismatch`, `state_file_error`, `server_stop`.
- Never query text, story text, titles, snippets, API error messages (they can contain the query) or the token.
- SIGINT and SIGTERM close the server cleanly.

### Deployment

- **Laptop:**
  - Start with `npm start`, which runs `tsx src/main.ts`.
  - **Claude Code:** `claude mcp add --transport http story-search http://127.0.0.1:3100/mcp --header
    "Authorization: Bearer …"`.
  - **Claude Desktop:** a `claude_desktop_config.json` entry running `npx -y mcp-remote
    http://127.0.0.1:3100/mcp --header "Authorization:${AUTH_HEADER}"`, with `"AUTH_HEADER": "Bearer <token>"`
    in that entry's `env`. There are no spaces in the `args` value: `mcp-remote` documents a Windows bug with
    spaces in `args`. This form was tested in milestone 3.
  - The README shows both, and notes that `mcp-remote` is a third-party package the owner runs on the laptop. It
    isn't a dependency of this repo.
- **Container:**
  - A `Dockerfile` on the official Node 24 slim image, running as the non-root `node` user, with `npm ci` and
    the same start command.
  - `STATE_DIR` is a volume.
  - The README shows `docker run` with the settings as `-e` variables or an `--env-file`.
  - *(As built.)* `docker run -d --name story-search-mcp --network host --env-file .env -v
    story-search-mcp-state:/app/state story-search-mcp`. The image runs `node --import tsx src/main.ts`, so node is
    pid 1 and handles SIGTERM; it has a `/healthz` health check, and `.dockerignore` keeps `.env` and `state/` out.
- **Container to API, verified in milestone 1 (see the spike findings below).** The API listens only on the laptop's `127.0.0.1` and
  refuses any `Host` that isn't a loopback name. So a container calling `http://host.docker.internal:3000` will
  probably get 403 `forbidden_host`, and may not connect at all. Node's `fetch` may not allow overriding `Host`.
  Plan:
  1. Test it.
  2. If it fails, the supported container setup is host networking (`--network host`, available in Docker
     Desktop), so that `STORY_SEARCH_URL=http://127.0.0.1:3000` works unchanged.
  3. If that also fails, document that the container must share a network namespace with the API, and raise it
     with the owner. Changing the API is the API repo's decision, not this one's.

#### Spike findings (milestone 1, 2026-12-05)

Docker Desktop 29.9.2 on macOS, `node:24-slim`, API at `71d2c78`. MCP SDK v2: `@modelcontextprotocol/server`
2.4.0 and `@modelcontextprotocol/node` 2.1.2.

- **Container to API**
  - `http://host.docker.internal:3000` gets 403 `forbidden_host`, as predicted.
  - `--network host` with `http://127.0.0.1:3000` gets 200, but only once Docker Desktop's "Enable host
    networking" (Settings → Resources → Network) is on. The owner turned it on. With it off: `ECONNREFUSED`.
  - With host networking, the laptop also reaches a server listening on `127.0.0.1` inside the container.
  - **So the supported container setup is `--network host` with the default `STORY_SEARCH_URL` and `MCP_HOST`.**
    The README must name the Docker Desktop setting.
- **Host header override (not used):** `fetch` silently drops a custom `Host` header (still 403). `node:http`
  sends it (200). This design keeps `fetch` and never overrides `Host`.
- **Claude Code over HTTP:** connects to a stateless v2 server built on `node:http` with
  `localhostHostValidation()` and `localhostOriginValidation()` from `@modelcontextprotocol/node`, and calls a
  tool. It negotiated protocol `2025-11-25` on most requests and sent one `2026-07-28` request. It also issues
  `GET /mcp`.
- **`mcp-remote` 0.17.4 (Claude Desktop's bridge):** works and calls the tool. Before connecting, it probes OAuth
  discovery paths (`/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration`, with and
  without `/mcp`).
  - Consequence for milestone 3: those paths must answer 404, not 401. A 401 on `/mcp` must not advertise
    OAuth (no `WWW-Authenticate` pointing to an authorization server), so a wrong token gives a plain error
    instead of a sign-in flow. Milestone 3 tests must cover both.
- **npm 11 install scripts:** npm now blocks dependency install scripts unless approved. `esbuild` (through
  `tsx`) has a `postinstall`, which was blocked, and `tsx` still worked.

### Testing

- Offline vitest, with `fetch` mocked:
  - **API client:** success, empty results, each error code, non-JSON bodies, 503, timeouts, network errors.
  - **Rate limiter:** both windows, UTC day rollover with a fake clock, the persisted file (missing, corrupt,
    unwritable), concurrent calls.
  - **Tool:** input validation, defaults not sent, mode classification, error mapping.
  - **HTTP layer:** token missing, wrong or right; Origin; `/healthz`. Run against an in-process server on an
    ephemeral loopback port.
  - **Logs:** a test that captures stderr asserts query text and token never appear.
- Fixtures are made-up neutral text.
- Not unit-tested: `main.ts` startup and signals, and the container. Those are checked by hand against the real
  API, listed in each milestone's test plan.

## Milestones

One at a time; each stops for a summary.

1. **Project setup and API client** *(done)*: `package.json`, `tsconfig`, vitest, config module, `search()` and
   `health()` with error mapping, tests. *(Builder's call.)* It starts with a short throwaway spike of the
   container-to-API check (a plain Node `fetch` from a container, with host networking and without), because its
   result could change where the server can run. The spike also checks that a minimal v2 server over Streamable
   HTTP is accepted by Claude Code and by `mcp-remote`, which must negotiate a protocol version with a 2026-07-28
   server. If no container setup can reach the API, the work stops and the
   owner decides before going further.
2. **Rate limiter** *(done)*: per minute and per day, persisted, tests.
3. **MCP server** *(done)*: tool, Streamable HTTP, token, Origin and Host checks, `/healthz`, logging, tests; a manual run
   from Claude Code against the real API.
4. **Deployment** *(done)*: README (Claude Code and Claude Desktop setup), `.env.example`, `Dockerfile`, the
   container-to-API check above.

## Left to the builder

Also settled by the builder in review: health-cache refresh timing, retry-after wording, Host allow-list format,
dev dependencies in the image, and 405 on `GET`/`DELETE /mcp` in stateless mode.


- File layout under `src/`, test helpers, and how the fake clock is injected.
- The exact wording of the tool description and error messages, within the points above.
- How the SDK's stateless mode and DNS-rebinding options are wired, following the v2 documentation
  (ts.sdk.modelcontextprotocol.io/v2) for the version installed. Where v2 names things differently from this doc
  (such as `structuredContent` or stateless mode), follow v2 and keep the behaviour described here.
