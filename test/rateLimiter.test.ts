import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DAILY_COUNT_FILE } from "../src/dailyCount.js";
import { createRateLimiter, type RateLimiter, type RateLimiterOptions } from "../src/rateLimiter.js";
import { StateLockError } from "../src/stateLock.js";
import { makeTempDir, runningAsRoot } from "./helpers/tempDir.js";

interface Harness {
  dir: string;
  clock: { wall: number; mono: number };
  open(overrides?: Partial<RateLimiterOptions>): Promise<RateLimiter>;
  fileCount(): Promise<unknown>;
}

async function harness(perMinute: number, perDay: number): Promise<Harness> {
  const dir = await makeTempDir();
  const clock = { wall: Date.UTC(2026, 11, 5, 12, 0, 0), mono: 0 };
  const opened: RateLimiter[] = [];
  const h: Harness = {
    dir,
    clock,
    async open(overrides = {}) {
      const limiter = await createRateLimiter({
        perMinute,
        perDay,
        stateDir: dir,
        now: () => clock.wall,
        monotonicNow: () => clock.mono,
        lock: { pid: 4242, isAlive: () => false },
        ...overrides,
      });
      opened.push(limiter);
      return limiter;
    },
    async fileCount() {
      return JSON.parse(await readFile(join(dir, DAILY_COUNT_FILE), "utf8"));
    },
  };
  const { onTestFinished } = await import("vitest");
  onTestFinished(async () => {
    for (const limiter of opened) await limiter.close();
  });
  return h;
}

const ALLOWED = { allowed: true };

