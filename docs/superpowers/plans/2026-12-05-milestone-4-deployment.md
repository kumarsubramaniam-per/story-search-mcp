# Milestone 4: deployment — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Someone with only this repo can run the server on a laptop or in a container and connect Claude Code
and Claude Desktop to it.

**Architecture:** No new logic. This milestone adds:
- a `Dockerfile` and `.dockerignore`;
- a README that is the single how-to;
- small updates to the spec (milestones marked done, deployment as built).

Each instruction in the README is checked by running it, except where running it would change the owner's own
Claude configuration; those are checked by an equivalent command.

**Tech Stack:** Docker (Docker Desktop with host networking on), Node 24 (`node:24-slim`), `tsx`.

**Spec:** `docs/superpowers/specs/2026-12-05-story-search-mcp-design.md` (sections "Deployment", "Spike findings",
"Settings", "Logging")

## Global Constraints

- **Packages:** none new.
- **Generic:** no dataset-specific words anywhere in the repo, README included. Examples use neutral text such as
  "a journey".
- **Secrets:** never print `.env` or the token. Never bake `.env` into an image (`.dockerignore` excludes it).
- **Container networking:** `--network host`, with Docker Desktop's "Enable host networking" (Settings →
  Resources → Network) turned on. Default `STORY_SEARCH_URL` and `MCP_HOST` (both `127.0.0.1`). From the spike
  findings.
- **Single instance:** one server per state directory or volume. Two containers on one volume can't see each
  other's lock (milestone 2 deferred minor), so the README must say so.
- **Start directory:** `.env` and `./state` are read relative to the directory the server starts in (milestone 3
  ruling). The README says to start from the repo folder.
- **Claude Desktop:** goes through `mcp-remote`, using `"Authorization:${AUTH_HEADER}"` in `args` and
  `"AUTH_HEADER": "Bearer <token>"` in `env`. That's the form tested in milestone 3, and it avoids the Windows
  space-in-args bug that `mcp-remote` documents.
- **Manual runs against the real API:** use `view=full` (the default). The test session reports only counts and
  modes, never result text.

## Review Focus

1. **Copy-paste correctness.** Every command and JSON block in the README works as written on macOS with zsh.
   - JSON blocks parse.
   - Placeholders are obvious (`<your token>`), and no real token appears.
   - Pinned in Task 1 Step 3 (JSON blocks parsed by a script) and in the Task 2 manual run.
2. **A stale lock after a container restart.** The new container is pid 1, and the previous lock also says 1, so
   the lock counts as stale. Expected: `docker restart` and stop/start work without hand cleanup. Pinned in
   Task 2 Step 4.
3. **`docker stop` is clean.** SIGTERM reaches node, so `server_stop` is logged, the lock is removed, and the stop
   takes well under Docker's 10 s grace. Pinned in Task 2 Step 4 (`time docker stop`).
4. **The image holds no secrets or local state.** `.env`, `state/`, `.git`, `.superpowers` and `node_modules` are
   not copied in. Pinned in Task 2 Step 3 (`docker run … ls -A /app`).
5. **Running as non-root.** The process runs as `node`, and the state volume is writable by that user. Pinned in
   Task 2 Step 3 (`id`) and Step 4 (a counted search writes `daily-count.json`).

---

### Task 1: README and spec status

**Files:**
- Create: `README.md`
- Modify: `docs/superpowers/specs/2026-12-05-story-search-mcp-design.md` (status line, milestone list, Deployment
  section to match what was built)

