import { describe, expect, it } from "vitest";
import { createApiClient, StorySearchError } from "../src/apiClient.js";
import { fakeFetch, hangingFetch, json, text } from "./helpers/fakeFetch.js";

const baseUrl = "http://api.test:3000";
const healthBody = {
  ok: true,
  apiVersion: 1,
  modes: { vector: true, keyword: false, hybrid: false },
  defaultMode: "vector",
};

async function rejection(promise: Promise<unknown>): Promise<StorySearchError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(StorySearchError);
    return err as StorySearchError;
  }
  throw new Error("expected a rejection");
}

describe("health()", () => {
  it("returns health", async () => {
    const fetch = fakeFetch(() => json(200, healthBody));
    await expect(createApiClient({ baseUrl, fetch }).health()).resolves.toEqual(healthBody);
    expect(fetch.calls).toHaveLength(1);
    const { url, init } = fetch.calls[0]!;
    expect(url.href).toBe("http://api.test:3000/health");
    expect(init?.method ?? "GET").toBe("GET");
    expect(new Headers(init?.headers).get("accept")).toBe("application/json");
  });

  it("keeps a path prefix", async () => {
    const fetch = fakeFetch(() => json(200, healthBody));
    await createApiClient({ baseUrl: "http://api.test/prefix", fetch }).health();
    expect(fetch.calls[0]!.url.href).toBe("http://api.test/prefix/health");
  });

  it("keeps extra fields", async () => {
    const fetch = fakeFetch(() => json(200, { ...healthBody, extra: 1 }));
    await expect(createApiClient({ baseUrl, fetch }).health()).resolves.toEqual({ ...healthBody, extra: 1 });
  });

  it("contract error", async () => {
    const fetch = fakeFetch(() => json(403, { error: { code: "forbidden_host", message: "Host not allowed" } }));
    const err = await rejection(createApiClient({ baseUrl, fetch }).health());
    expect(err.kind).toBe("api_error");
    expect(err.status).toBe(403);
    expect(err.code).toBe("forbidden_host");
    expect(err.message).toBe("forbidden_host: Host not allowed");
  });

  it("non-contract error body", async () => {
    const cases: Array<[Response, number]> = [
      [json(503, { statusCode: 503, error: "Service Unavailable", message: "Server is closing" }), 503],
      [text(502, "<html>bad gateway</html>"), 502],
    ];
    for (const [response, status] of cases) {
      const err = await rejection(createApiClient({ baseUrl, fetch: fakeFetch(() => response) }).health());
      expect(err.kind).toBe("http_status");
      expect(err.status).toBe(status);
      expect(err.message).toBe(`story-search API error ${status}`);
    }
  });

  it("reports another contract version even when the rest of the body changed", async () => {
    for (const reply of [{ apiVersion: 2 }, { ...healthBody, apiVersion: 2 }]) {
      const err = await rejection(createApiClient({ baseUrl, fetch: fakeFetch(() => json(200, reply)) }).health());
      expect(err.kind).toBe("version_mismatch");
      expect(err.apiVersion).toBe(2);
      expect(err.message).toBe("story-search API contract version 2, this server supports 1");
    }
  });

  it("bad body on 200", async () => {
    const { modes: _modes, ...withoutModes } = healthBody;
    const bodies = [
      () => text(200, "<html>"),
      () => json(200, {}),
      () => json(200, { ...healthBody, apiVersion: "1" }),
      () => json(200, withoutModes),
    ];
    for (const body of bodies) {
      const err = await rejection(createApiClient({ baseUrl, fetch: fakeFetch(body) }).health());
      expect(err.kind).toBe("bad_response");
      expect(err.message).toBe("unexpected response from story-search API");
    }
  });

  it("unreachable", async () => {
    const fetch = fakeFetch(() => {
      throw new TypeError("fetch failed");
    });
    const err = await rejection(createApiClient({ baseUrl, fetch }).health());
    expect(err.kind).toBe("unreachable");
    expect(err.message).toBe("story-search API not reachable at http://api.test:3000; is it running?");
  });

  it("health has its own short timeout", async () => {
    const started = Date.now();
    const err = await rejection(
      createApiClient({ baseUrl, fetch: hangingFetch(), timeoutMs: 30_000, healthTimeoutMs: 20 }).health(),
    );
    expect(err.kind).toBe("unreachable");
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("timeout", async () => {
    const err = await rejection(createApiClient({ baseUrl, fetch: hangingFetch(), healthTimeoutMs: 20 }).health());
    expect(err.kind).toBe("unreachable");
    expect(err.message).toBe("story-search API not reachable at http://api.test:3000; is it running?");
  });
});
