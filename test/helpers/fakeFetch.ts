export interface RecordedCall {
  url: URL;
  init?: RequestInit;
}

export type FakeFetch = typeof globalThis.fetch & { calls: RecordedCall[] };

/** A stand-in for fetch that records each call and answers with the handler's Response. */
export function fakeFetch(handler: (url: URL, init?: RequestInit) => Response | Promise<Response>): FakeFetch {
  const calls: RecordedCall[] = [];
  const fn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    calls.push({ url, init });
    return handler(url, init);
  };
  return Object.assign(fn, { calls }) as FakeFetch;
}

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export function text(status: number, body: string): Response {
  return new Response(body, { status, headers: { "content-type": "text/html" } });
}

/** A fetch that only settles when its signal aborts, then rejects with the abort reason. */
export function hangingFetch(): typeof globalThis.fetch {
  return ((_input: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    })) as typeof globalThis.fetch;
}
