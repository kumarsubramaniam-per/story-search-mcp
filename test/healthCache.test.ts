import { describe, expect, it } from "vitest";
import { StorySearchError, type Health } from "../src/apiClient.js";
import { createHealthCache } from "../src/healthCache.js";
import type { LogEvent } from "../src/log.js";

const v1: Health = { ok: true, apiVersion: 1, modes: { vector: true, keyword: true, hybrid: false }, defaultMode: "vector" };

type Reply = Health | Error;

function setup(replies: Reply[]) {
  const clock = { t: 0 };
  const events: LogEvent[] = [];
  let calls = 0;
  const client = {
    health: async (): Promise<Health> => {
      const reply = replies[Math.min(calls, replies.length - 1)]!;
      calls += 1;
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  const cache = createHealthCache({ client, log: { log: (e) => events.push(e) }, now: () => clock.t });
  return { cache, clock, events, calls: () => calls };
}

const unreachable = () => new StorySearchError("unreachable", "story-search API not reachable at x; is it running?");
const mismatch = (n: number) =>
  new StorySearchError("version_mismatch", `story-search API contract version ${n}, this server supports 1`, {
    apiVersion: n,
  });

describe("health cache", () => {
  it("caches for the ttl", async () => {
    const s = setup([v1]);
    expect(await s.cache.get()).toEqual({ health: v1, fresh: true, versionMismatch: null });
    s.clock.t = 59_999;
    await s.cache.get();
    expect(s.calls()).toBe(1);
    s.clock.t = 60_000;
    await s.cache.get();
    expect(s.calls()).toBe(2);
  });

  it("invalidate forces a refresh", async () => {
    const s = setup([v1]);
    await s.cache.get();
    s.cache.invalidate();
    await s.cache.get();
    expect(s.calls()).toBe(2);
  });

  it("concurrent gets share one request", async () => {
    const s = setup([v1]);
    await Promise.all([s.cache.get(), s.cache.get(), s.cache.get()]);
    expect(s.calls()).toBe(1);
  });

  it("failure keeps last health, not fresh", async () => {
    const s = setup([v1, unreachable()]);
    await s.cache.get();
    s.clock.t = 60_000;
    expect(await s.cache.get()).toEqual({ health: v1, fresh: false, versionMismatch: null });
    expect(s.events).toEqual([{ event: "api_unreachable" }]);
    s.clock.t = 60_001;
    await s.cache.get();
    expect(s.calls()).toBe(2);
    s.cache.invalidate();
    await s.cache.get();
    expect(s.calls()).toBe(3);
  });

  it("version mismatch is sticky", async () => {
    const s = setup([mismatch(2), unreachable(), v1]);
    expect((await s.cache.get()).versionMismatch).toBe(2);
    expect(s.events).toContainEqual({ event: "version_mismatch", api_version: 2 });
    s.clock.t = 60_000;
    expect((await s.cache.get()).versionMismatch).toBe(2);
    s.clock.t = 120_000;
    expect(await s.cache.get()).toEqual({ health: v1, fresh: true, versionMismatch: null });
  });

  it("never throws", async () => {
    const s = setup([new Error("boom")]);
    await expect(s.cache.get()).resolves.toEqual({ health: null, fresh: false, versionMismatch: null });
  });

  it("peek does no I/O", () => {
    const s = setup([v1]);
    expect(s.cache.peek()).toEqual({ health: null, fresh: false, versionMismatch: null });
    expect(s.calls()).toBe(0);
  });
});
