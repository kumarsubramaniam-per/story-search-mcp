# story-search-mcp

A local [MCP](https://modelcontextprotocol.io) server that lets AI agents (Claude Code, Claude Desktop or any MCP
client) search a private document collection on their own. It is a thin HTTP client of the `GET /search` endpoint
of the [story-search](https://github.com/kumarsubramaniam-per/story-search) API.

It runs as **one shared server** that several agents connect to at the same time. Every agent must send a secret
token. Searches that cost money (each vector or hybrid search makes one embedding call) are capped per minute and
per day, across all agents together.

## Requirements

- Node 24 or later.
- The story-search API running, by default at `http://127.0.0.1:3000`, with its backends up.
- For the container option: Docker Desktop with host networking turned on (see [Container](#container)).

## Set up

```bash
npm ci
cp .env.example .env
```

Then set `MCP_AUTH_TOKEN` in `.env` to a long random value. To generate one:

```bash
openssl rand -hex 32
```

Every agent sends this token. Keep it out of chats, screenshots and commits; `.env` is git-ignored.

### Settings

All settings are environment variables. `.env` in the folder the server starts from is loaded automatically, and
`.env.example` lists every one.

| Variable | Default | Notes |
|---|---|---|
| `STORY_SEARCH_URL` | `http://127.0.0.1:3000` | Base URL of the story-search API. No user name or password in it. |
| `MCP_HOST` | `127.0.0.1` | Listening address. Keep loopback (see [Security](#security)). |
| `MCP_PORT` | `3100` | |
| `MCP_AUTH_TOKEN` | none (required) | At least 32 characters, no spaces. |
| `MCP_ALLOWED_ORIGINS` | empty | Comma-separated. Requests that carry an `Origin` header not in this list are refused. |
| `MCP_ALLOWED_HOSTS` | `127.0.0.1,localhost,[::1]` | Comma-separated `Host` header allow-list. |
| `RATE_LIMIT_PER_MINUTE` | `20` | Paid searches per rolling minute, all agents together. `0` blocks paid searches. |
| `RATE_LIMIT_PER_DAY` | `500` | Paid searches per UTC day. `0` blocks paid searches. |
| `STATE_DIR` | `./state` | Folder for the daily counter and the lock file. |
| `TOOL_COLLECTION_DESCRIPTION` | empty | Optional text that starts the tool description (see [Describe your collection](#describe-your-collection)). At most 1000 characters. |

An invalid setting stops the server at startup with a message naming the variable; the token's value is never
printed.

## Run

Start it **from the repo folder**, because `.env` and `./state` are read relative to where it starts:

```bash
npm start
```

It logs one JSON line to stderr when it is ready:

```
{"ts":"…","event":"server_start","host":"127.0.0.1","port":3100,"api_url":"http://127.0.0.1:3000","per_minute":20,"per_day":500}
```

Check it is up (no token needed). It answers `{"ok":true}`:

```bash
curl http://127.0.0.1:3100/healthz
```

Stop it with Ctrl-C. It logs `server_stop` and releases its lock.

## Connect Claude Code

```bash
claude mcp add --transport http story-search http://127.0.0.1:3100/mcp --header "Authorization: Bearer <your token>"
```

- `--scope local` (the default) adds it for the current project only; `--scope user` adds it everywhere.
- The token is saved in Claude Code's configuration.

## Connect Claude Desktop

Claude Desktop's config file only starts local programs, and its built-in "custom connectors" need `https` and
are reached from the cloud, so they can't see a server on your laptop. Use the
[`mcp-remote`](https://www.npmjs.com/package/mcp-remote) bridge, which Claude Desktop starts as a local program.

Edit `claude_desktop_config.json`:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`

Add an entry under `mcpServers`:

```json
{
  "mcpServers": {
    "story-search": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://127.0.0.1:3100/mcp", "--header", "Authorization:${AUTH_HEADER}"],
      "env": { "AUTH_HEADER": "Bearer <your token>" }
    }
  }
}
```

Then restart Claude Desktop.

Notes:

- `mcp-remote` is a third-party package that `npx` downloads; it is not part of this repo.
- `npx` must be on the PATH Claude Desktop sees. If the server shows as failed, use the full path to `npx`.
- The header is written as `Authorization:${AUTH_HEADER}`, without spaces, with the token in `env`. This avoids
  a known problem on Windows with spaces in `args`, and keeps the token out of the process list.
- Before connecting, `mcp-remote` checks a few sign-in (OAuth) addresses. This server answers them with 404, so
  no sign-in window opens.

## The tool: `search_stories`

| Input | Required | Values | Default |
|---|---|---|---|
| `query` | yes | 1–500 characters, not blank | |
| `k` | no | 1–10 | the API's (3) |
| `mode` | no | `vector`, `keyword`, `hybrid` | the API's default mode |
| `view` | no | `full`, `snippet` | `full` |

Inputs the agent leaves out are not sent, so the API's own defaults apply. The result is the API's response, the
matching passages with their full text by default, as JSON text and as structured content.

The tool description tells the agent what the defaults mean, that an empty result is a normal answer, that one
story can appear more than once (as separate passages), that scores can't be compared across modes, and which
modes the API has set up.

### Describe your collection

The built-in description is generic: it explains how to use the tool, not what the documents are. Agents pick
tools by their descriptions, so tell them what the collection holds and when to use it, in
`TOOL_COLLECTION_DESCRIPTION`. For example:

```
TOOL_COLLECTION_DESCRIPTION=These are a research team's meeting notes since 2024, one note per meeting. Use when asked what was decided, who owns a task, or when a topic was last discussed.
```

The text goes first in the description, before the generic guidance. It stays in your `.env`, never in the repo
or the logs. It's sent to every agent that lists the tool, and from there to the agent's model provider. Restart
the server after changing it; Claude Desktop picks it up on its next connection (restart Desktop to be sure).

**Paid and free searches.** `vector` and `hybrid` each make one embedding call and count toward the limits;
`keyword` is free and unlimited. A search with no `mode` counts as paid unless the API's default is `keyword`.

### Errors an agent can see

| Situation | Message (gist) |
|---|---|
| API not reachable, or timed out (30 s for search, 5 s for its health check) | story-search API not reachable at `<url>`; is it running? |
| The API returns an error | `<code>: <message>`, passed through (for example `internal` when its backends are down) |
| Another non-2xx reply | story-search API error `<status>` |
| A reply that isn't the expected JSON | unexpected response from story-search API |
| The API's contract version isn't 1 | story-search API contract version `<n>`, this server supports 1 |
| A mode the API hasn't set up | mode `<m>` is not set up on the story-search API; available: … |
| A limit reached | paid search limit reached (`<n>` per minute / per day); retry in `<s>` s or use mode=keyword |
| A limit set to 0 | paid searches are turned off on this server (limit is 0); use mode=keyword |
| The daily count can't be saved | search refused: the daily search count could not be saved; check STATE_DIR on the server |

## Limits and state

- **Per minute:** a rolling 60-second window, kept in memory.
- **Per day:** a calendar day in UTC. The count is saved in `STATE_DIR/daily-count.json`, which holds only a date
  and a number (`{"date":"2026-01-31","count":12}`), so a restart doesn't reset it.
- **Unreadable count file:** if the file exists but can't be read, the server starts as if the day's limit were
  reached, so a damaged file can never reset spending. Paid searches resume the next UTC day.
- **To reset the daily count:** stop the server, delete `daily-count.json`, start it again.
- **One server per state folder.** The server takes a lock file (`server.lock`) in `STATE_DIR`, and a second server
  using the same folder refuses to start. A lock left by a crashed server is replaced automatically. Two
  containers sharing one state volume can't see each other's process, so **run only one container per volume.**

## Logs and privacy

Logs are JSON lines on **stderr**. Events:

- `server_start`, `server_stop`;
- `search`: mode, `k`, `view`, query length, result count, duration and outcome;
- `rate_limited`, `api_unreachable`, `version_mismatch`, `state_file_error`;
- `request_refused`: status and reason.

Logs never contain query text, story text, titles, snippets, API error messages or the token. They hold only
lengths, counts, codes and timings. Nothing is stored except the daily count.

**What leaves your machine:** an agent sends its query here, and receives the matching passages' full text. That
text goes to the agent's own model provider (for Claude Code and Claude Desktop, Anthropic). For vector and hybrid
searches, the story-search API sends the query to its embedding provider.

## Container

The story-search API answers only to loopback host names (`127.0.0.1`, `localhost`, `[::1]`). A container
reaching your laptop through `host.docker.internal` is refused with `forbidden_host`. So the container shares the
laptop's network with **host networking**. In Docker Desktop, turn on **Settings → Resources → Network → Enable
host networking**.

Build:

```bash
docker build -t story-search-mcp .
```

Run from the repo folder, with your `.env` and a named volume for the state:

```bash
docker run -d --name story-search-mcp --network host --env-file .env \
  -v story-search-mcp-state:/app/state story-search-mcp
```

The default `STORY_SEARCH_URL` and `MCP_HOST` (both `127.0.0.1`) work as they are. Agents connect to
`http://127.0.0.1:3100/mcp` exactly as above.

Follow the JSON log lines, restart, or stop it (a stop logs `server_stop` and releases the lock):

```bash
docker logs -f story-search-mcp
docker restart story-search-mcp
docker stop story-search-mcp
```

The image runs as the non-root `node` user, has a health check on `/healthz`, and never contains `.env`; settings
come only from `--env-file` or `-e`.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Claude Desktop: "couldn't start", and its log shows `Dynamic Client Registration rejected (HTTP 404)` | The token doesn't match, and `mcp-remote` then tried an OAuth sign-in, which this server doesn't offer. Check `AUTH_HEADER` is exactly `Bearer <your token>`, with `Bearer` and one space. The server's log shows `request_refused` with reason `token`. |
| 401 `missing or invalid token` | The agent's token doesn't match `MCP_AUTH_TOKEN`, or the header isn't exactly `Authorization: Bearer <token>`. |
| 403 | The `Host` isn't in `MCP_ALLOWED_HOSTS`, or the request came from a web page (`Origin`) not in `MCP_ALLOWED_ORIGINS`. |
| "story-search API not reachable" | The API isn't running at `STORY_SEARCH_URL`. In a container: host networking is off. |
| `internal: …` from a search | The API is up but its backends aren't. Start them in the story-search repo. |
| "contract version N" | The API changed its contract. Update this server. |
| "another server … is already using the state directory" | A second server is using the same `STATE_DIR`. Stop it, or give this one another folder. |
| "cannot listen on 127.0.0.1:3100" | The port is in use. Stop the other process or set `MCP_PORT`. |
| "paid search limit reached" | Wait for the time given, or use `mode=keyword`. |
| `MCP_AUTH_TOKEN must be at least 32 characters…` | Set a longer token without spaces. |

## Development

Run the tests (vitest, offline: the API is always faked) and the type check:

```bash
npm test
npm run typecheck
```

The design is in [`docs/superpowers/specs/`](docs/superpowers/specs/2026-12-05-story-search-mcp-design.md) and
each milestone's plan in [`docs/superpowers/plans/`](docs/superpowers/plans/).

### Claude Code plugins

The project settings turn on two plugins, but Claude Code doesn't download a plugin just because a committed file
enables it. Each collaborator does this once per clone, in order:

1. Open the project in Claude Code and trust the folder. That adds the `review-gate` marketplace declared in
   `.claude/settings.json`. If it wasn't added, run `claude plugin marketplace add kumarsubramaniam-per/review-gate`.
2. Install both plugins:

   ```bash
   claude plugin install superpowers@claude-plugins-official --scope project
   claude plugin install review-gate@kumarsubramaniam-per --scope project
   ```

3. Start a new Claude Code session, or run `/reload-plugins`. Until then `/review-gate:setup` doesn't exist.
4. Run `/review-gate:setup` in the project. It installs the git pre-push hook, which refuses a push until a
   `/code-review` has passed on the commit. Git doesn't version hooks, so every clone needs this step.

Run the review on a feature branch: the gate doesn't accept a review of the default branch.

## Security

- **Network:** the server listens on `127.0.0.1` only by default. Access from other machines would need HTTPS and
  proper sign-in, which are not built; don't change `MCP_HOST` to expose it as it is.
- **Token:** every `/mcp` request needs the token. It's compared in constant time and never logged. A wrong or
  missing token gets a plain 401.
- **Origin and Host:** requests carrying an `Origin` header (that is, requests a web page in your browser makes)
  and unexpected `Host` names are refused. This protects against DNS rebinding.
- **No other routes:** only `POST /mcp` and `GET /healthz` exist; everything else is 404.
