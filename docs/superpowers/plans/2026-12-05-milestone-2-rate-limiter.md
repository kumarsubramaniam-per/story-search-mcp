# Milestone 2: rate limiter — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cap paid searches per rolling minute and per UTC day across all agents, with the daily count surviving
restarts and only one server process per state directory.

**Architecture:** Three small modules:
- `src/dailyCount.ts` reads and writes the daily counter file.
- `src/stateLock.ts` owns the state-directory lock.
- `src/rateLimiter.ts` combines them with an in-memory minute window.

The limiter decides only "may this paid search go ahead?". Deciding whether a search is paid (its mode) stays in
milestone 3's tool layer. So does logging: the limiter reports a startup warning, and milestone 3 logs it.

**Tech Stack:** Node 24 (`node:fs/promises`, `node:path`, `node:os`), TypeScript, vitest. No new packages.

**Spec:** `docs/superpowers/specs/2026-12-05-story-search-mcp-design.md` (section "Rate limits")

## Global Constraints

- No new packages.
- Generic only: no dataset-specific words anywhere. Test fixtures are neutral.
- The state file holds numbers only: `{"date":"YYYY-MM-DD","count":N}`. It never holds query text.
- Per minute: a rolling 60-second window, in memory. Default 20 (`Config.ratePerMinute`).
- Per day: a calendar day in UTC. Default 500 (`Config.ratePerDay`). The count is saved in `STATE_DIR`
  (`Config.stateDir`).
- The file is written after each counted search: write a temp file, then rename.
- If the file can't be read at startup, the server starts from the limit (no paid searches until the next UTC
  day) and logs why. A missing file starts from 0.
- If the file can't be written, the search is refused.
- A limit of 0 blocks paid searches entirely; there is no "unlimited" value.
- Limits are checked and counted together, so parallel calls can't overshoot. Writes are serialized.
- One process per state directory: a lock file created with exclusive create, holding its pid. If a live process
  holds it, refuse to start; a stale lock from a dead process is replaced.
- Tests are offline. They use real files in a fresh temp directory per test (`fs.mkdtemp` under `os.tmpdir()`)
  and clocks injected as functions.

## Review Focus

1. **The UTC day changes while the server runs.** The count must reset at 00:00 UTC without a restart, and the
   per-day `retryAfterMs` must point exactly at the next 00:00 UTC. Pinned in Task 3 (`resets at UTC midnight`).
2. **The wall clock jumps backwards** (laptop sleep, time sync, manual change). The minute window must not block
   for longer than 60 real seconds. Expected: the minute window uses a monotonic clock, not the wall clock.
   Pinned in Task 3 (`minute window ignores wall-clock jumps`).
3. **Many agents call at once, right at the limit.** With a limit of L and 3L parallel calls, exactly L are
   allowed, and the file ends at exactly L. Pinned in Task 3 (`parallel calls never overshoot`).
4. **A state file that is JSON but wrong** (a negative, fractional or string count, a missing date, an array).
   Treat it as unreadable, starting from the limit; never as 0. Pinned in Task 1 (`malformed files are
   unreadable`).
5. **A lock file left by a crash, or containing garbage.** Expected: replaced, and the server starts. A lock held
   by this same pid (a restart that reused the pid) also counts as stale. Pinned in Task 2 (`replaces a stale
   lock`).

---

### Task 1: Daily counter file

**Files:**
- Create: `src/dailyCount.ts`, `test/dailyCount.test.ts`, `test/helpers/tempDir.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface DailyCount { date: string; count: number }   // date "YYYY-MM-DD" (UTC)
  export const DAILY_COUNT_FILE = "daily-count.json";
  /** Missing file → { kind: "missing" }; unreadable, invalid JSON or wrong shape → { kind: "unreadable" }. */
  export type LoadResult = { kind: "ok"; value: DailyCount } | { kind: "missing" } | { kind: "unreadable" };
  export function loadDailyCount(stateDir: string): Promise<LoadResult>
  /** Writes `<file>.tmp`, then renames it over the file. Rejects on any fs error. */
  export function saveDailyCount(stateDir: string, value: DailyCount): Promise<void>
  export function utcDate(epochMs: number): string   // "YYYY-MM-DD"
  ```
  `test/helpers/tempDir.ts` exports `makeTempDir(): Promise<string>`, which creates a fresh directory under
  `os.tmpdir()` and registers it for removal in vitest's `onTestFinished`, restoring permissions first.

