/** HTTP client for the story-search API's GET /health and GET /search. */

export type Mode = "vector" | "keyword" | "hybrid";
export type View = "full" | "snippet";

const MODES: readonly string[] = ["vector", "keyword", "hybrid"];

export interface Health {
  ok: boolean;
  apiVersion: number;
  modes: { vector: boolean; keyword: boolean; hybrid: boolean };
  defaultMode: Mode;
}

export interface SearchParams {
  query: string;
  k?: number;
  mode?: Mode;
  view?: View;
}

export interface SearchResult {
  chunk_id: string;
  story_id: string;
  title: string;
  score: number;
  text?: string;
  snippet?: string;
  ranks?: { vector?: number; keyword?: number };
  [extra: string]: unknown;
}

export interface SearchResponse {
  query: string;
  k: number;
  mode: Mode;
  view: View;
  minScore: number | null;
  results: SearchResult[];
  [extra: string]: unknown;
}

export type StorySearchErrorKind = "unreachable" | "api_error" | "http_status" | "bad_response" | "version_mismatch";

/** The contract version of the story-search API this client understands. */
export const SUPPORTED_API_VERSION = 1;

/**
 * Every failure of the API client. It never carries a `cause`: errors from `fetch` can embed the request URL,
 * which holds the query text.
 */
export class StorySearchError extends Error {
  readonly kind: StorySearchErrorKind;
  readonly status?: number;
  readonly code?: string;
  /** version_mismatch: the apiVersion the API reported. */
  readonly apiVersion?: number;

  constructor(
    kind: StorySearchErrorKind,
    message: string,
    details: { status?: number; code?: string; apiVersion?: number } = {},
  ) {
    super(message);
    this.name = "StorySearchError";
    this.kind = kind;
    if (details.status !== undefined) this.status = details.status;
    if (details.code !== undefined) this.code = details.code;
    if (details.apiVersion !== undefined) this.apiVersion = details.apiVersion;
  }
}

export interface ApiClientOptions {
  /** Base URL without a trailing slash. */
  baseUrl: string;
  fetch?: typeof globalThis.fetch;
  /** Timeout for /search. Default 30000. */
  timeoutMs?: number;
  /**
   * Timeout for /health. Default 5000. Kept short because a tool call can refresh health before searching, and
   * the two waits together must stay under an MCP client's own request timeout when the API hangs.
   */
  healthTimeoutMs?: number;
}

export interface ApiClient {
  health(): Promise<Health>;
  /** Runs a search. Options left out are not sent, so the API's own defaults apply. */
  search(params: SearchParams): Promise<SearchResponse>;
}

const BAD_RESPONSE = "unexpected response from story-search API";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHealth(body: unknown): body is Health {
  if (!isObject(body)) return false;
  const { ok, apiVersion, modes, defaultMode } = body;
  return (
    typeof ok === "boolean" &&
    typeof apiVersion === "number" &&
    isObject(modes) &&
    typeof modes.vector === "boolean" &&
    typeof modes.keyword === "boolean" &&
    typeof modes.hybrid === "boolean" &&
    typeof defaultMode === "string" &&
    MODES.includes(defaultMode)
  );
}

export function createApiClient(opts: ApiClientOptions): ApiClient {
  const doFetch = opts.fetch ?? globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const healthTimeoutMs = opts.healthTimeoutMs ?? 5_000;

  /** GETs `path` (which starts with "/") and returns the parsed JSON body of a 2xx reply. */
  async function request(path: string, timeout: number): Promise<unknown> {
    let response: Response;
    let bodyText: string;
    try {
      response = await doFetch(opts.baseUrl + path, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(timeout),
      });
      bodyText = await response.text();
    } catch {
      throw new StorySearchError("unreachable", `story-search API not reachable at ${opts.baseUrl}; is it running?`);
    }

    let body: unknown;
    let parsed = true;
    try {
      body = JSON.parse(bodyText);
    } catch {
      parsed = false;
    }

    if (!response.ok) {
      const error = parsed && isObject(body) ? body.error : undefined;
      if (isObject(error) && typeof error.code === "string" && typeof error.message === "string") {
        throw new StorySearchError("api_error", `${error.code}: ${error.message}`, {
          status: response.status,
          code: error.code,
        });
      }
      throw new StorySearchError("http_status", `story-search API error ${response.status}`, {
        status: response.status,
      });
    }

    if (!parsed) throw new StorySearchError("bad_response", BAD_RESPONSE);
    return body;
  }

  return {
    async health() {
      const body = await request("/health", healthTimeoutMs);
      // Check the version before the shape: another version may have a different shape, and the caller
      // must learn that the contract changed rather than see a generic bad response.
      if (isObject(body) && typeof body.apiVersion === "number" && body.apiVersion !== SUPPORTED_API_VERSION) {
        throw new StorySearchError(
          "version_mismatch",
          `story-search API contract version ${body.apiVersion}, this server supports ${SUPPORTED_API_VERSION}`,
          { apiVersion: body.apiVersion },
        );
      }
      if (!isHealth(body)) throw new StorySearchError("bad_response", BAD_RESPONSE);
      return body;
    },

    async search({ query, k, mode, view }) {
      const params = new URLSearchParams({ q: query });
      if (k !== undefined) params.set("k", String(k));
      if (mode !== undefined) params.set("mode", mode);
      if (view !== undefined) params.set("view", view);
      const body = await request(`/search?${params}`, timeoutMs);
      if (!isObject(body) || !Array.isArray(body.results)) throw new StorySearchError("bad_response", BAD_RESPONSE);
      return body as SearchResponse;
    },
  };
}