**README sections, in order** (wording is the builder's, within the points listed):
1. **What it is:** one paragraph, generic. A local MCP server that lets AI agents search a private document
   collection through the story-search API's `GET /search`. One shared HTTP server, token-protected, with
   per-minute and daily limits on paid searches. Link to the story-search repo on GitHub.
2. **Requirements:** Node 24+; the story-search API running (default `http://127.0.0.1:3000`); Docker Desktop for
   the container option.
3. **Set up:**
   - `npm ci`;
   - `cp .env.example .env`;
   - set `MCP_AUTH_TOKEN` (`openssl rand -hex 32`);
   - the settings table, copied from the spec's Settings table with the defaults.
4. **Run:**
   - `npm start` from the repo folder;
   - what `server_start` looks like;
   - `curl http://127.0.0.1:3100/healthz`;
   - stop with Ctrl-C.
5. **Connect Claude Code:**
   ```bash
   claude mcp add --transport http story-search http://127.0.0.1:3100/mcp --header "Authorization: Bearer <your token>"
   ```
   Note the `--scope` choices. Mention that the token ends up in Claude Code's config.
6. **Connect Claude Desktop:**
   - The `claude_desktop_config.json` path on macOS (`~/Library/Application Support/Claude/`) and on Windows
     (`%APPDATA%\Claude\`).
   - The `mcp-remote` entry: `command: "npx"`; args `["-y","mcp-remote","http://127.0.0.1:3100/mcp","--header",
     "Authorization:${AUTH_HEADER}"]`; `env: {"AUTH_HEADER": "Bearer <your token>"}`.
   - Notes:
     - `mcp-remote` is a third-party package fetched by `npx`;
     - `npx` must be on Claude Desktop's PATH;
     - restart Desktop after editing;
     - Desktop's built-in "custom connectors" can't reach a laptop-local server.
7. **The tool:** `search_stories`.
   - Its inputs and defaults.
   - Errors an agent can see (the spec's error table).
   - Which modes are paid.
8. **Limits and state:**
   - per minute and per UTC day;
   - `state/daily-count.json` (numbers only);
   - the lock and the "one instance per state directory or volume" rule;
   - how to reset the daily count (stop the server, delete the file);
   - what happens if the file is unreadable.
9. **Logs and privacy:**
   - stderr JSON lines, with the event names;
   - never query text, story text or the token;
   - the full text of results goes to the agent's model provider (accepted trade-off).
10. **Container:** the Task 2 commands. Build, run with `--network host --env-file .env -v
    story-search-mcp-state:/app/state`, stop, logs. Explain why host networking is needed (the API answers only
    on loopback names) and the Docker Desktop setting.
11. **Troubleshooting:** one line each:
    - 401: wrong or missing token;
    - 403: host or origin;
    - "not reachable": API not running;
    - `internal` from the API: its backends are down;
    - version mismatch;
    - "another server … is already using the state directory";
    - port in use;
    - rate-limit messages.
12. **Development:** `npm test`, `npm run typecheck`; tests are offline; links to the spec and plans.
13. **Security notes:**
    - listens on `127.0.0.1` only;
    - other machines need HTTPS and proper sign-in (not built);
    - origin and host checks;
    - the token is compared in constant time.

- [ ] **Step 1: Write `README.md`** with the sections above.
- [ ] **Step 2: Update the spec:**
  - status line: "approved by the owner; milestones 1–4 built";
  - mark each milestone done;
  - in Deployment, replace the predicted commands with the ones in the README;
  - point to the README for how-to.
- [ ] **Step 3: Check the README's JSON blocks parse.** Run `python3` over every ```` ```json ```` block in
  `README.md` with `json.loads`. Expected: all parse; print the count.
- [ ] **Step 4: Check the README for dataset-specific words and secrets.** Read it through: neutral examples only.
  Also run `grep -nE '[0-9a-f]{64}' README.md`. Expected: no match (no real token).
- [ ] **Step 5: Run** `npm test && npm run typecheck`. Expected: all pass (unchanged).
- [ ] **Step 6: Commit** `docs: README for setup, clients and container; mark milestones done`.

---

### Task 2: Container image and a real container run

**Files:**
- Create: `Dockerfile`, `.dockerignore`
- Modify: `README.md` (container section, if the run shows a needed change)

**`Dockerfile` decisions:**
- `FROM node:24-slim`; `WORKDIR /app`.
- `COPY package.json package-lock.json ./`, then `RUN npm ci`. Full install: `tsx` is a dev dependency and the
  spec runs with `tsx` (a builder's call settled in the design review).
- `COPY tsconfig.json ./` and `COPY src ./src`. Tests and docs are not needed at runtime.
- `RUN mkdir -p /app/state && chown node:node /app/state`, then `USER node`.
- `ENV STATE_DIR=/app/state`.
- `EXPOSE 3100` (documentation only under host networking).
- `HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:'+(process.env.MCP_PORT||3100)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"`.
- `CMD ["node", "--import", "tsx", "src/main.ts"]`. Node itself is pid 1 and gets SIGTERM directly; `main.ts`
  handles it.

**`.dockerignore`:** `.env`, `.env.*` (but not `.env.example`), `state`, `node_modules`, `.git`, `.superpowers`,
`.claude`, `test`, `docs`, `*.log`.

- [ ] **Step 1: Write `Dockerfile` and `.dockerignore`.**
- [ ] **Step 2: Build.** Run: `docker build -t story-search-mcp .` Expected: success.
- [ ] **Step 3: Inspect the image.** Run: `docker run --rm --entrypoint sh story-search-mcp -c 'id -un; ls -A /app'`.
  Expected: `node`, and exactly `node_modules package-lock.json package.json src state tsconfig.json`. No `.env`.
- [ ] **Step 4: Real run** (the story-search API and its backends must be up; the owner's `.env` from milestone 3
  provides the token):
  1. **Start:** `docker run -d --name story-search-mcp --network host --env-file .env -v
     story-search-mcp-state:/app/state story-search-mcp`. Wait for `server_start` in `docker logs`.
  2. **Checks:**
     - `curl -s http://127.0.0.1:3100/healthz` gives `{"ok":true}`;
     - a tokenless POST gives 401 with no `www-authenticate`;
     - after about 35 s, `docker inspect -f '{{.State.Health.Status}}' story-search-mcp` gives `healthy`.
  3. **Search:** a `claude -p` count-only check over HTTP (as in milestone 3), with one default search and one
     keyword search. Expected: a count and a mode for each, and `outcome: ok` in `docker logs`.
  4. **Counter written:**
     `docker exec story-search-mcp cat /app/state/daily-count.json` shows today's date and a count of at least 1.
  5. **Restart:** `docker restart story-search-mcp`. Expected:
     - `server_stop` then `server_start` in the logs;
     - no lock error;
     - the daily count kept.
  6. **Stop:** `time docker stop story-search-mcp`. Expected:
     - well under 10 s;
     - `server_stop` is the last log line;
     - `docker run --rm -v story-search-mcp-state:/s busybox ls /s` shows no `server.lock`.
  7. **Clean up:** `docker rm story-search-mcp`. Keep the volume and image. Delete the scratchpad MCP config
     files. `docker logs` must show no query text: `grep -c "a journey"` gives 0.
- [ ] **Step 5: Bring README's container section in line** with anything the run changed.
- [ ] **Step 6: Run** `npm test && npm run typecheck`. Expected: all pass.
- [ ] **Step 7: Commit** `feat: container image (node:24-slim, non-root, host networking)`.

---

### Milestone wrap-up

- [ ] Run `npm test && npm run typecheck`. Everything must pass.
- [ ] Stop and summarise for the owner:
  - what was built;
  - the run results;
  - the open items carried from milestones 1–3 (the deferred minors), as candidates for a follow-up.
