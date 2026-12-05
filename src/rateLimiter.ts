/**
 * Caps paid searches per rolling minute (in memory, on a monotonic clock) and per UTC day (persisted, on the
 * wall clock). It decides only whether one more paid search may go ahead; the caller decides what is paid.
 */
import { loadDailyCount, saveDailyCount, utcDate, type DailyCount } from "./dailyCount.js";
import { acquireStateLock, type LockOptions } from "./stateLock.js";

export type AcquireResult =
  | { allowed: true }
  | { allowed: false; reason: "per_minute" | "per_day"; retryAfterMs: number | null }
  | { allowed: false; reason: "state_error" };

export interface RateLimiterOptions {
  perMinute: number;
  perDay: number;
  stateDir: string;
  /** Wall clock in epoch ms, for the UTC day. Default Date.now. */
  now?: () => number;
  /** Monotonic clock in ms, for the minute window. Default performance.now. */
  monotonicNow?: () => number;
  lock?: LockOptions;
}

export interface RateLimiter {
  /** Checks both limits and, if allowed, counts one paid search and saves the daily count. Never throws. */
  tryAcquire(): Promise<AcquireResult>;
  /** Set when the daily file existed but couldn't be read at startup. */
  readonly startupWarning: "state_file_unreadable" | null;
  /** Releases the state lock. */
  close(): Promise<void>;
}

const MINUTE_MS = 60_000;

const DAY_MS = 86_400_000;

/** 00:00 UTC of the day after `date` ("YYYY-MM-DD"). */
function startOfNextDay(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) + DAY_MS;
}

/** Takes the state lock, then loads the daily count. Rejects with StateLockError if another server holds it. */
export async function createRateLimiter(opts: RateLimiterOptions): Promise<RateLimiter> {
  const now = opts.now ?? Date.now;
  const monotonicNow = opts.monotonicNow ?? (() => performance.now());
  const lock = await acquireStateLock(opts.stateDir, opts.lock);

  const today = utcDate(now());
  const loaded = await loadDailyCount(opts.stateDir);
  let startupWarning: RateLimiter["startupWarning"] = null;
  let day: DailyCount;
  // A stored day later than today means the clock went back: keep that day's count rather than reset it.
  if (loaded.kind === "ok" && loaded.value.date >= today) {
    day = loaded.value;
  } else if (loaded.kind === "unreadable") {
    // A ceiling we can't read is treated as reached, so a damaged file can never reset spend to zero.
    day = { date: today, count: opts.perDay };
    startupWarning = "state_file_unreadable";
  } else {
    day = { date: today, count: 0 };
  }

  const window: number[] = [];

  async function acquire(): Promise<AcquireResult> {
    const wall = now();
    const date = utcDate(wall);
    // The day only moves forward ("YYYY-MM-DD" compares as text), so a clock stepping back can't reset it.
    if (date > day.date) day = { date, count: 0 };

    const mono = monotonicNow();
    while (window.length > 0 && window[0]! <= mono - MINUTE_MS) window.shift();

    if (window.length >= opts.perMinute) {
      const retryAfterMs = opts.perMinute === 0 ? null : window[0]! + MINUTE_MS - mono;
      return { allowed: false, reason: "per_minute", retryAfterMs };
    }
    if (day.count >= opts.perDay) {
      const retryAfterMs = opts.perDay === 0 ? null : startOfNextDay(day.date) - wall;
      return { allowed: false, reason: "per_day", retryAfterMs };
    }

    window.push(mono);
    day.count += 1;
    try {
      await saveDailyCount(opts.stateDir, day);
    } catch {
      // A ceiling we can't record would not hold: refuse, and undo the count.
      window.pop();
      day.count -= 1;
      return { allowed: false, reason: "state_error" };
    }
    return { allowed: true };
  }

  // One call at a time, so check, count and save can't interleave between agents.
  let queue: Promise<unknown> = Promise.resolve();

  return {
    tryAcquire() {
      const result = queue.then(acquire, acquire);
      queue = result;
      return result;
    },
    get startupWarning() {
      return startupWarning;
    },
    close() {
      return lock.release();
    },
  };
}