- [ ] **Step 1: Write the failing tests** in `test/dailyCount.test.ts`

- `utcDate`:
  - `utcDate(Date.UTC(2026, 11, 5, 23, 59, 59))` returns `"2026-12-05"`;
  - `utcDate(Date.UTC(2026, 11, 6, 0, 0, 0))` returns `"2026-12-06"`.
- `round trip`: `saveDailyCount(dir, {date:"2026-12-05", count:7})`, then `loadDailyCount(dir)`, gives
  `{kind:"ok", value:{date:"2026-12-05", count:7}}`.
  - The file is exactly `JSON.stringify({date, count})`.
  - No `.tmp` file is left behind.
- `missing file`: an empty directory gives `{kind:"missing"}`.
- `malformed files are unreadable`: each of these file contents gives `{kind:"unreadable"}`:
  - `"not json"` and `""`;
  - `[]`, `{"date":"2026-12-05"}` and `{"count":1}`;
  - a `count` of `-1`, `1.5` or `"3"`;
  - a `date` of `"05-12-2026"`.
- `unreadable file`: a valid file with mode `0o000` gives `{kind:"unreadable"}`. Skip the test when
  `process.getuid?.() === 0`.
- `save fails loudly`: `saveDailyCount` into a directory with mode `0o500` rejects.

- [ ] **Step 2: Run and confirm failure**

Run: `npx vitest run test/dailyCount.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `src/dailyCount.ts`**

- `count` must be a non-negative integer (`Number.isInteger`).
- `date` must match `/^\d{4}-\d{2}-\d{2}$/`.
- Only `ENOENT` maps to `missing`. Every other read error maps to `unreadable`.

- [ ] **Step 4: Run and confirm pass**

Run: `npm test && npm run typecheck`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/dailyCount.ts test/dailyCount.test.ts test/helpers/tempDir.ts
git commit -m "feat: persisted daily search counter"
```

---

### Task 2: State-directory lock

**Files:**
- Create: `src/stateLock.ts`, `test/stateLock.test.ts`

**Interfaces:**
- Consumes: `makeTempDir` (Task 1).
- Produces:
  ```ts
  export const LOCK_FILE = "server.lock";
  export class StateLockError extends Error { readonly pid: number }   // a live process holds the lock
  export interface StateLock { release(): Promise<void> }
  export interface LockOptions {
    pid?: number;                         // default process.pid
    isAlive?: (pid: number) => boolean;   // default: process.kill(pid, 0) succeeds or throws EPERM
  }
  /** Creates stateDir if needed, then takes the lock. Rejects with StateLockError if a live process holds it. */
  export function acquireStateLock(stateDir: string, opts?: LockOptions): Promise<StateLock>
  ```

- [ ] **Step 1: Write the failing tests** in `test/stateLock.test.ts`

- `creates the directory and the lock`:
  - The state dir is `join(tmp, "nested", "state")` and doesn't exist yet. Acquire with `{pid: 4242}`.
  - `server.lock` then contains `"4242"`.
  - `release()` removes it.
- `refuses when a live process holds it`:
  - Write `"999"` to the lock file.
  - Acquire with `{pid: 4242, isAlive: (p) => p === 999}`. It rejects with `StateLockError`, `pid` `999`.
  - The message contains `"999"` and the state dir path.
  - The lock file still contains `"999"`.
- `replaces a stale lock`: with `isAlive: () => false`, it succeeds, and the file then contains `"4242"`. Also
  check each of these:
  - the lock file holds `"garbage"` (no pid can be parsed, so treat it as stale);
  - an empty lock file;
  - the lock holds `"4242"` and the caller is pid 4242 with `isAlive: () => true` (the same pid counts as stale).
