/**
 * The HTTP layer in front of the MCP transport. Order: Host check, /healthz, unknown paths (404, including OAuth
 * discovery paths), Origin, bearer token (401 without WWW-Authenticate, so clients don't start a sign-in flow),
 * method, then a fresh stateless MCP server per request.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { hostHeaderValidation, NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import type { Config } from "./config.js";
import type { Logger } from "./log.js";
import { createMcpServer } from "./mcpServer.js";
import type { SearchToolDeps } from "./searchTool.js";

export interface HttpDeps {
  config: Pick<Config, "authToken" | "allowedHosts" | "allowedOrigins">;
  tool: SearchToolDeps;
  log: Logger;
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

export function createRequestHandler(deps: HttpDeps): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const validateHost = hostHeaderValidation(deps.config.allowedHosts);
  const tokenDigest = digest(deps.config.authToken);

  function hasValidToken(req: IncomingMessage): boolean {
    const match = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "");
    return match !== null && timingSafeEqual(digest(match[1]!), tokenDigest);
  }

  return async (req, res) => {
    if (!validateHost(req, res)) {
      deps.log.log({ event: "request_refused", status: 403, reason: "host" });
      return;
    }

    const path = (req.url ?? "/").split("?")[0];
    if (req.method === "GET" && path === "/healthz") {
      sendJson(res, 200, { ok: true });
      return;
    }
    if (path !== "/mcp") {
      deps.log.log({ event: "request_refused", status: 404, reason: "not_found" });
      sendJson(res, 404, { error: "not found" });
      return;
    }

    const origin = req.headers.origin;
    if (origin !== undefined && !deps.config.allowedOrigins.includes(origin)) {
      deps.log.log({ event: "request_refused", status: 403, reason: "origin" });
      sendJson(res, 403, { jsonrpc: "2.0", error: { code: -32000, message: "origin not allowed" }, id: null });
      return;
    }

    if (!hasValidToken(req)) {
      deps.log.log({ event: "request_refused", status: 401, reason: "token" });
      sendJson(res, 401, { jsonrpc: "2.0", error: { code: -32001, message: "missing or invalid token" }, id: null });
      return;
    }

    if (req.method !== "POST") {
      deps.log.log({ event: "request_refused", status: 405, reason: "method" });
      sendJson(res, 405, { jsonrpc: "2.0", error: { code: -32000, message: "method not allowed" }, id: null }, {
        allow: "POST",
      });
      return;
    }

    // node:http ignores the handler's promise, so a rejection here would be unhandled: answer 500 instead.
    try {
      const server = createMcpServer(deps.tool);
      const transport = new NodeStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on("close", () => {
        void transport.close().catch(() => {});
        void server.close().catch(() => {});
      });
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch {
      if (!res.headersSent) {
        sendJson(res, 500, { jsonrpc: "2.0", error: { code: -32603, message: "internal error" }, id: null });
      } else {
        res.end();
      }
    }
  };
}
