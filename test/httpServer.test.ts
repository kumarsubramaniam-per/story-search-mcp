import { afterEach, describe, expect, it } from "vitest";
import { createApiClient, type Health } from "../src/apiClient.js";
import type { HealthCache, HealthSnapshot } from "../src/healthCache.js";
import type { HttpDeps } from "../src/httpServer.js";
import { fakeFetch, json, type FakeFetch } from "./helpers/fakeFetch.js";
import { callTool, rawRequest, rpc, startTestServer, type TestServer } from "./helpers/mcpClient.js";

const TOKEN = "t".repeat(40);
const auth = { authorization: `Bearer ${TOKEN}` };
const health: Health = { ok: true, apiVersion: 1, modes: { vector: true, keyword: true, hybrid: true }, defaultMode: "vector" };

function apiBody(query: string) {
  return {
    query,
    k: 3,
    mode: "vector",
    view: "full",
    minScore: null,
    results: [{ chunk_id: "c-1", story_id: "s-1", title: "Sample Title", score: 0.5, text: "Made-up neutral text." }],
  };
}

let server: TestServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

async function start(
  opts: { allowedOrigins?: string[]; reply?: (url: URL) => Response; collectionDescription?: string } = {},
) {
  const fetch: FakeFetch = fakeFetch(opts.reply ?? ((url) => json(200, apiBody(url.searchParams.get("q") ?? ""))));
  const lines: string[] = [];
  const snapshot: HealthSnapshot = { health, fresh: true, versionMismatch: null };
  const cache: HealthCache = { get: async () => snapshot, peek: () => snapshot, invalidate: () => {} };
  const log = { log: (e: object) => lines.push(JSON.stringify(e)) };
  const deps: HttpDeps = {
    config: { authToken: TOKEN, allowedHosts: ["127.0.0.1", "localhost", "[::1]"], allowedOrigins: opts.allowedOrigins ?? [] },
    tool: {
      client: createApiClient({ baseUrl: "http://api.test:3000", fetch }),
      health: cache,
      limiter: { tryAcquire: async () => ({ allowed: true as const }) },
      limits: { perMinute: 20, perDay: 500 },
      log,
      collectionDescription: opts.collectionDescription ?? null,
    },
    log,
  };
  server = await startTestServer(deps);
  return { url: server.url, port: server.port, fetch, lines };
}

