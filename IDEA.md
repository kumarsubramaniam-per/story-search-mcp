# story-search-mcp — idea

## What
A local MCP server that lets AI agents (Claude Desktop first, also Claude Code or any
MCP client) search my private story collection as a tool. It is a thin HTTP client of
the `GET /search` endpoint of my local story-search API (sibling repo ../story-search,
running at http://127.0.0.1:3000).

## Why
Agents can find relevant stories themselves and answer with their own LLM, instead of
me copying results from the web page.

## Already decided (from story-search spec §11; don't reopen without asking)
- Separate repo; calls only the HTTP API. Never talks to Milvus, Elasticsearch or OpenAI.
- Search only: no tool for `/ask` (the calling agent has its own LLM).
- Rate limiting lives here, not in the API (each vector/hybrid search costs one paid
  embedding call; keyword is free).

## The contract it wraps (story-search spec §6 is the source of truth)
- `GET /search?q=&k=&mode=&view=`: q 1–500 chars; k 1–10 (default 3);
  mode vector|keyword|hybrid (default set by the API); view full (default) | snippet (300 chars).
- Result: {query, k, mode, view, minScore, results[{chunk_id, story_id, title, score,
  text|snippet, ranks?}]}. Scores are not comparable across modes. Empty results are normal.
- Errors: {error:{code, message}} on every route.
- `GET /health`: {ok, apiVersion (1), modes, defaultMode}. Reports configuration, not
  whether the backends are up.
- The API only accepts loopback Host headers and refuses cross-site browser requests;
  a local Node client is fine.

## Constraints
- Local only, stdio transport. Nothing listens on a network port.
- TypeScript on Node, run with tsx; ask before adding any dependency.
- Generic: nothing specific to my content in code, tool descriptions, docs or tests.
  Use made-up neutral examples.
- Private: never log or persist query or story text. Log to stderr only (stdout is the
  MCP channel). Never print secrets.
- Tests (vitest) are offline: mock fetch, never call the real API.
- Full story text goes to the calling agent's LLM provider; that is accepted, but
  `view` should stay available.

## Open questions for brainstorming
- Which agents first, and what does success look like?
- Tool names and descriptions an agent will pick correctly.
- Default k, mode and view for agents; the rate limit's numbers.
- Behaviour when the API is down or apiVersion changes.
- How to register it in Claude Desktop (config entry) and document it in the README.
