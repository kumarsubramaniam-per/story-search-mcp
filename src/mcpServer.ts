/** Builds the MCP server: a fresh one per HTTP request (stateless), with search_stories registered. */
import { McpServer } from "@modelcontextprotocol/server";
import { describeTool, runSearch, searchInputSchema, TOOL_NAME, type SearchToolDeps } from "./searchTool.js";

/** A new McpServer with search_stories; its description reflects the health snapshot at this moment. */
export function createMcpServer(deps: SearchToolDeps): McpServer {
  const server = new McpServer({ name: "story-search-mcp", version: "0.1.0" });
  server.registerTool(
    TOOL_NAME,
    {
      title: "Search stories",
      description: describeTool(deps.health.peek(), deps.collectionDescription),
      inputSchema: searchInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (input) => runSearch(input, deps),
  );
  return server;
}