describe("http server", () => {
  it("healthz needs no token", async () => {
    const { url } = await start();
    const response = await fetch(`${url}/healthz`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("discovery paths are 404", async () => {
    const { url } = await start();
    for (const path of [
      "/.well-known/oauth-authorization-server",
      "/.well-known/openid-configuration",
      "/mcp/.well-known/openid-configuration",
    ]) {
      for (const headers of [{}, auth]) {
        expect((await fetch(`${url}${path}`, { headers })).status, path).toBe(404);
      }
    }
  });

  it("missing token is 401 without OAuth", async () => {
    const { url } = await start();
    const reply = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(reply.status).toBe(401);
    expect(reply.json.error.code).toBe(-32001);
    expect(reply.headers.get("www-authenticate")).toBeNull();
  });

  it("near-miss tokens are refused", async () => {
    const { url } = await start();
    const variants: Array<Record<string, string>> = [
      { authorization: `bearer ${TOKEN}` },
      { authorization: `Bearer  ${TOKEN}` },
      { authorization: `Bearer ${TOKEN.slice(0, -1)}` },
      { authorization: `Bearer ${TOKEN}x` },
      { authorization: `Basic ${TOKEN}` },
      { "x-api-key": TOKEN },
    ];
    for (const headers of variants) {
      const reply = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" }, headers);
      expect(reply.status, JSON.stringify(headers)).toBe(401);
      expect(reply.headers.get("www-authenticate")).toBeNull();
    }
  });

  it("origin", async () => {
    const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    const refused = await start();
    expect((await rpc(refused.url, list, { ...auth, origin: "http://example.test" })).status).toBe(403);
    expect((await rpc(refused.url, list, auth)).status).toBe(200);
    await server?.close();
    const allowed = await start({ allowedOrigins: ["http://example.test"] });
    expect((await rpc(allowed.url, list, { ...auth, origin: "http://example.test" })).status).toBe(200);
  });

  it("host check", async () => {
    const { port } = await start();
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const headers = { ...auth, "content-type": "application/json", accept: "application/json, text/event-stream" };
    for (const host of ["localhost:3100", "127.0.0.1:3100", "[::1]:3100"]) {
      expect((await rawRequest(port, { headers: { ...headers, host }, body })).status, host).toBe(200);
    }
    expect((await rawRequest(port, { headers: { ...headers, host: "example.test" }, body })).status).toBe(403);
  });

  it("get and delete are 405", async () => {
    const { port } = await start();
    for (const method of ["GET", "DELETE"]) {
      const reply = await rawRequest(port, { method, headers: { ...auth, accept: "text/event-stream" } });
      expect(reply.status, method).toBe(405);
      expect(reply.headers.allow).toBe("POST");
    }
  });

  it("tools/list shows the collection description", async () => {
    const { url } = await start({ collectionDescription: "These are sample notes." });
    const reply = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" }, auth);
    expect(reply.json.result.tools[0].description.startsWith("These are sample notes. ")).toBe(true);
  });

  it("collection description is never logged", async () => {
    const { url, lines } = await start({ collectionDescription: "These are sample notes." });
    await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" }, auth);
    await callTool(url, { query: "q1" }, auth);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("\n")).not.toContain("sample notes");
  });

  it("tools/list shows the tool", async () => {
    const { url } = await start();
    const reply = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" }, auth);
    expect(reply.status).toBe(200);
    const tools = reply.json.result.tools;
    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe("search_stories");
    expect(Object.keys(tools[0].inputSchema.properties).sort()).toEqual(["k", "mode", "query", "view"]);
    expect(tools[0].inputSchema.required).toEqual(["query"]);
  });

  it("tools/call end to end", async () => {
    const { url, fetch } = await start();
    const query = "a quiet harbour at dawn";
    const reply = await callTool(url, { query }, auth);
    expect(reply.json.result.structuredContent).toEqual(apiBody(query));
    expect(fetch.calls[0]!.url.searchParams.get("q")).toBe(query);
  });

  it("invalid input is an error the agent sees", async () => {
    const { url, fetch } = await start();
    const reply = await callTool(url, { query: "" }, auth);
    const sawError = reply.json.result?.isError === true || reply.json.error !== undefined;
    expect(sawError).toBe(true);
    expect(fetch.calls).toHaveLength(0);
  });

  it("parallel calls get their own results", async () => {
    const { url } = await start();
    const queries = [1, 2, 3, 4, 5].map((n) => `alpha ${n}`);
    const replies = await Promise.all(queries.map((query) => callTool(url, { query }, auth)));
    replies.forEach((reply, i) => expect(reply.json.result.structuredContent.query).toBe(queries[i]));
  });

  it("a failure inside the handler answers 500 and is not an unhandled rejection", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const snapshotError = new Error("boom");
      server = await startTestServer({
        config: { authToken: TOKEN, allowedHosts: ["127.0.0.1"], allowedOrigins: [] },
        tool: {
          client: createApiClient({ baseUrl: "http://api.test:3000", fetch: fakeFetch(() => json(200, {})) }),
          health: {
            get: async () => ({ health: null, fresh: false, versionMismatch: null }),
            peek: () => {
              throw snapshotError;
            },
            invalidate: () => {},
          },
          limiter: { tryAcquire: async () => ({ allowed: true as const }) },
          limits: { perMinute: 1, perDay: 1 },
          log: { log: () => {} },
        },
        log: { log: () => {} },
      });
      const reply = await rpc(server.url, { jsonrpc: "2.0", id: 1, method: "tools/list" }, auth);
      expect(reply.status).toBe(500);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("logs never contain query or token", async () => {
    const query = "a lantern under the stairs";
    let fail = false;
    const { url, lines } = await start({
      reply: (u) =>
        fail
          ? json(400, { error: { code: "invalid_request", message: `bad query: ${u.searchParams.get("q")}` } })
          : json(200, apiBody(u.searchParams.get("q") ?? "")),
    });
    await callTool(url, { query }, auth);
    fail = true;
    const failed = await callTool(url, { query }, auth);
    expect(failed.json.result.isError).toBe(true);
    await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    await fetch(`${url}/nowhere`);
    const all = lines.join("\n");
    expect(lines.length).toBeGreaterThanOrEqual(4);
    expect(all).not.toContain(query);
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain("Bearer");
  });
});