- `release is idempotent`: calling `release()` twice doesn't throw.
- `two acquirers in one directory`:
  - Acquire with `{pid: 1, isAlive: () => true}`.
  - A second acquire with `{pid: 2, isAlive: () => true}` rejects with `StateLockError`, `pid` `1`.

- [ ] **Step 2: Run and confirm failure**

Run: `npx vitest run test/stateLock.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `src/stateLock.ts`**

1. `mkdir(stateDir, {recursive: true})`.
2. Try `writeFile(lock, String(pid), {flag: "wx"})`.
3. On `EEXIST`:
   - Read the lock and parse its pid.
   - If the pid is valid, differs from ours and `isAlive` returns true, throw `StateLockError`.
   - Otherwise delete the lock and retry the exclusive create once. If that retry hits `EEXIST`, another process
     won the race: read it again and throw `StateLockError` with that process's pid.
4. `release` deletes the file and ignores `ENOENT`.

- [ ] **Step 4: Run and confirm pass**

Run: `npm test && npm run typecheck`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/stateLock.ts test/stateLock.test.ts
git commit -m "feat: one server per state directory"
```

---

### Task 3: Rate limiter

**Files:**
- Create: `src/rateLimiter.ts`, `test/rateLimiter.test.ts`

**Interfaces:**
- Consumes:
  - `loadDailyCount`, `saveDailyCount`, `utcDate`, `DAILY_COUNT_FILE` (Task 1);
  - `acquireStateLock`, `StateLockError`, `LockOptions` (Task 2);
  - `Config.ratePerMinute`, `Config.ratePerDay`, `Config.stateDir` (milestone 1, `src/config.ts`).
- Produces:
  ```ts
  export type AcquireResult =
    | { allowed: true }
    | { allowed: false; reason: "per_minute" | "per_day"; retryAfterMs: number | null } // null: limit is 0
    | { allowed: false; reason: "state_error" };
  export interface RateLimiterOptions {
    perMinute: number;
    perDay: number;
    stateDir: string;
    now?: () => number;          // wall clock, epoch ms; default Date.now. Used for the UTC day.
    monotonicNow?: () => number; // ms; default performance.now. Used for the minute window.
    lock?: LockOptions;          // passed to acquireStateLock
  }
  export interface RateLimiter {
    /** Checks both limits and, if allowed, counts one paid search and saves the daily count. Never throws. */
    tryAcquire(): Promise<AcquireResult>;
    /** Set when the daily file existed but couldn't be read at startup. Milestone 3 logs it. */
    readonly startupWarning: "state_file_unreadable" | null;
    /** Releases the state lock. */
    close(): Promise<void>;
  }
  /** Takes the state lock, then loads the daily count. Rejects with StateLockError if another server holds the lock. */
  export function createRateLimiter(opts: RateLimiterOptions): Promise<RateLimiter>
  ```

- [ ] **Step 1: Write the failing tests** in `test/rateLimiter.test.ts`

Use a helper that builds a limiter in a temp dir with controllable clocks:
`let wall = Date.UTC(2026, 11, 5, 12, 0, 0)`, `let mono = 0`, `lock: {pid: 4242, isAlive: () => false}`.
Every test calls `close()`.

- `allows up to the minute limit`:
  - With `perMinute: 3, perDay: 100`, three calls are allowed.
  - The fourth gives `{allowed:false, reason:"per_minute", retryAfterMs:60000}`. All happen at `mono = 0`.
- `rolling minute window`:
  - With `perMinute: 2`, calls happen at `mono` 0 and 30000, and a third call at 59999 is refused with
    `retryAfterMs: 1`.
  - At 60000 the call is allowed, because the first one has left the window.
- `allows up to the day limit`:
  - With `perMinute: 100, perDay: 2`, two calls are allowed.
  - The third gives `reason: "per_day"`, with `retryAfterMs` equal to `Date.UTC(2026,11,6) - wall`.
- `counts survive a restart`:
  - With `perDay: 3`, make two allowed calls, then `close()`.
  - A new limiter on the same dir allows one more call, then refuses with `per_day`.