describe("rate limiter", () => {
  it("allows up to the minute limit", async () => {
    const limiter = await (await harness(3, 100)).open();
    for (let i = 0; i < 3; i++) expect(await limiter.tryAcquire()).toEqual(ALLOWED);
    expect(await limiter.tryAcquire()).toEqual({ allowed: false, reason: "per_minute", retryAfterMs: 60000 });
  });

  it("rolling minute window", async () => {
    const h = await harness(2, 100);
    const limiter = await h.open();
    expect(await limiter.tryAcquire()).toEqual(ALLOWED);
    h.clock.mono = 30000;
    expect(await limiter.tryAcquire()).toEqual(ALLOWED);
    h.clock.mono = 59999;
    expect(await limiter.tryAcquire()).toEqual({ allowed: false, reason: "per_minute", retryAfterMs: 1 });
    h.clock.mono = 60000;
    expect(await limiter.tryAcquire()).toEqual(ALLOWED);
  });

  it("allows up to the day limit", async () => {
    const h = await harness(100, 2);
    const limiter = await h.open();
    expect(await limiter.tryAcquire()).toEqual(ALLOWED);
    expect(await limiter.tryAcquire()).toEqual(ALLOWED);
    expect(await limiter.tryAcquire()).toEqual({
      allowed: false,
      reason: "per_day",
      retryAfterMs: Date.UTC(2026, 11, 6) - h.clock.wall,
    });
  });

  it("counts survive a restart", async () => {
    const h = await harness(100, 3);
    const first = await h.open();
    await first.tryAcquire();
    await first.tryAcquire();
    await first.close();
    const second = await h.open();
    expect(await second.tryAcquire()).toEqual(ALLOWED);
    expect(await second.tryAcquire()).toMatchObject({ allowed: false, reason: "per_day" });
  });

  it("resets at UTC midnight", async () => {
    const h = await harness(100, 1);
    const limiter = await h.open();
    expect(await limiter.tryAcquire()).toEqual(ALLOWED);
    expect(await limiter.tryAcquire()).toMatchObject({ allowed: false, reason: "per_day" });
    h.clock.wall = Date.UTC(2026, 11, 6, 0, 0, 0);
    h.clock.mono += 61000;
    expect(await limiter.tryAcquire()).toEqual(ALLOWED);
    expect(await h.fileCount()).toEqual({ date: "2026-12-06", count: 1 });
  });

  it("a clock stepping back across midnight does not reset the day", async () => {
    const h = await harness(100, 2);
    h.clock.wall = Date.UTC(2026, 11, 6, 0, 0, 30);
    const limiter = await h.open();
    expect(await limiter.tryAcquire()).toEqual(ALLOWED);
    expect(await limiter.tryAcquire()).toEqual(ALLOWED);
    h.clock.wall -= 60_000;
    h.clock.mono += 1;
    expect(await limiter.tryAcquire()).toEqual({
      allowed: false,
      reason: "per_day",
      retryAfterMs: Date.UTC(2026, 11, 7) - h.clock.wall,
    });
    h.clock.wall += 60_000;
    expect(await limiter.tryAcquire()).toMatchObject({ allowed: false, reason: "per_day" });
    expect(await h.fileCount()).toEqual({ date: "2026-12-06", count: 2 });
  });

  it("a stored later day keeps its count after a restart", async () => {
    const h = await harness(100, 1);
    await writeFile(join(h.dir, DAILY_COUNT_FILE), JSON.stringify({ date: "2026-12-06", count: 1 }));
    expect(await (await h.open()).tryAcquire()).toMatchObject({ allowed: false, reason: "per_day" });
  });

  it("a stored earlier day starts from 0", async () => {
    const h = await harness(100, 1);
    await writeFile(join(h.dir, DAILY_COUNT_FILE), JSON.stringify({ date: "2026-12-04", count: 999 }));
    expect(await (await h.open()).tryAcquire()).toEqual(ALLOWED);
  });

  it("unreadable file starts from the limit", async () => {
    const h = await harness(100, 5);
    await writeFile(join(h.dir, DAILY_COUNT_FILE), "not json");
    const limiter = await h.open();
    expect(limiter.startupWarning).toBe("state_file_unreadable");
    expect(await limiter.tryAcquire()).toMatchObject({ allowed: false, reason: "per_day" });
    h.clock.wall = Date.UTC(2026, 11, 6, 0, 0, 1);
    expect(await limiter.tryAcquire()).toEqual(ALLOWED);
  });

  it("missing file starts from 0", async () => {
    const limiter = await (await harness(100, 5)).open();
    expect(limiter.startupWarning).toBeNull();
    expect(await limiter.tryAcquire()).toEqual(ALLOWED);
  });

  it("zero limits block everything", async () => {
    expect(await (await (await harness(0, 100)).open()).tryAcquire()).toEqual({
      allowed: false,
      reason: "per_minute",
      retryAfterMs: null,
    });
    expect(await (await (await harness(100, 0)).open()).tryAcquire()).toEqual({
      allowed: false,
      reason: "per_day",
      retryAfterMs: null,
    });
  });

  it("refused calls are not counted", async () => {
    const h = await harness(1, 10);
    const limiter = await h.open();
    expect(await limiter.tryAcquire()).toEqual(ALLOWED);
    for (let i = 0; i < 5; i++) expect((await limiter.tryAcquire()).allowed).toBe(false);
    expect(await h.fileCount()).toEqual({ date: "2026-12-05", count: 1 });
  });

  it.skipIf(runningAsRoot)("unwritable state refuses and does not count", async () => {
    const h = await harness(10, 10);
    const limiter = await h.open();
    expect(await limiter.tryAcquire()).toEqual(ALLOWED);
    await chmod(h.dir, 0o500);
    expect(await limiter.tryAcquire()).toEqual({ allowed: false, reason: "state_error" });
    await chmod(h.dir, 0o700);
    expect(await limiter.tryAcquire()).toEqual(ALLOWED);
    expect(await h.fileCount()).toEqual({ date: "2026-12-05", count: 2 });
  });

  it("parallel calls never overshoot", async () => {
    const h = await harness(5, 100);
    const limiter = await h.open();
    const results = await Promise.all(Array.from({ length: 15 }, () => limiter.tryAcquire()));
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
    expect(await h.fileCount()).toEqual({ date: "2026-12-05", count: 5 });
  });

  it("minute window ignores wall-clock jumps", async () => {
    const h = await harness(1, 100);
    const limiter = await h.open();
    expect(await limiter.tryAcquire()).toEqual(ALLOWED);
    h.clock.wall -= 3_600_000;
    h.clock.mono += 60_000;
    expect(await limiter.tryAcquire()).toEqual(ALLOWED);
  });

  it("refuses to start when another server holds the lock", async () => {
    const h = await harness(10, 10);
    await h.open();
    await expect(h.open({ lock: { pid: 7, isAlive: () => true } })).rejects.toBeInstanceOf(StateLockError);
  });
});
