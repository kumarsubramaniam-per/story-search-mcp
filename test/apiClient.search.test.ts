import { describe, expect, it } from "vitest";
import { createApiClient, StorySearchError } from "../src/apiClient.js";
import { fakeFetch, hangingFetch, json, text } from "./helpers/fakeFetch.js";

const baseUrl = "http://api.test:3000";
const body = {
  query: "a lighthouse keeper's last winter",
  k: 3,
  mode: "vector",
  view: "full",
  minScore: 0.2,
  results: [
    { chunk_id: "c-1", story_id: "s-1", title: "Sample Title", score: 0.41, text: "Made-up neutral story text." },
  ],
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

describe("search()", () => {
  it("sends only what was given", async () => {
    const fetch = fakeFetch(() => json(200, body));
    await createApiClient({ baseUrl, fetch }).search({ query: "q1" });
    const { url } = fetch.calls[0]!;
    expect(url.pathname).toBe("/search");
    expect([...url.searchParams.keys()]).toEqual(["q"]);
    expect(url.searchParams.get("q")).toBe("q1");
  });

  it("sends every option", async () => {
    const fetch = fakeFetch(() => json(200, body));
    await createApiClient({ baseUrl, fetch }).search({ query: "q1", k: 5, mode: "hybrid", view: "snippet" });
    expect(Object.fromEntries(fetch.calls[0]!.url.searchParams)).toEqual({
      q: "q1",
      k: "5",
      mode: "hybrid",
      view: "snippet",
    });
  });

  it("encodes special characters", async () => {
    const query = "rock & roll #1 50% a+b=c café 雪";
    const fetch = fakeFetch(() => json(200, body));
    await createApiClient({ baseUrl, fetch }).search({ query });
    const { url } = fetch.calls[0]!;
    expect(url.pathname).toBe("/search");
    expect(url.searchParams.get("q")).toBe(query);
  });

  it("returns the body unchanged", async () => {
    const withExtras = {
      ...body,
      future: true,
      results: [{ ...body.results[0], ranks: { vector: 2, keyword: 1 } }],
    };
    const fetch = fakeFetch(() => json(200, withExtras));
    await expect(createApiClient({ baseUrl, fetch }).search({ query: "q1" })).resolves.toEqual(withExtras);
  });

  it("empty results are fine", async () => {
    const fetch = fakeFetch(() => json(200, { ...body, results: [] }));
    await expect(createApiClient({ baseUrl, fetch }).search({ query: "q1" })).resolves.toEqual({
      ...body,
      results: [],
    });
  });

  it("bad body on 200", async () => {
    const bodies = [
      () => text(200, "<html>"),
      () => json(200, {}),
      () => json(200, { ...body, results: "none" }),
      () => json(200, null),
    ];
    for (const reply of bodies) {
      const err = await rejection(createApiClient({ baseUrl, fetch: fakeFetch(reply) }).search({ query: "q1" }));
      expect(err.kind).toBe("bad_response");
    }
  });

  it("contract error passes through", async () => {
    const message = "keyword search needs ELASTICSEARCH_URL";
    const fetch = fakeFetch(() => json(400, { error: { code: "mode_unavailable", message } }));
    const err = await rejection(createApiClient({ baseUrl, fetch }).search({ query: "q1", mode: "keyword" }));
    expect(err.kind).toBe("api_error");
    expect(err.code).toBe("mode_unavailable");
    expect(err.message).toBe(`mode_unavailable: ${message}`);
  });

  it("unreachable error never contains the query", async () => {
    const fetch = fakeFetch(() => {
      throw new TypeError("fetch failed: http://api.test:3000/search?q=secret+words");
    });
    const err = await rejection(createApiClient({ baseUrl, fetch }).search({ query: "secret words" }));
    expect(err.kind).toBe("unreachable");
    for (const rendered of [err.message, String(err), JSON.stringify(err), err.stack ?? ""]) {
      expect(rendered).not.toContain("secret");
      expect(rendered).not.toContain("q=");
    }
    expect(err.cause).toBeUndefined();
  });

  it("unreachable", async () => {
    const fetch = fakeFetch(() => {
      throw new TypeError("fetch failed");
    });
    const err = await rejection(createApiClient({ baseUrl, fetch }).search({ query: "q1" }));
    expect(err.kind).toBe("unreachable");
    expect(err.message).toBe("story-search API not reachable at http://api.test:3000; is it running?");
  });

  it("timeout", async () => {
    const err = await rejection(
      createApiClient({ baseUrl, fetch: hangingFetch(), timeoutMs: 20 }).search({ query: "q1" }),
    );
    expect(err.kind).toBe("unreachable");
  });
});