- `resets at UTC midnight`:
  - With `perDay: 1`, one call is allowed and the next is refused.
  - Set `wall = Date.UTC(2026,11,6,0,0,0)` and `mono += 61000`. The next call is allowed, and the file holds
    `{date:"2026-12-06", count:1}`.
- `a stored earlier day starts from 0`: a file with `{date:"2026-12-04", count:999}` and `perDay: 1` allows one
  call.
- `unreadable file starts from the limit`:
  - A file containing `"not json"` and `perDay: 5`.
  - `startupWarning` is `"state_file_unreadable"`, and the first call is refused with `per_day`.
  - After `wall` moves to the next UTC day, a call is allowed.
- `missing file starts from 0`: `startupWarning` is `null`, and a call is allowed.
- `zero limits block everything`:
  - `perMinute: 0` gives `{allowed:false, reason:"per_minute", retryAfterMs:null}`.
  - `perDay: 0` gives `{reason:"per_day", retryAfterMs:null}`.
- `refused calls are not counted`: with `perMinute: 1, perDay: 10`, the 1 allowed call and 5 refused calls leave
  the file at `count` 1.
- `unwritable state refuses and does not count`:
  - With `perMinute: 10, perDay: 10`, one call is allowed.
  - `chmod(dir, 0o500)`. The next call gives `{allowed:false, reason:"state_error"}`.
  - `chmod(dir, 0o700)`. The next call is allowed, and the file holds `count` 2, so the refused call was rolled
    back.
  - Skip when running as root.
- `parallel calls never overshoot`: with `perMinute: 5, perDay: 100`, `Promise.all` of 15 `tryAcquire()` calls
  gives exactly 5 allowed, and the file holds `count` 5.
- `minute window ignores wall-clock jumps`:
  - With `perMinute: 1`, one call is allowed.
  - Set `wall -= 3_600_000` (one hour back, same UTC day) and `mono += 60_000`. The next call is allowed.
- `refuses to start when another server holds the lock`:
  - A second `createRateLimiter` on the same dir, with `lock: {pid: 7, isAlive: () => true}`, while the first is
    open, rejects with `StateLockError`.

- [ ] **Step 2: Run and confirm failure**

Run: `npx vitest run test/rateLimiter.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `src/rateLimiter.ts`**

**State:** the minute window is an array of `monotonicNow()` timestamps. The day is `{date, count}` in memory,
loaded once at start:
- `ok` with today's date: use it.
- `ok` with another date: today, count 0.
- `missing`: today, count 0.
- `unreadable`: today, count = `perDay`, plus the warning.

**Serialization:** each `tryAcquire` runs inside one promise-chain queue, so check, count and save happen one
call at a time. That makes "checked and counted together" hold across the await on the file write.

**Inside the queue:**
1. Roll the day if `utcDate(now())` changed.
2. Drop window entries at or before `monotonicNow() - 60000`.
3. Check the minute limit, then the day limit.
4. Push the timestamp and increment the count.
5. `saveDailyCount`. On failure, pop the timestamp, decrement the count and return `state_error`.

**Retry times:**
- Per minute: the oldest window entry + 60000 − now.
- Per day: the next `Date.UTC` midnight − `now()`.
- `null` when the limit is 0.

`close()` releases the lock.

- [ ] **Step 4: Run and confirm pass**

Run: `npm test && npm run typecheck`
Expected: all pass, including milestone 1's 28 tests.

- [ ] **Step 5: Commit**

```bash
git add src/rateLimiter.ts test/rateLimiter.test.ts
git commit -m "feat: per-minute and per-day limits on paid searches"
```

---

### Milestone wrap-up

- [ ] Run `npm test && npm run typecheck`. Everything must pass.
- [ ] Check that no file written under `STATE_DIR` can hold anything but numbers and a date. The limiter never
      receives query text, so this is a read of the code, not a test.
- [ ] Stop and summarise for the owner:
  - what was built;
  - the test count;
  - the rulings;
  - what milestone 3 must wire up:
    - map `AcquireResult` to tool errors;
    - log `startupWarning`;
    - turn `StateLockError` at startup into a clear exit message;
    - call `close()` on SIGINT and SIGTERM.
